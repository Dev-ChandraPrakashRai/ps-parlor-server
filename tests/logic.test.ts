import {describe,it,expect} from 'vitest'; import {overlaps,generateSlots,isPastSlot,holdExpired} from '../src/utils/time'; import {applyCoupon,priceFor} from '../src/utils/pricing'; import {verifyRazorpaySignature} from '../src/services/booking.service'; import crypto from 'crypto';
describe('slots & overlap',()=>{ it('generates hourly slots 10-23',()=>{expect(generateSlots('10:00','23:00')).toHaveLength(13)}); it('detects overlap',()=>{expect(overlaps(600,660,630,690)).toBe(true); expect(overlaps(600,660,660,720)).toBe(false)}); it('past slot',()=>{expect(isPastSlot('2020-01-01','10:00')).toBe(true)}); it('hold expiry',()=>{expect(holdExpired(new Date(Date.now()-1000))).toBe(true)}); });
describe('coupon & pricing',()=>{ it('percent capped',()=>{expect(applyCoupon(1000,{type:'percent',value:50,minAmount:0,maxDiscount:100})).toMatchObject({discount:100,total:900})}); it('min amount',()=>{expect(applyCoupon(50,{type:'percent',value:10,minAmount:100}).valid).toBe(false)}); it('price',()=>{expect(priceFor(2,150)).toMatchObject({subtotal:300,total:300})}); });
describe('razorpay signature',()=>{ it('verifies real HMAC and rejects fake',()=>{ const sig=crypto.createHmac('sha256','secret').update('order_1|pay_1').digest('hex'); expect(verifyRazorpaySignature('order_1','pay_1',sig,'secret')).toBe(true); expect(verifyRazorpaySignature('order_1','pay_1','f'.repeat(64),'secret')).toBe(false); }); });
// Concurrency contract: the withLock serialiser in availability.service guarantees only one createHold wins per station+date. Tested here at the lock level without a DB.
import {withLock} from '../src/services/availability.service';
describe('double-booking lock',()=>{ it('serialises simultaneous attempts — only first wins',async()=>{ let taken=false; const attempt=()=>withLock('st:test:2026-11-25',async()=>{ if(taken) throw new Error('SLOT_TAKEN'); taken=true; await new Promise(r=>setTimeout(r,20)); return 'ok'; }); const results=await Promise.allSettled([attempt(),attempt()]); expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1); expect(results.filter(r=>r.status==='rejected')).toHaveLength(1); }); });
import {quotePaise,EXPERIENCE_RATES} from '../src/utils/pricing';
describe('ASTRANOVA per-person pricing',()=>{
  it('PS4 70x2x2=280',()=>{expect(quotePaise(EXPERIENCE_RATES.ps4,2,2).totalPaise).toBe(28000)});
  it('PS5 120x2x2=480',()=>{expect(quotePaise(EXPERIENCE_RATES.ps5,2,2).totalPaise).toBe(48000)});
  it('GTA6 200x1x2=400',()=>{expect(quotePaise(EXPERIENCE_RATES.gta6,1,2).totalPaise).toBe(40000)});
  it('Wheel 150x1x2=300',()=>{expect(quotePaise(EXPERIENCE_RATES['steering-wheel'],1,2).totalPaise).toBe(30000)});
  it('WELCOME10 on 480 -> 432',()=>{const q=quotePaise(EXPERIENCE_RATES.ps5,2,2,{type:'percent',value:10,minAmount:100,maxDiscount:100}); expect(q.discountPaise).toBe(4800); expect(q.totalPaise).toBe(43200)});
});
// Batched availability (2026-12-10 live slowness fix): busy intervals are
// fetched once for all stations; intervalFree must match per-slot isFree.
import {intervalFree} from '../src/services/availability.service';
describe('batched availability intervalFree',()=>{
 const busy=[{startMin:720,endMin:840}]; // booked 12:00-14:00
 it('blocks overlapping ranges',()=>{expect(intervalFree(busy,660,780)).toBe(false);expect(intervalFree(busy,780,900)).toBe(false);expect(intervalFree(busy,720,840)).toBe(false);});
 it('allows touching/adjacent ranges',()=>{expect(intervalFree(busy,600,720)).toBe(true);expect(intervalFree(busy,840,960)).toBe(true);expect(intervalFree([],720,840)).toBe(true);});
});

