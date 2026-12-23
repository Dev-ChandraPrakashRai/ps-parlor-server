import {describe,it,expect} from 'vitest';
import {quotePaise,gameExtraPerHour,gamePlayersOf,lockedPlayerCount,resolveExtendMinutes,isValidDurationHours} from '../src/utils/pricing';
import {extraChargeFor,findExtendConflict} from '../src/services/admin-booking.service';
import {DURATIONS_MIN} from '../src/services/flexible.service';

describe('console + game price model',()=>{
  it('GTA6: PS5 120 + game extra 30 = 150/hr/person',()=>{
    const extra=gameExtraPerHour([{title:'GTA VI',pricePerHour:30}]);
    expect(extra).toBe(30);
    const q=quotePaise((120+extra)*100,1,1);
    expect(q.totalPaise).toBe(15000);
  });
  it('game price 0/unset = sirf console rate (PS4 70)',()=>{
    expect(gameExtraPerHour([{title:'GTA V'}])).toBe(0);
    expect(gameExtraPerHour([{title:'X',pricePerHour:0}])).toBe(0);
    expect(quotePaise(7000,2,2).totalPaise).toBe(28000);
  });
  it('duration 30-min steps: 1.5hr x 150 x 2 players = 450',()=>{
    expect(quotePaise(15000,1.5,2).totalPaise).toBe(45000);
    expect(quotePaise(7000,0.5,1).totalPaise).toBe(3500);
  });
  it('valid durations 0.5..3 step 0.5 only',()=>{
    for(const h of [0.5,1,1.5,2,2.5,3]) expect(isValidDurationHours(h)).toBe(true);
    for(const h of [0,0.25,3.5,4]) expect(isValidDurationHours(h)).toBe(false);
    expect(DURATIONS_MIN).toEqual([30,60,90,120,150,180]);
  });
});

describe('extend 30-min increments',()=>{
  const gtaBooking={total:150,extraDue:0,paymentStatus:'paid',pricePerHourPerPersonPaise:15000,playerCount:1,durationHours:1};
  it('30min extend = aadha price (150 ka 75)',()=>{
    expect(extraChargeFor(gtaBooking,0.5)).toBe(75);
    expect(extraChargeFor(gtaBooking,1)).toBe(150);
    expect(extraChargeFor(gtaBooking,1.5)).toBe(225);
    expect(extraChargeFor(gtaBooking,2)).toBe(300);
  });
  it('PS4 70, 2 players, 30min = 70',()=>{
    expect(extraChargeFor({pricePerHourPerPersonPaise:7000,playerCount:2},0.5)).toBe(70);
  });
  it('resolveExtendMinutes: minutes + legacy hours, invalid reject',()=>{
    expect(resolveExtendMinutes(30)).toBe(30);
    expect(resolveExtendMinutes(90)).toBe(90);
    expect(resolveExtendMinutes(undefined,0.5)).toBe(30);
    expect(resolveExtendMinutes(undefined,2)).toBe(120);
    expect(()=>resolveExtendMinutes(45)).toThrow();
    expect(()=>resolveExtendMinutes(undefined,3)).toThrow();
    expect(()=>resolveExtendMinutes()).toThrow();
  });
  it('30min extend conflict: agli booking 30min baad hai to 1hr extend block, 30min ok',()=>{
    const others=[{_id:'x',startMin:690,endMin:750,start:'11:30',code:'NEXT'}];
    // current end 11:00 (660): +30 -> 690 touching, allowed
    expect(findExtendConflict(others,'me',660,690)).toBeNull();
    // +60 -> 720 overlaps next booking
    expect(findExtendConflict(others,'me',660,720)?.code).toBe('NEXT');
  });
});

import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {beforeAll,afterAll} from 'vitest';
import {Parlor,ConsoleType,GamingStation,GamingExperience,User,Game,Booking} from '../src/models';
import {quoteBooking,createBookingFromHold} from '../src/services/booking.service';
import {createHold} from '../src/services/availability.service';
import {extendBooking} from '../src/services/admin-booking.service';

