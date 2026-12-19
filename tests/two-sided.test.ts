import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import mongoose,{Types} from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {Parlor,User,GamingStation,ConsoleType,Booking,PaymentAttempt,PaymentObservation} from '../src/models';
import {getOrCreatePaymentAttempt,claimUpiPayment,allocateUniquePaise} from '../src/services/payment.service';
import {ingestEvidence,tryTwoSidedAutoConfirm} from '../src/services/connect.service';

let mongod:MongoMemoryServer,parlor:any,user:any,station:any;let seq=0;
async function mkBooking(total=120){
  seq++;
  return Booking.create({code:'PSBTS'+seq,userId:user._id,parlorId:parlor._id,stationId:station._id,
    date:'2026-12-20',start:'10:00',end:'11:00',startMin:600,endMin:660,total,totalPaise:total*100,
    paymentStatus:'upi_pending',status:'pending',qrToken:'tok-ts-'+seq});
}
beforeAll(async()=>{
  mongod=await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  parlor=await Parlor.create({name:'NOVYX',address:'Varanasi',lat:25,lng:82,upiId:'paytm.s4fqh7j@pty',
    paymentConfig:{paymentMode:'merchant_intent',recipientVpa:'paytm.s4fqh7j@pty',registeredName:'Chandra Prakash Rai',
      providerName:'Paytm',merchantIntentEnabled:true,verifiedMerchantConfiguration:true,autoConfirmMode:'BOTH_SIDES'}});
  user=await User.create({name:'Test',phone:'9999999999',passwordHash:'x'});
  const ct=await ConsoleType.create({name:'PS5',slug:'ps5ts',pricePerHour:120});
  station=await GamingStation.create({parlorId:parlor._id,name:'S1',consoleTypeId:ct._id});
});
afterAll(async()=>{await mongoose.disconnect();await mongod.stop();});