import {resolveExperienceStatus,isValidExperienceStatus,defFor} from '../src/config/experiences';
describe('experience status control',()=>{
  it('DB status authoritative over config default (GTA6 can activate, PS5 can coming_soon)',()=>{
    expect(resolveExperienceStatus({status:'active',isActive:true},defFor('gta6')!)).toBe('active');
    expect(resolveExperienceStatus({status:'coming_soon',isActive:true},defFor('ps5')!)).toBe('coming_soon');
    expect(resolveExperienceStatus({status:'hidden',isActive:true},defFor('wheel')!)).toBe('hidden');
  });
  it('config default only when no doc; legacy inactive/isActive=false = hidden',()=>{
    expect(resolveExperienceStatus(null,defFor('gta6')!)).toBe('coming_soon');
    expect(resolveExperienceStatus(null,defFor('ps5')!)).toBe('active');
    expect(resolveExperienceStatus({status:'inactive',isActive:true},defFor('ps5')!)).toBe('hidden');
    expect(resolveExperienceStatus({status:'active',isActive:false},defFor('ps5')!)).toBe('hidden');
  });
  it('validates status enum',()=>{
    expect(isValidExperienceStatus('hidden')).toBe(true);
    expect(isValidExperienceStatus('maintenance')).toBe(true);
    expect(resolveExperienceStatus({status:'maintenance',isActive:true},defFor('ps5')!)).toBe('maintenance');
    expect(isValidExperienceStatus('inactive')).toBe(false);
    expect(isValidExperienceStatus('bogus')).toBe(false);
  });
});

// Returning Google user continuity: same sub/email -> same account, history kept.
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {findOrCreateEmailUser,normalizeEmail} from '../src/services/google-user.service';
import {User,Booking} from '../src/models';
describe('google returning user',()=>{
  it('second login same sub/email returns same id, bookings preserved, profile not overwritten',async()=>{
    const mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try{
      const first:any=await findOrCreateEmailUser('  Player@Gmail.com ','Player One',21,undefined,'google-sub-1');
      await Booking.collection.insertOne({code:'PSBTEST1',userId:first._id,date:'2026-12-20',total:480,status:'confirmed'} as any);
      // user customizes profile + sets real phone
      first.name='My Custom Name'; first.phone='9876543210'; first.phoneSet=true; await first.save();
      const second:any=await findOrCreateEmailUser('player@gmail.com','Player One',undefined,'https://img.example/a.png','google-sub-1');
      expect(String(second._id)).toBe(String(first._id));
      expect(second.name).toBe('My Custom Name');
      expect(second.phone).toBe('9876543210'); expect(second.phoneSet).toBe(true);
      expect(second.avatar).toContain('a.png');
      expect(await User.countDocuments({})).toBe(1);
      expect(await Booking.countDocuments({userId:first._id})).toBe(1);
      // email-only path (OTP) also resolves to same account
      const third:any=await findOrCreateEmailUser('PLAYER@gmail.com');
      expect(String(third._id)).toBe(String(first._id));
      expect(normalizeEmail('  A@B.COM ')).toBe('a@b.com');
    } finally { await mongoose.disconnect(); await mongod.stop(); }
  },60000);
});

