import {describe,it,expect,beforeAll,afterAll,beforeEach} from 'vitest';
import mongoose,{Types} from 'mongoose';
import crypto from 'crypto';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {app} from '../src/app';
import {
  User,Parlor,GamingStation,Booking,PaymentAttempt,AdminSession,
  ObserverDevice,PaymentObservation,PaymentReconciliationCase,AdminAlert,
} from '../src/models';
import {sha} from '../src/middleware/adminAuth';
import {ADMIN_CREDENTIAL_VERSION} from '../src/config/admin.config';
import {canonicalString,paymentDetectedFor,derToRawSignature,verifyDeviceSignature,verifyDeviceSignatureAsync} from '../src/services/connect.service';
import {parseEvidenceText,parseStatementCsv} from '../src/services/connect-parser';
import {__resetRateLimits} from '../src/routes/connect';

// ── pure parsers ────────────────────────────────────────────────────────────
describe('parseEvidenceText',()=>{
  it('extracts amount, UTR and payer from a Navi-style credit alert',()=>{
    const p=parseEvidenceText(
      '₹480.00 credited to your account from RAHUL SHARMA via UPI. UTR: 612345678901');
    expect(p.amountPaise).toBe(48000);
    expect(p.reference).toBe('612345678901');
    expect(p.payerName).toBe('RAHUL SHARMA');
    expect(p.isCredit).toBe(true);
  });
  it('Rs. amounts, booking-code reference, debit detection, empty text',()=>{
    expect(parseEvidenceText('Rs. 1,200.50 received. Note PSBABC123').amountPaise).toBe(120050);
    expect(parseEvidenceText('Rs. 1,200.50 received. Note PSBABC123').reference).toBe('PSBABC123');
    expect(parseEvidenceText('₹100 debited from your account').isCredit).toBe(false);
    expect(parseEvidenceText('hello')).toEqual({});
  });
});
describe('parseStatementCsv',()=>{
  it('parses quoted CSV, DD/MM/YYYY IST dates, credit/debit and references',()=>{
    const {rows,errors}=parseStatementCsv([
      'Date,Description,UTR,Credit,Debit,Balance',
      '13/12/2026,"UPI credit, from Rahul",612345678901,"480.00",,"5,480.00"',
      '13/12/2026,Withdrawal,,,"100.00","5,380.00"',
      'bad,row,,,,',
    ].join('\n'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({amountPaise:48000,direction:'credit',reference:'612345678901'});
    expect(rows[0].observedAt.toISOString()).toBe('2026-12-12T18:30:00.000Z'); // 13 Dec 00:00 IST
    expect(rows[1]).toMatchObject({amountPaise:-10000,direction:'debit'});
    expect(errors).toHaveLength(1);
  });
});

// ── integration ─────────────────────────────────────────────────────────────
let mongod:MongoMemoryServer,server:any,base:string;
let adminCookie='',csrf='';
const keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const pubJwk=keys.publicKey.export({format:'jwk'});
let deviceId='';

async function req(method:string,path:string,opts:any={}){
  const body=opts.body!==undefined?JSON.stringify(opts.body):undefined;
  const headers:any={'Content-Type':'application/json',...(opts.headers||{})};
  if(opts.admin){headers.Cookie=adminCookie;headers['X-CSRF-Token']=csrf;}
  if(opts.sign){
    const ts=String(opts.timestamp??Date.now());
    const nonce=opts.nonce||crypto.randomBytes(16).toString('hex');
    const canonical=canonicalString(method,path.split('?')[0],opts.sign,ts,nonce,body||'');
    const sig=crypto.sign('sha256',Buffer.from(canonical),
      {key:opts.signKey||keys.privateKey,dsaEncoding:'der'}).toString('base64');
    Object.assign(headers,{'X-Device-Id':opts.sign,'X-Timestamp':ts,
      'X-Nonce':nonce,'X-Signature':opts.badSig?Buffer.from('bad').toString('base64'):sig});
  }
  const r=await fetch(base+path,{method,headers,body});
  const json:any=await r.json().catch(()=>({}));
  return{status:r.status,json};
}
async function pairAndRegister(){
  const pc=await req('POST','/api/admin/connect/pairing-code',{admin:true,body:{}});
  expect(pc.status).toBe(201);
  expect(pc.json.data.receivingAccountId).toBe('navi'); // default
  const reg=await req('POST','/api/connect/register',{body:{
    pairingCode:pc.json.data.pairingCode,publicKeyJwk:pubJwk,
    deviceName:'Test observer',platform:'android'}});
  expect(reg.status).toBe(201);
  deviceId=reg.json.data.deviceId;
  return pc.json.data.pairingCode;
}
async function makeBookingAttempt(amountPaise=48000,over:any={}){
  const user:any=await User.create({name:'Cust',phone:`9${Math.floor(1e8+Math.random()*9e8)}`,
    passwordHash:'x'});
  const parlor:any=await Parlor.findOne();
  const station:any=await GamingStation.findOne();
  const booking:any=await Booking.create({
    code:`PSB${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    userId:user._id,parlorId:parlor._id,stationId:station._id,
    date:'2026-12-14',start:'10:00',end:'11:00',total:amountPaise/100,totalPaise:amountPaise,
    paymentStatus:'upi_pending',status:'pending',qrToken:crypto.randomUUID(),...over.booking});
  const attempt:any=await PaymentAttempt.create({
    bookingId:booking._id,customerId:user._id,amountPaise,
    recipientVpaSnapshot:'chandrarai655@naviaxis',receivingAccountId:'navi',
    status:'awaiting_payment',expiresAt:new Date(Date.now()+10*60000),...over.attempt});
  return{user,booking,attempt};
}

beforeAll(async()=>{
  mongod=await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await mongoose.syncIndexes();
  server=app.listen(0);
  base=`http://127.0.0.1:${server.address().port}`;
  const token=crypto.randomBytes(32).toString('hex');
  csrf=crypto.randomBytes(32).toString('hex');
  await AdminSession.create({tokenHash:sha(token),csrfHash:sha(csrf),
    credentialVersion:ADMIN_CREDENTIAL_VERSION,
    expiresAt:new Date(Date.now()+3600000),idleExpiresAt:new Date(Date.now()+3600000)});
  adminCookie=`admin_session=${token}`;
  const parlor:any=await Parlor.create({name:'NOVYX',address:'x',lat:1,lng:1,
    upiId:'chandrarai655@naviaxis',upiName:'CHANDRA PRAKASH RAI'});
  const {ConsoleType}=await import('../src/models');
  const ct:any=await ConsoleType.create({name:'PS5',slug:'ps5',pricePerHour:120});
  await GamingStation.create({parlorId:parlor._id,name:'S1',consoleTypeId:ct._id});
},60000);
afterAll(async()=>{server?.close();await mongoose.disconnect();await mongod.stop();});
beforeEach(()=>__resetRateLimits());

describe('pairing + registration',()=>{
  it('admin pairing code is single-use; register returns deviceId + scopes',async()=>{
    const code=await pairAndRegister();
    expect(deviceId).toBeTruthy();
    const again=await req('POST','/api/connect/register',{body:{
      pairingCode:code,publicKeyJwk:pubJwk}});
    expect(again.status).toBe(401);
    expect(again.json.error).toBe('PAIRING_CODE_INVALID');
    const devices=await req('GET','/api/admin/connect/devices',{admin:true});
    expect(devices.json.data).toHaveLength(1);
    expect(devices.json.data[0]).toMatchObject({deviceId,status:'active',
      receivingAccountId:'navi',scopes:['evidence:write','heartbeat']});
    // No admin session -> 401; mutation without CSRF -> 403.
    expect((await req('GET','/api/admin/connect/devices')).status).toBe(401);
    const noCsrf=await fetch(base+'/api/admin/connect/pairing-code',{
      method:'POST',headers:{'Content-Type':'application/json',Cookie:adminCookie},body:'{}'});
    expect(noCsrf.status).toBe(403);
  });
  it('rejects non-P-256 keys and wrong pairing codes',async()=>{
    const rsa=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
    const pc=await req('POST','/api/admin/connect/pairing-code',{admin:true,body:{}});
    const bad=await req('POST','/api/connect/register',{body:{
      pairingCode:pc.json.data.pairingCode,
      publicKeyPem:rsa.publicKey.export({type:'spki',format:'pem'})}});
    expect(bad.status).toBe(400);expect(bad.json.error).toBe('INVALID_PUBLIC_KEY');
    // Code was NOT consumed by the failed key validation.
    const okReg=await req('POST','/api/connect/register',{body:{
      pairingCode:pc.json.data.pairingCode,publicKeyJwk:pubJwk}});
    expect(okReg.status).toBe(201);
    expect(okReg.json.data.deviceId).toBe(deviceId); // same key re-pair reuses device
  });
});

describe('signed device requests',()=>{
  it('challenge + heartbeat with valid signature',async()=>{
    const ch=await req('POST','/api/connect/challenge',{sign:deviceId,body:{}});
    expect(ch.status).toBe(200);expect(ch.json.data.challenge).toBeTruthy();
    const hb=await req('POST','/api/connect/heartbeat',{sign:deviceId,body:{
      challenge:ch.json.data.challenge,batteryPercent:80,notificationAccessEnabled:true}});
    expect(hb.status).toBe(200);expect(hb.json.data.ok).toBe(true);
    // Challenge is single-use.
    const hb2=await req('POST','/api/connect/heartbeat',{sign:deviceId,body:{
      challenge:ch.json.data.challenge}});
    expect(hb2.status).toBe(401);expect(hb2.json.error).toBe('CHALLENGE_INVALID');
  });
  it('invalid signature, replayed nonce and stale timestamp are rejected',async()=>{
    const bad=await req('POST','/api/connect/heartbeat',{sign:deviceId,badSig:true,body:{}});
    expect(bad.status).toBe(401);expect(bad.json.error).toBe('SIGNATURE_INVALID');
    const nonce=crypto.randomBytes(16).toString('hex');
    expect((await req('POST','/api/connect/heartbeat',{sign:deviceId,nonce,body:{}})).status).toBe(200);
    const replay=await req('POST','/api/connect/heartbeat',{sign:deviceId,nonce,body:{}});
    expect(replay.status).toBe(409);expect(replay.json.error).toBe('NONCE_REPLAY');
    const stale=await req('POST','/api/connect/heartbeat',
      {sign:deviceId,timestamp:Date.now()-10*60000,body:{}});
    expect(stale.status).toBe(401);expect(stale.json.error).toBe('TIMESTAMP_OUT_OF_WINDOW');
  });
});

describe('evidence matching',()=>{
  it('single exact amount+account+window -> POSSIBLE_MATCH, detected flag, NOT paid',async()=>{
    const {booking,attempt}=await makeBookingAttempt(48000);
    const ev=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      eventId:'evt-possible-1',amountPaise:48000,receivingAccountId:'navi',
      observedAt:new Date().toISOString(),source:'notification',
      markPaid:true,paymentStatus:'paid',bookingId:String(booking._id)}});
    expect(ev.status).toBe(201);
    expect(ev.json.data).toMatchObject({matchStatus:'POSSIBLE_MATCH',
      matchedAttemptId:String(attempt._id),matchedBookingId:String(booking._id),
      markBookingPaid:false,duplicate:false});
    const b:any=await Booking.findById(booking._id);
    expect(b.paymentStatus).toBe('upi_pending'); // observer cannot mark paid
    expect(b.paymentEvidenceDetectedAt).toBeTruthy();
    const a:any=await PaymentAttempt.findById(attempt._id);
    expect(a.status).toBe('awaiting_payment');
    expect(a.verificationStatus).toBe('evidence_observed');
    // Durable admin alert + open case exist.
    expect(await AdminAlert.countDocuments({type:'connect_evidence'})).toBeGreaterThan(0);
    expect(await paymentDetectedFor(b)).toMatchObject(
      {paymentDetected:true,detectionStatus:'POSSIBLE_MATCH'});
    const kase:any=await PaymentReconciliationCase.findOne({
      observationId:new Types.ObjectId(ev.json.data.id)});
    expect(kase.status).toBe('OPEN');
  });
  it('exact reference match -> EVIDENCE_MATCHED; duplicate eventId idempotent',async()=>{
    const {booking,attempt}=await makeBookingAttempt(12000,
      {attempt:{transactionReference:'612345678901'}});
    const body={eventId:'evt-ref-1',amountPaise:12000,receivingAccountId:'navi',
      reference:'612345678901',observedAt:new Date().toISOString()};
    const ev=await req('POST','/api/connect/evidence',{sign:deviceId,body});
    expect(ev.json.data.matchStatus).toBe('EVIDENCE_MATCHED');
    expect(ev.json.data.matchedBookingId).toBe(String(booking._id));
    const dup=await req('POST','/api/connect/evidence',{sign:deviceId,body});
    expect(dup.status).toBe(200);
    expect(dup.json.data).toMatchObject({duplicate:true,id:ev.json.data.id});
    expect(await PaymentObservation.countDocuments({eventId:'evt-ref-1'})).toBe(1);
    // Same credit via another channel/eventId -> DUPLICATE_EVIDENCE.
    const dup2=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      ...body,eventId:'evt-ref-1-sms',source:'sms'}});
    expect(dup2.json.data.matchStatus).toBe('DUPLICATE_EVIDENCE');
    // Same eventId, different payload -> conflict.
    const conflict=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      ...body,amountPaise:99900}});
    expect(conflict.status).toBe(409);
    expect(conflict.json.error).toBe('EVENT_ID_CONFLICT');
    void attempt;
  });
  it('two same-amount candidates -> AMBIGUOUS, neither booking paid/detected-matched',async()=>{
    const one=await makeBookingAttempt(70000);
    const two=await makeBookingAttempt(70000);
    const ev=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      eventId:'evt-ambig-1',amountPaise:70000,receivingAccountId:'navi',
      observedAt:new Date().toISOString()}});
    expect(ev.json.data.matchStatus).toBe('AMBIGUOUS');
    expect(ev.json.data.matchedBookingId).toBeNull();
    expect(ev.json.data.candidateBookingIds.sort()).toEqual(
      [String(one.booking._id),String(two.booking._id)].sort());
    for(const x of [one,two]){
      const b:any=await Booking.findById(x.booking._id);
      expect(b.paymentStatus).toBe('upi_pending');
    }
    // Admin reconcile: confirm one + markPaid runs existing verifyPayment.
    const rec=await req('POST','/api/admin/connect/reconcile',{admin:true,body:{
      observationId:ev.json.data.id,action:'confirm_match',
      attemptId:String(one.attempt._id),markPaid:true}});
    expect(rec.status).toBe(200);
    expect(rec.json.data).toMatchObject({matchStatus:'EVIDENCE_MATCHED',markedPaid:true});
    const paid:any=await Booking.findById(one.booking._id);
    expect(paid.paymentStatus).toBe('paid');
    const other:any=await Booking.findById(two.booking._id);
    expect(other.paymentStatus).toBe('upi_pending');
  });
  it('unmatched amount and wrong receiving account -> UNMATCHED',async()=>{
    const ev=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      eventId:'evt-unmatched-1',amountPaise:33300,receivingAccountId:'navi',
      observedAt:new Date().toISOString()}});
    expect(ev.json.data.matchStatus).toBe('UNMATCHED');
    const scope=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      eventId:'evt-scope-1',amountPaise:48000,receivingAccountId:'other-account',
      observedAt:new Date().toISOString()}});
    expect(scope.status).toBe(403);expect(scope.json.error).toBe('ACCOUNT_SCOPE');
  });
  it('evidence for an expired attempt -> REVIEW_REQUIRED, not matched',async()=>{
    const {booking}=await makeBookingAttempt(61000,{attempt:{
      status:'expired',expiresAt:new Date(Date.now()-60000)}});
    const ev=await req('POST','/api/connect/evidence',{sign:deviceId,body:{
      eventId:'evt-review-1',amountPaise:61000,receivingAccountId:'navi',
      observedAt:new Date().toISOString()}});
    expect(ev.json.data.matchStatus).toBe('REVIEW_REQUIRED');
    expect(ev.json.data.matchedBookingId).toBeNull();
    expect((await Booking.findById(booking._id) as any).paymentStatus).toBe('upi_pending');
  });
  it('batch ingest reports per-event results',async()=>{
    await makeBookingAttempt(25000);
    const r=await req('POST','/api/connect/evidence/batch',{sign:deviceId,body:{events:[
      {eventId:'evt-batch-1',amountPaise:25000,receivingAccountId:'navi',
       observedAt:new Date().toISOString()},
      {eventId:'evt-batch-2',amountPaise:-5},
    ]}});
    expect(r.status).toBe(200);
    // Contract: accepted is the id list Android marks sent, results is detail.
    expect(r.json.data.accepted).toEqual(['evt-batch-1']);
    expect(r.json.data.acceptedCount).toBe(1);
    expect(r.json.data.rejected).toEqual(['evt-batch-2']);
    expect(r.json.data.results[0].matchStatus).toBe('POSSIBLE_MATCH');
    expect(r.json.data.results[1].ok).toBe(false);
  });
  it('observer has no mark-paid route and cannot use admin APIs',async()=>{
    const {booking}=await makeBookingAttempt(51000);
    const mp=await req('POST',`/api/connect/bookings/${booking._id}/mark-paid`,
      {sign:deviceId,body:{}});
    expect(mp.status).toBe(404);
    const adm=await req('POST',`/api/admin/bookings/${booking._id}/mark-paid`,
      {sign:deviceId,body:{}});
    expect(adm.status).toBe(401);
    const b:any=await Booking.findById(booking._id);
    expect(b.paymentStatus).toBe('upi_pending');
  });
});

