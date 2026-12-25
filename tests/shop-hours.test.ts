import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {closuresForDate,assertShopOpen,validateClosureInput,suggestedStarts,OPEN_MIN,CLOSE_MIN} from '../src/services/flexible.service';
import {createHold,flexibleAvailability} from '../src/services/availability.service';
import {extendBooking} from '../src/services/admin-booking.service';
import {Parlor,ConsoleType,GamingStation,GamingExperience,User,Booking} from '../src/models';

const d='2099-01-10';
describe('shop hours pure',()=>{
  it('default 10 AM-10 PM',()=>{ expect(OPEN_MIN).toBe(600); expect(CLOSE_MIN).toBe(1320); });
  it('full-day closure blocks any interval, dusri date free',()=>{
    const cs=[{date:d,startMin:600,endMin:1320,fullDay:true}];
    expect(()=>assertShopOpen(cs,d,600,660)).toThrowError(/band hai/);
    expect(()=>assertShopOpen(cs,'2099-01-11',600,660)).not.toThrow();
  });
  it('temporary closure: overlap block, touching allowed',()=>{
    const cs=[{date:d,startMin:780,endMin:840}]; // 1-2 PM band
    expect(()=>assertShopOpen(cs,d,750,810)).toThrowError(/band hai/);
    expect(()=>assertShopOpen(cs,d,720,780)).not.toThrow();
    expect(()=>assertShopOpen(cs,d,840,900)).not.toThrow();
  });
  it('suggested starts closure skip karte hain aur 10 PM se pehle khatam',()=>{
    const closed=closuresForDate([{date:d,startMin:780,endMin:840}],d);
    const s=suggestedStarts(closed,60,600);
    expect(s.suggested.some(x=>x.startMin<840&&x.endMin>780)).toBe(false);
    expect(s.suggested.every(x=>x.endMin<=1320)).toBe(true);
    expect(s.suggested.map(x=>x.start)).toContain('14:00');
  });
  it('closure input validation',()=>{
    expect(validateClosureInput({date:d,fullDay:true})).toMatchObject({startMin:600,endMin:1320,fullDay:true});
    expect(()=>validateClosureInput({date:d,startMin:900,endMin:840})).toThrowError(/andar/);
    expect(()=>validateClosureInput({date:'2020-01-01',fullDay:true})).toThrowError(/Purani/);
  });
});

describe('shop hours E2E (in-memory)',()=>{
  let mongod:MongoMemoryServer,parlor:any,station:any,user:any,date:string;
  beforeAll(async()=>{
    mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    date=new Date(Date.now()+2*86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
    parlor=await Parlor.create({name:'NOVYX',address:'x',lat:1,lng:1,openTime:'10:00',closeTime:'22:00',
      closures:[{date,startMin:780,endMin:840,fullDay:false}]});
    const ct:any=await ConsoleType.create({name:'PS5',slug:'ps5',pricePerHour:120});
    station=await GamingStation.create({parlorId:parlor._id,consoleTypeId:ct._id,name:'PS5-01',capacity:4});
    await GamingExperience.create({name:'PS5',slug:'ps5',pricePerHourPerPersonPaise:12000,consoleSlug:'ps5',status:'active',compatibleStationIds:[station._id]});
    user=await User.create({name:'Guest',phone:'9000000002',passwordHash:'x'});
  },60000);
  afterAll(async()=>{ await mongoose.disconnect(); await mongod?.stop(); });

  it('hold closure overlap par SHOP_CLOSED, 8 PM 3hr closing cross block',async()=>{
    await expect(createHold(String(user._id),String(station._id),date,750,810,10,{experienceSlug:'ps5',playerCount:1}))
      .rejects.toMatchObject({code:'SHOP_CLOSED'});
    await expect(createHold(String(user._id),String(station._id),date,1200,1380,10,{experienceSlug:'ps5',playerCount:1}))
      .rejects.toMatchObject({code:'ENDS_AFTER_CLOSING'});
    const hold:any=await createHold(String(user._id),String(station._id),date,840,900,10,{experienceSlug:'ps5',playerCount:1});
    expect(hold.startMin).toBe(840);
  });
  it('flexible availability closures + closeTime 22:00 deta hai',async()=>{
    const flex:any=await flexibleAvailability({parlorId:String(parlor._id),date,durationMin:60});
    expect(flex.closeTime).toBe('22:00');
    expect(flex.closures).toHaveLength(1);
    expect(flex.stations[0].busy.some((b:any)=>b.kind==='closed')).toBe(true);
    expect(flex.stations[0].suggestedStarts.every((x:any)=>x.endMin<=1320)).toBe(true);
  });
  it('extend closure/closing cross block',async()=>{
    const b:any=await Booking.create({code:'PSBTEST1',qrToken:'t1',userId:user._id,parlorId:parlor._id,stationId:station._id,
      date,start:'12:00',end:'13:00',startMin:720,endMin:780,durationHours:1,total:120,
      status:'checked_in',paymentStatus:'paid',playerCount:1,pricePerHourPerPersonPaise:12000});
    await expect(extendBooking(String(b._id),{extraMinutes:60})).rejects.toMatchObject({code:'SHOP_CLOSED'});
    const b2:any=await Booking.create({code:'PSBTEST2',qrToken:'t2',userId:user._id,parlorId:parlor._id,stationId:station._id,
      date,start:'20:00',end:'21:30',startMin:1200,endMin:1290,durationHours:1.5,total:180,
      status:'checked_in',paymentStatus:'paid',playerCount:1,pricePerHourPerPersonPaise:12000});
    await expect(extendBooking(String(b2._id),{extraMinutes:60})).rejects.toMatchObject({code:'ENDS_AFTER_CLOSING'});
  });
});