describe('console+games E2E (in-memory)',()=>{
  let mongod:MongoMemoryServer,parlor:any,station:any,user:any,gta:any,fc:any,date:string;
  beforeAll(async()=>{
    mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    parlor=await Parlor.create({name:'NOVYX',address:'x',lat:1,lng:1,openTime:'10:00',closeTime:'23:00',gta6Rate:150});
    const ct:any=await ConsoleType.create({name:'PS5',slug:'ps5',pricePerHour:120});
    station=await GamingStation.create({parlorId:parlor._id,consoleTypeId:ct._id,name:'PS5-01',capacity:4});
    await GamingExperience.create({name:'PS5',slug:'ps5',pricePerHourPerPersonPaise:12000,consoleSlug:'ps5',status:'active'});
    await GamingExperience.create({name:'GTA 6 Special',slug:'gta6',pricePerHourPerPersonPaise:15000,consoleSlug:'ps5',status:'active'});
    gta=await Game.create({title:'GTA VI',slug:'gta6',consoleSlugs:['ps5'],pricePerHour:30,status:'active',players:1});
    fc=await Game.create({title:'FC 26',consoleSlugs:['ps5'],pricePerHour:0,status:'active',players:2});
    user=await User.create({name:'Test',phone:'9000000002',passwordHash:'x'});
    date=new Date(Date.now()+2*86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  },60000);
  afterAll(async()=>{ await mongoose.disconnect(); await mongod?.stop(); });

  it('quote PS5+GTA VI 1.5hr 1 player = 225, breakup 120+30',async()=>{
    const q:any=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1.5,playerCount:1,gameIds:[String(gta._id)]});
    expect(q.consoleRatePerHour).toBe(120);
    expect(q.gameRatePerHour).toBe(30);
    expect(q.ratePerHour).toBe(150);
    expect(q.total).toBe(225);
    expect(q.gameName).toBe('GTA VI');
  });
  it('players fix nahi, game ke set players MAX: 1..max select, zyada reject',async()=>{
    // FC 26 max 2: 1 player select ho sakta hai, total 1 ka
    const q1:any=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:1,gameIds:[String(fc._id)]});
    expect(q1.playerCount).toBe(1); expect(q1.total).toBe(120);
    // 2 players = max, total 2 ka
    const q2:any=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:2,gameIds:[String(fc._id)]});
    expect(q2.playerCount).toBe(2); expect(q2.total).toBe(240);
    // max se zyada reject (FC max 2 par 3, GTA max 1 par 4)
    await expect(quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:3,gameIds:[String(fc._id)]}))
      .rejects.toMatchObject({code:'PLAYER_COUNT_INVALID'});
    await expect(quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:4,gameIds:[String(gta._id)]}))
      .rejects.toMatchObject({code:'PLAYER_COUNT_INVALID'});
  });
  it('quote included game = sirf console rate; gta6 console select reject',async()=>{
    const q:any=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:2,gameIds:[String(fc._id)]});
    expect(q.total).toBe(240);
    await expect(quoteBooking(String(user._id),{experienceSlug:'gta6',durationHours:1,playerCount:1}))
      .rejects.toMatchObject({code:'EXPERIENCE_UNAVAILABLE'});
  });
  it('hold->booking snapshot + 30min extend aadha (75), conflict par Slot book hai',async()=>{
    const q:any=await quoteBooking(String(user._id),{experienceSlug:'ps5',durationHours:1,playerCount:1,gameIds:[String(gta._id)]});
    const hold:any=await createHold(String(user._id),String(station._id),date,600,660,10,
      {experienceSlug:'ps5',playerCount:1,gameIds:[String(gta._id)],quote:q});
    const bk:any=await createBookingFromHold(String(user._id),String(hold._id),{gameIds:[String(gta._id)],paymentMethod:'counter',adminWalkin:true});
    expect(bk.total).toBe(150);
    expect(bk.consoleRatePaise).toBe(12000);
    expect(bk.gameRatePaise).toBe(3000);
    expect(bk.gameNameSnapshot).toBe('GTA VI');
    bk.status='checked_in'; bk.paymentStatus='paid'; await bk.save();
    // agli booking 11:30 par: +30 ok (touching), phir +30 conflict
    await Booking.create({code:'NEXT1',userId:user._id,parlorId:parlor._id,stationId:station._id,date,start:'11:30',end:'12:30',startMin:690,endMin:750,durationHours:1,total:120,status:'confirmed',paymentStatus:'paid',qrToken:'next-qr-token'});
    const r:any=await extendBooking(String(bk._id),{extraMinutes:30},'user','ext-1');
    expect(r.extraCharge).toBe(75);
    expect(r.booking.end).toBe('11:30');
    expect(r.amountDue).toBe(75);
    await expect(extendBooking(String(bk._id),{extraMinutes:30},'user','ext-2'))
      .rejects.toMatchObject({code:'EXTEND_CONFLICT'});
    // idempotent dobara wahi key: charge 0, end wahi
    const again:any=await extendBooking(String(bk._id),{extraMinutes:30},'user','ext-1');
    expect(again.idempotent).toBe(true);
    expect(again.extraCharge).toBe(0);
  });
});

describe('game players max helper',()=>{
  it('players field 1-4 clamp, legacy multiplayer parse',()=>{
    expect(gamePlayersOf({players:3})).toBe(3);
    expect(gamePlayersOf({players:9})).toBe(4);
    expect(gamePlayersOf({multiplayer:'1-2 players'})).toBe(2);
    expect(gamePlayersOf({multiplayer:'1 players'})).toBe(1);
    expect(gamePlayersOf({})).toBe(1);
    expect(lockedPlayerCount([{players:2}])).toBe(2);
    expect(lockedPlayerCount([])).toBeNull();
  });
});