import {generateWalkinCode,isValidWalkinCode} from '../src/services/walkin.service';
describe('walk-in QR code (counter only for walk-in)',()=>{
  it('generates 10-char unambiguous codes, unique',()=>{
    const a=generateWalkinCode(),b=generateWalkinCode();
    expect(a).toHaveLength(10); expect(a).toMatch(/^[A-HJ-KM-NP-Z2-9]+$/); expect(a).not.toBe(b);
  });
  it('validates exact code only (case-insensitive input)',()=>{
    const parlor={walkinCode:'ABCD2345EF'};
    expect(isValidWalkinCode(parlor,'ABCD2345EF')).toBe(true);
    expect(isValidWalkinCode(parlor,'abcd2345ef')).toBe(true);
    expect(isValidWalkinCode(parlor,'ABCD2345EG')).toBe(false);
    expect(isValidWalkinCode(parlor,'')).toBe(false);
    expect(isValidWalkinCode(parlor,undefined)).toBe(false);
    expect(isValidWalkinCode({},'ABCD2345EF')).toBe(false); // no code set -> counter closed
    expect(isValidWalkinCode(null,'ABCD2345EF')).toBe(false);
  });
});

// Admin counter ops: mark-paid-and-activate idempotency, activate due flag,
// extend conflict + extra-due collection. Real service code on in-memory Mongo.
import {Types} from 'mongoose';
import {Payment,PushSubscription} from '../src/models';
import {markPaidAndActivate,activateBooking,extendBooking,extraChargeFor,findExtendConflict,istTodayStr} from '../src/services/admin-booking.service';
import {getVapidPublicKey,sendAdminPush} from '../src/services/push.service';
describe('admin mark-paid/activate/extend',()=>{
  const oid=()=>new Types.ObjectId();
  let stationId:any,userId:any,parlorId:any,seq=0;
  async function mkBooking(over:any={}){
    seq++;
    return Booking.create({code:`PSBTESTX${seq}`,userId,parlorId,stationId,date:istTodayStr(),
      start:'10:00',end:'12:00',startMin:600,endMin:720,durationHours:2,playerCount:2,
      pricePerHourPerPersonPaise:12000,total:480,totalPaise:48000,
      paymentStatus:'upi_pending',status:'confirmed',qrToken:`tok-${seq}-${Date.now()}`,...over});
  }
  it('mark-paid-and-activate: collects once, activates, idempotent retry',async()=>{
    const mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try{
      stationId=oid(); userId=oid(); parlorId=oid();
      const b:any=await mkBooking();
      const r1:any=await markPaidAndActivate(String(b._id),{method:'UPI'});
      expect(r1.activated).toBe(true); expect(r1.alreadyActive).toBe(false); expect(r1.collected).toBe(480);
      expect(r1.booking.paymentStatus).toBe('paid'); expect(r1.booking.status).toBe('checked_in');
      expect(r1.booking.checkedInAt).toBeTruthy();
      expect(await Payment.countDocuments({bookingId:b._id,status:'paid',kind:'collection'})).toBe(1);
      const r2:any=await markPaidAndActivate(b.code,{}); // by code, retry
      expect(r2.alreadyActive).toBe(true); expect(r2.collected).toBe(0);
      expect(await Payment.countDocuments({bookingId:b._id,status:'paid',kind:'collection'})).toBe(1);

      // cancelled + not-today are 422 with codes
      const c:any=await mkBooking({status:'cancelled',paymentStatus:'paid'});
      await expect(markPaidAndActivate(String(c._id))).rejects.toMatchObject({status:422,code:'BOOKING_CANCELLED'});
      const f:any=await mkBooking({date:'2099-01-01',paymentStatus:'paid'});
      await expect(markPaidAndActivate(String(f._id))).rejects.toMatchObject({status:422,code:'NOT_TODAY'});

      // activate alone: pay_at_parlor allowed but due flagged; upi_pending blocked
      const pap:any=await mkBooking({paymentStatus:'pay_at_parlor'});
      const ra:any=await activateBooking(String(pap._id));
      expect(ra.activated).toBe(true); expect(ra.paymentDue).toBe(true); expect(ra.amountDue).toBe(480);
      const ra2:any=await activateBooking(String(pap._id));
      expect(ra2.alreadyActive).toBe(true); expect(ra2.paymentDue).toBe(true);
      const upi:any=await mkBooking();
      await expect(activateBooking(String(upi._id))).rejects.toMatchObject({status:422,code:'PAYMENT_PENDING'});
    } finally { await mongoose.disconnect(); await mongod.stop(); }
  },60000);

  it('extend: conflict 409 with next booking; success charges snapshot rate, extra due collected once',async()=>{
    const mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try{
      stationId=oid(); userId=oid(); parlorId=oid();
      const b:any=await mkBooking({status:'checked_in',paymentStatus:'paid',checkedInAt:new Date()});
      const next:any=await mkBooking({start:'12:00',end:'13:00',startMin:720,endMin:780,durationHours:1,paymentStatus:'paid'});
      await expect(extendBooking(String(b._id),1)).rejects.toMatchObject({status:409,code:'EXTEND_CONFLICT',nextBookingId:String(next._id)});
      await expect(extendBooking(String(b._id),3)).rejects.toMatchObject({status:400,code:'INVALID_EXTRA_HOURS'});
      // move next booking away -> extend succeeds: 120/hr x 2 players x 1h = 240
      next.startMin=840; next.endMin=900; next.start='14:00'; next.end='15:00'; await next.save();
      const r:any=await extendBooking(String(b._id),1);
      expect(r.extraCharge).toBe(240); expect(r.booking.endMin).toBe(780); expect(r.booking.end).toBe('13:00');
      expect(r.booking.durationHours).toBe(3); expect(r.booking.total).toBe(720);
      expect(r.booking.paymentStatus).toBe('pay_at_parlor'); expect(r.extraDue).toBe(240);
      // collecting the extension due charges 240 only, stays active, idempotent
      const pay1:any=await markPaidAndActivate(String(b._id),{method:'Cash'});
      expect(pay1.alreadyActive).toBe(true); expect(pay1.collected).toBe(240);
      expect(pay1.booking.paymentStatus).toBe('paid'); expect(pay1.booking.extraDue).toBe(0);
      const pays:any[]=await Payment.find({bookingId:b._id,status:'paid'});
      expect(pays).toHaveLength(1); expect(pays[0].amount).toBe(240);
      const pay2:any=await markPaidAndActivate(String(b._id),{});
      expect(pay2.collected).toBe(0);
      expect(await Payment.countDocuments({bookingId:b._id,status:'paid'})).toBe(1);
      // completed cannot extend
      const done:any=await mkBooking({status:'completed',paymentStatus:'paid'});
      await expect(extendBooking(String(done._id),1)).rejects.toMatchObject({status:422,code:'CANNOT_EXTEND'});
    } finally { await mongoose.disconnect(); await mongod.stop(); }
  },60000);

  it('pure helpers: snapshot/fallback rate, touching interval is not a conflict',()=>{
    expect(extraChargeFor({pricePerHourPerPersonPaise:7000,playerCount:3,total:999,durationHours:9},2)).toBe(420);
    expect(extraChargeFor({playerCount:2,total:480,durationHours:2},1)).toBe(240); // fallback 120/person/hr
    const others=[{_id:'a',startMin:780,endMin:840},{_id:'b',startMin:720,endMin:780}];
    expect(findExtendConflict(others,'self',720,780)?._id).toBe('b');
    expect(findExtendConflict(others,'self',720,720)).toBeNull();
    expect(findExtendConflict([others[0]],'self',720,780)).toBeNull(); // touches at 780
  });

  it('web push: VAPID keys generate once + persist; dead endpoint fails soft, no throw',async()=>{
    const mongod=await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try{
      const k1=await getVapidPublicKey(); const k2=await getVapidPublicKey();
      expect(k1).toBeTruthy(); expect(k2).toBe(k1);
      await PushSubscription.create({endpoint:'https://127.0.0.1:9/push/x',keys:{p256dh:k1!,auth:Buffer.alloc(16,7).toString('base64url')},deviceId:'test'});
      const r=await sendAdminPush({title:'Test',body:'PSBTEST · ₹100',tag:'t1'});
      expect(r.sent).toBe(0); expect(r.failed).toBe(1); expect(r.pruned).toBe(0); // conn refused != 404/410
      expect(await PushSubscription.countDocuments({})).toBe(1);
    } finally { await mongoose.disconnect(); await mongod.stop(); }
  },60000);
});