describe('statement import + health + evidence list',()=>{
  it('CSV import creates records, matches credits, dedupes on re-import',async()=>{
    const {booking,attempt}=await makeBookingAttempt(99000);
    // Observed "now" so it falls in the attempt window: use today's IST date.
    const now=new Date();
    const dd=String(now.getUTCDate()).padStart(2,'0'),
      mm=String(now.getUTCMonth()+1).padStart(2,'0'),yyyy=now.getUTCFullYear();
    const csv=['Date,Description,UTR,Credit,Debit,Balance',
      `${dd}/${mm}/${yyyy},UPI credit,700000000001,990.00,,1990.00`,
      `${dd}/${mm}/${yyyy},Withdrawal,, ,50.00,1940.00`].join('\n');
    // Backdate the attempt into the statement row's window (midnight IST)
    // so the credit matches through the same engine.
    const stmtAt=new Date(Date.UTC(yyyy,+mm-1,+dd)-330*60000);
    await PaymentAttempt.collection.updateOne({_id:attempt._id},{$set:{
      createdAt:new Date(stmtAt.getTime()-5*60000),
      expiresAt:new Date(stmtAt.getTime()+5*60000)}});
    const imp=await req('POST','/api/admin/connect/statement/import',
      {admin:true,body:{csv,receivingAccountId:'navi'}});
    expect(imp.status).toBe(200);
    expect(imp.json.data).toMatchObject({totalRows:2,imported:2,duplicates:0,creditsMatched:1});
    expect(imp.json.data.results[0].matchStatus).toBe('POSSIBLE_MATCH');
    const imp2=await req('POST','/api/admin/connect/statement/import',
      {admin:true,body:{csv,receivingAccountId:'navi'}});
    expect(imp2.json.data).toMatchObject({imported:0,duplicates:2});
    expect((await Booking.findById(booking._id) as any).paymentStatus).toBe('upi_pending');
  });
  it('health + evidence list expose devices, statuses and cases',async()=>{
    const health=await req('GET','/api/admin/connect/health',{admin:true});
    expect(health.status).toBe(200);
    expect(health.json.data.devices.active).toBe(1);
    expect(health.json.data.openCases).toBeGreaterThan(0);
    const list=await req('GET','/api/admin/connect/evidence?status=EVIDENCE_MATCHED',{admin:true});
    expect(list.json.data.total).toBeGreaterThanOrEqual(1);
    expect(list.json.data.evidence[0].case).toBeTruthy();
  });
});