describe('exact amount (offset 0) + two-sided auto-confirm',()=>{
  it('exact amount: offset 0, ₹1.00 aur ₹120.00 hi payable',async()=>{
    const b1=await mkBooking(1),b2=await mkBooking();
    const a1=(await getOrCreatePaymentAttempt(b1,parlor)).attempt;
    const a2=(await getOrCreatePaymentAttempt(b2,parlor)).attempt;
    expect(a1.baseAmountPaise).toBe(100);
    expect(a1.uniqueOffsetPaise).toBe(0);
    expect(a1.amountPaise).toBe(100);
    expect(a2.uniqueOffsetPaise).toBe(0);
    expect(a2.amountPaise).toBe(12000);
    expect(await allocateUniquePaise(100)).toBe(0);
    // purana offset wala awaiting attempt bhi exact par normalize ho jata hai
    a1.amountPaise=105;a1.uniqueOffsetPaise=5;await a1.save();
    const again=(await getOrCreatePaymentAttempt(b1,parlor)).attempt;
    expect(again.amountPaise).toBe(100);expect(again.uniqueOffsetPaise).toBe(0);
    await PaymentAttempt.updateMany({_id:{$in:[a1._id,a2._id]}},{$set:{status:'expired'}});
  });
  it('both sides: claim + exact credit auto-confirms; duplicate event no double',async()=>{
    const b=await mkBooking(70);
    const a=(await getOrCreatePaymentAttempt(b,parlor)).attempt;
    // credit pehle, claim baad me (BOTH_SIDES: credit alone confirm nahi)
    const ev={eventId:'ev-ts-1',amountPaise:a.amountPaise,receivingAccountId:'paytm.s4fqh7j@pty',
      receivingAccount:'paytm.s4fqh7j@pty',reference:'123456789012',observedAt:new Date().toISOString(),sourceApp:'paytm'};
    await ingestEvidence(ev,null);
    expect((await Booking.findById(b._id))!.paymentStatus).not.toBe('paid');
    await claimUpiPayment(b,parlor,undefined,new Date(),'9012');
    const r=await tryTwoSidedAutoConfirm({bookingId:b._id});
    expect(r.confirmed).toBe(true);
    const fresh:any=await Booking.findById(b._id);
    expect(fresh.paymentStatus).toBe('paid');expect(fresh.status).toBe('confirmed');
    expect(fresh.autoConfirmedBy).toBe('AUTO_BOTH_SIDES');
    const dup=await ingestEvidence(ev,null);
    expect(dup.duplicate).toBe(true);
    expect(await PaymentObservation.countDocuments({eventId:'ev-ts-1'})).toBe(1);
  });
  it('wrong amount does not auto-confirm',async()=>{
    const b=await mkBooking(71);
    const a=(await getOrCreatePaymentAttempt(b,parlor)).attempt;
    await claimUpiPayment(b,parlor,undefined,new Date());
    await ingestEvidence({eventId:'ev-ts-2',amountPaise:7000,receivingAccountId:'paytm.s4fqh7j@pty',
      receivingAccount:'paytm.s4fqh7j@pty',observedAt:new Date().toISOString(),sourceApp:'paytm'},null);
    const r=await tryTwoSidedAutoConfirm({bookingId:b._id});
    expect(r.confirmed).toBe(false);
    expect((await Booking.findById(b._id))!.paymentStatus).not.toBe('paid');
    expect(a.amountPaise).toBe(7100);
  });
  it('UTR last4 mismatch -> NEEDS_REVIEW, not paid',async()=>{
    const b=await mkBooking(72);
    const a=(await getOrCreatePaymentAttempt(b,parlor)).attempt;
    await claimUpiPayment(b,parlor,undefined,new Date(),'1111');
    await ingestEvidence({eventId:'ev-ts-3',amountPaise:a.amountPaise,receivingAccountId:'paytm.s4fqh7j@pty',
      receivingAccount:'paytm.s4fqh7j@pty',reference:'999999999999',observedAt:new Date().toISOString(),sourceApp:'paytm'},null);
    const fresh:any=await Booking.findById(b._id);
    expect(fresh.paymentStatus).not.toBe('paid');
    const obs:any=await PaymentObservation.findOne({eventId:'ev-ts-3'});
    expect(obs.matchStatus).toBe('REVIEW_REQUIRED');
  });
  it('same exact amount multiple active -> NEEDS_REVIEW, auto-confirm nahi',async()=>{
    const b1=await mkBooking(80),b2=await mkBooking(80);
    await getOrCreatePaymentAttempt(b1,parlor);
    await getOrCreatePaymentAttempt(b2,parlor);
    await claimUpiPayment(b1,parlor,undefined,new Date());
    await claimUpiPayment(b2,parlor,undefined,new Date());
    await ingestEvidence({eventId:'ev-ts-amb',amountPaise:8000,receivingAccountId:'paytm.s4fqh7j@pty',
      receivingAccount:'paytm.s4fqh7j@pty',observedAt:new Date().toISOString(),sourceApp:'paytm'},null);
    const r=await tryTwoSidedAutoConfirm({bookingId:b1._id});    expect(r.confirmed).toBe(false);expect(r.needsReview).toBe(true);
    expect((await Booking.findById(b1._id))!.paymentStatus).not.toBe('paid');
    expect((await Booking.findById(b2._id))!.paymentStatus).not.toBe('paid');
    const obs:any=await PaymentObservation.findOne({eventId:'ev-ts-amb'});
    expect(obs.matchStatus).toBe('REVIEW_REQUIRED');
  });
  it('MANUAL_ONLY never auto-confirms',async()=>{
    parlor.paymentConfig.autoConfirmMode='MANUAL_ONLY';await parlor.save();
    const b=await mkBooking(73);
    const a=(await getOrCreatePaymentAttempt(b,parlor)).attempt;
    await claimUpiPayment(b,parlor,undefined,new Date());
    await ingestEvidence({eventId:'ev-ts-4',amountPaise:a.amountPaise,receivingAccountId:'paytm.s4fqh7j@pty',
      receivingAccount:'paytm.s4fqh7j@pty',observedAt:new Date().toISOString(),sourceApp:'paytm'},null);
    expect((await Booking.findById(b._id))!.paymentStatus).not.toBe('paid');
    parlor.paymentConfig.autoConfirmMode='BOTH_SIDES';await parlor.save();
  });
});
