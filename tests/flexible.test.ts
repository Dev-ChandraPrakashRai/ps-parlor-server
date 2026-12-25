import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {suggestedStarts,fitsAt,validateInterval,istToUtc,ceilMinute} from '../src/services/flexible.service';
import {createHold,flexibleAvailability,isFree} from '../src/services/availability.service';
import {createBookingFromHold,quoteBooking} from '../src/services/booking.service';
import {extendBooking,endEarly} from '../src/services/admin-booking.service';
import {Parlor,ConsoleType,GamingStation,GamingExperience,User,Booking} from '../src/models';

describe('flexible engine (pure)',()=>{
  const busy=[{startMin:16*60+37,endMin:17*60+37}];
  it('17:37 allowed, 17:36 conflict, 17:00 conflict',()=>{
    expect(fitsAt(busy,17*60+37,60)).toBe(true);
    expect(fitsAt(busy,17*60+36,60)).toBe(false);
    expect(fitsAt(busy,17*60,60)).toBe(false);
  });
  it('suggested starts include exact gap boundary 17:37 + 15-min marks',()=>{
    const s=suggestedStarts(busy,60,16*60+37);
    expect(s.suggested.map(x=>x.start)).toContain('17:37');
    expect(s.suggested.map(x=>x.start)).toContain('17:45');
    expect(s.earliestStartMin).toBe(17*60+37);
  });
  it('seconds never round down: 16:37:24 end -> next online 17:38',()=>{
    const b=[{startMin:997.4,endMin:1057.4}];
    expect(ceilMinute(1057.4)).toBe(1058);
    expect(fitsAt(b,1057,60)).toBe(false);
    expect(fitsAt(b,1058,60)).toBe(true);
    expect(suggestedStarts(b,60,997.4).earliestStartMin).toBe(1058);
  });
  it('53-min gap cannot fit 1h',()=>{
    const b=[{startMin:17*60+30,endMin:18*60+30}];
    expect(suggestedStarts(b,60,16*60+37).suggested.map(x=>x.start)).not.toContain('16:37');
    expect(fitsAt(b,16*60+37,60)).toBe(false);
  });
  it('closing 10 PM: 21:00-22:00 ok, 8 PM 3hr aur 21:15+1h rejected',()=>{
    const future=new Date(Date.now()+86400000);
    const d=future.toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
    expect(()=>validateInterval(d,21*60,60)).not.toThrow();
    expect(()=>validateInterval(d,20*60,180)).toThrowError(/band hone/);
    expect(()=>validateInterval(d,21*60+15,60)).toThrowError(/band hone/);
    expect(()=>validateInterval(d,9*60+30,60)).toThrowError(/khulta/);
  });
  it('IST to UTC conversion',()=>{
    expect(istToUtc('2026-12-15',16*60+37).toISOString()).toBe('2026-12-15T11:07:00.000Z');
  });
});

describe('flexible booking E2E (in-memory)',()=>{
  let mongod:MongoMemoryServer,parlor:any,station:any,station2:any,user:any,date:string;
  beforeAll(async()=>{
    mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    parlor=await Parlor.create({name:'NOVYX',address:'x',lat:1,lng:1,openTime:'10:00',closeTime:'22:00'});
    const ct:any=await ConsoleType.create({name:'PS5',slug:'ps5',pricePerHour:120});
    station=await GamingStation.create({parlorId:parlor._id,consoleTypeId:ct._id,name:'PS5-01',capacity:4});
    station2=await GamingStation.create({parlorId:parlor._id,consoleTypeId:ct._id,name:'PS5-02',capacity:4});
    await GamingExperience.create({name:'PS5',slug:'ps5',pricePerHourPerPersonPaise:12000,consoleSlug:'ps5',status:'active',compatibleStationIds:[station._id,station2._id]});
    user=await User.create({name:'Walk Guest',phone:'9000000001',passwordHash:'x'});
    date=new Date(Date.now()+2*86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  },60000);
  afterAll(async()=>{ await mongoose.disconnect(); await mongod?.stop(); });

  it('16:37 walk-in 1h -> booked till 17:37, next 17:37 ok, overlap reject, price ₹120',async()=>{
    const quote=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:1});
    expect(quote.total).toBe(120);
    const hold:any=await createHold(String(user._id),String(station._id),date,997,1057,10,
      {experienceSlug:'ps5',playerCount:1,quote,startMode:'START_NOW'});
    const bk:any=await createBookingFromHold(String(user._id),String(hold._id),{adminWalkin:true,payAtParlor:true});
    bk.source='walkin'; bk.status='checked_in'; bk.paymentStatus='paid'; await bk.save();
    expect(bk.start).toBe('16:37'); expect(bk.end).toBe('17:37'); expect(bk.total).toBe(120);
    expect(bk.scheduledStartAt.toISOString()).toBe(istToUtc(date,997).toISOString());

    const flex=await flexibleAvailability({parlorId:String(parlor._id),date,durationMin:60,players:1});
    const row=flex.stations.find((x:any)=>String(x.station._id)===String(station._id));
    expect(row.busy[0]).toMatchObject({start:'16:37',end:'17:37'});
    expect(row.suggestedStarts.map((x:any)=>x.start)).toContain('17:37');

    expect(await isFree(String(station._id),date,1057,1117)).toBe(true);
    expect(await isFree(String(station._id),date,1056,1116)).toBe(false);
    await expect(createHold(String(user._id),String(station._id),date,1020,1080,10,{experienceSlug:'ps5',playerCount:1,quote}))
      .rejects.toMatchObject({code:'SLOT_TAKEN'});
    // same time different station allowed
    const h2:any=await createHold(String(user._id),String(station2._id),date,997,1057,10,{experienceSlug:'ps5',playerCount:2,quote:await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:2})});
    expect(h2).toBeTruthy();
    // extend into nothing ok, then end-early frees
    const ext=await extendBooking(String(bk._id),1);
    expect(ext.booking.end).toBe('18:37'); expect(ext.extraCharge).toBe(120);
    const ended=await endEarly(String(bk._id));
    expect(ended.booking.status).toBe('completed'); expect(ended.booking.releasedAt).toBeTruthy();
    const again=await endEarly(String(bk._id));
    expect(again.alreadyCompleted).toBe(true);
  });
});