// Exact Android Navi Connect wire shape (ApiClient.java): register sends
// publicKeySpkiBase64 and reads {data:{deviceId,challenge}}; heartbeat sends
// pendingCount/listenerConnected; batch events carry id/sourceApp/
// classification/senderName/title/body/postedAt and the app reads
// {data:{accepted:[ids],results}}.
describe('android contract alignment',()=>{
  const androidKeys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const spkiBase64=(androidKeys.publicKey.export({type:'spki',format:'der'}) as Buffer)
    .toString('base64');
  let androidDeviceId='';
  it('register with publicKeySpkiBase64, answer challenge, heartbeat, batch evidence',async()=>{
    const {booking,attempt}=await makeBookingAttempt(43200);
    const pc=await req('POST','/api/admin/connect/pairing-code',{admin:true,body:{}});
    expect(pc.status).toBe(201);
    // Non-P-256 SPKI is rejected and does not consume the pairing code.
    const rsa=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
    const bad=await req('POST','/api/connect/register',{body:{
      pairingCode:pc.json.data.pairingCode,
      publicKeySpkiBase64:(rsa.publicKey.export({type:'spki',format:'der'}) as Buffer)
        .toString('base64')}});
    expect(bad.status).toBe(400);expect(bad.json.error).toBe('INVALID_PUBLIC_KEY');
    const reg=await req('POST','/api/connect/register',{body:{
      pairingCode:pc.json.data.pairingCode,deviceName:'samsung SM-S911B',
      platform:'android',appVersion:'1.0.0',publicKeySpkiBase64:spkiBase64,
      signatureAlg:'ECDSA-P256-SHA256'}});
    expect(reg.status).toBe(201);
    androidDeviceId=reg.json.data.deviceId;
    expect(androidDeviceId).toBeTruthy();
    expect(reg.json.deviceId).toBe(androidDeviceId); // pre-envelope APK mirror
    expect(reg.json.data.challenge).toBeTruthy();
    const sign={sign:androidDeviceId,signKey:androidKeys.privateKey};
    const ch=await req('POST','/api/connect/challenge',{...sign,body:{
      deviceId:androidDeviceId,challenge:reg.json.data.challenge}});
    expect(ch.status).toBe(200);
    expect(ch.json.data).toMatchObject({ok:true,challengeVerified:true});
    const hb=await req('POST','/api/connect/heartbeat',{...sign,body:{
      deviceId:androidDeviceId,appVersion:'1.0.0',pendingCount:1,paused:false,
      listenerConnected:true,sentAt:Date.now()}});
    expect(hb.status).toBe(200);expect(hb.json.data.ok).toBe(true);
    const now=Date.now();
    const batch=await req('POST','/api/connect/evidence/batch',{...sign,body:{
      deviceId:androidDeviceId,events:[{
        id:'android-evt-1',eventId:'android-evt-1',sourceApp:'navi',source:'navi',
        classification:'INCOMING',amountPaise:43200,senderName:'RAHUL SHARMA',
        payerName:'RAHUL SHARMA',title:'Money received',
        body:'₹432.00 credited to your account from RAHUL SHARMA via UPI',
        rawText:'Money received\n₹432.00 credited to your account from RAHUL SHARMA via UPI',
        postedAt:now,observedAt:now,capturedAt:now}]}});
    expect(batch.status).toBe(200);
    expect(batch.json.data.accepted).toEqual(['android-evt-1']);
    expect(batch.json.accepted).toEqual(['android-evt-1']); // top-level mirror
    expect(batch.json.data.results).toHaveLength(1);
    expect(batch.json.data.results[0]).toMatchObject({eventId:'android-evt-1',
      ok:true,matchStatus:'POSSIBLE_MATCH',
      matchedBookingId:String(booking._id),matchedAttemptId:String(attempt._id)});
    // Evidence only: booking is detected, never marked paid by the device.
    const b:any=await Booking.findById(booking._id);
    expect(b.paymentStatus).toBe('upi_pending');
    expect(b.paymentEvidenceDetectedAt).toBeTruthy();
    const mp=await req('POST',`/api/connect/bookings/${booking._id}/mark-paid`,
      {...sign,body:{markPaid:true}});
    expect(mp.status).toBe(404);
    expect((await Booking.findById(booking._id) as any).paymentStatus)
      .toBe('upi_pending');
  });
  it('legacy Android event shape (id/title/body/postedAt only) also ingests',async()=>{
    const sign={sign:androidDeviceId,signKey:androidKeys.privateKey};
    const now=Date.now();
    const batch=await req('POST','/api/connect/evidence/batch',{...sign,body:{
      deviceId:androidDeviceId,events:[{
        id:'android-evt-legacy',sourceApp:'navi',classification:'INCOMING',
        amountPaise:43200,senderName:'RAHUL SHARMA',title:'Money received',
        body:'₹432.00 credited',postedAt:now,capturedAt:now}]}});
    expect(batch.status).toBe(200);
    expect(batch.json.data.accepted).toEqual(['android-evt-legacy']);
    expect(batch.json.data.results[0].ok).toBe(true);
  });
  it('v1.1.0 multi-app sourceApp stored + exposed, strict app sends no rawText',async()=>{
    const sign={sign:androidDeviceId,signKey:androidKeys.privateKey};
    const now=Date.now();
    const batch=await req('POST','/api/connect/evidence/batch',{...sign,body:{
      deviceId:androidDeviceId,events:[
        {id:'android-evt-phonepe',sourceApp:'phonepe',source:'phonepe',
         appPackage:'com.phonepe.app',classification:'INCOMING',amountPaise:7000,
         senderName:'RAHUL',postedAt:now,observedAt:now},
        {id:'android-evt-whatsapp',sourceApp:'whatsapp',source:'whatsapp',
         appPackage:'com.whatsapp',classification:'INCOMING',amountPaise:7000,
         postedAt:now,observedAt:now}]}});
    expect(batch.status).toBe(200);
    expect(batch.json.data.accepted).toEqual(['android-evt-phonepe','android-evt-whatsapp']);
    const obs:any[]=await PaymentObservation.find(
      {eventId:{$in:['android-evt-phonepe','android-evt-whatsapp']}}).sort({eventId:1});
    expect(obs.map(o=>o.sourceApp)).toEqual(['phonepe','whatsapp']);
    expect(obs[1].rawText).toBeFalsy(); // WhatsApp chat text kabhi store nahi
    const list=await req('GET','/api/admin/connect/evidence',{admin:true});
    expect(list.status).toBe(200);
    const rows=list.json.data.evidence||list.json.data;
    const wa=rows.find((r:any)=>r.eventId==='android-evt-whatsapp');
    expect(wa.sourceApp).toBe('whatsapp');
    expect(wa.appPackage).toBe('com.whatsapp');
  });
});

describe('revoke',()=>{
  it('revoked device gets 403 on signed requests',async()=>{
    const rev=await req('POST',`/api/admin/connect/devices/${deviceId}/revoke`,
      {admin:true,body:{}});
    expect(rev.status).toBe(200);
    expect(rev.json.data.status).toBe('revoked');
    const hb=await req('POST','/api/connect/heartbeat',{sign:deviceId,body:{}});
    expect(hb.status).toBe(403);expect(hb.json.error).toBe('DEVICE_REVOKED');
    const dev:any=await ObserverDevice.findOne({deviceId});
    expect(dev.status).toBe('revoked');
  });
});

describe('device signature encodings (Samsung SIGNATURE_INVALID regression)',()=>{
  it('DER and raw r||s both verify via node + WebCrypto paths',async()=>{
    const {publicKey,privateKey}=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const pem=publicKey.export({type:'spki',format:'pem'}) as string;
    const jwk=publicKey.export({format:'jwk'}) as any;
    const canonical=canonicalString('POST','/api/connect/challenge','dev1','1797169320000','0123456789abcdef0123456789abcdef','{"a":1}');
    const der=crypto.sign('sha256',Buffer.from(canonical),{key:privateKey,dsaEncoding:'der'});
    const raw=derToRawSignature(der)!;
    expect(raw.length).toBe(64);
    expect(verifyDeviceSignature(pem,canonical,der.toString('base64'))).toBe(true);
    expect(verifyDeviceSignature(pem,canonical,raw.toString('base64'))).toBe(true);
    expect(verifyDeviceSignature(pem,canonical,raw.toString('base64url'))).toBe(true);
    const device={publicKeyPem:pem,publicKeyJwk:jwk};
    expect(await verifyDeviceSignatureAsync(device,canonical,der.toString('base64'))).toBe(true);
    expect(await verifyDeviceSignatureAsync(device,canonical,raw.toString('base64'))).toBe(true);
    expect(await verifyDeviceSignatureAsync(device,canonical+'x',raw.toString('base64'))).toBe(false);
  });
});
