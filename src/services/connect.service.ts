// NOVYX Navi Connect — observer-device evidence backend.
//
// Trust model: an admin issues a 2-minute single-use pairing code; the
// Android observer registers its EC P-256 public key against that code and
// thereafter signs every request (ECDSA P-256 / SHA-256) with the private
// key that never leaves the phone. Scope is evidence-only: there is NO
// device route that can mark a booking paid, verify a payment or touch a
// booking's paymentStatus. Evidence matching (payment-matching.ts) only
// attaches observations to PaymentAttempts/bookings for admin verification
// through the existing verifyPayment path.
import crypto from 'crypto';
import {Types} from 'mongoose';
import {
  ObserverDevice,ConnectPairingCode,DeviceNonce,ConnectChallenge,
  PaymentObservation,PaymentReconciliationCase,BankStatementRecord,AdminAlert,
  PaymentAttempt,Booking,Parlor,
} from '../models';
import {matchObserverEvidence,ConnectMatchStatus} from './payment-matching';
import {parseEvidenceText,parseStatementCsv} from './connect-parser';
import {resolvePaymentConfig,verifyPayment,amountPaiseOf} from './payment.service';
import {notifyAdminPush} from './push.service';

export const connectErr=(status:number,code:string,message:string)=>
  Object.assign(new Error(message),{status,code});
export const sha256Hex=(v:string|Buffer)=>crypto.createHash('sha256').update(v).digest('hex');
export const PAIRING_TTL_MS=2*60*1000;
export const SIGNATURE_WINDOW_MS=5*60*1000;
export const DEFAULT_RECEIVING_ACCOUNT_ID='navi';
export const DEVICE_SCOPES=['evidence:write','heartbeat'] as const;

// ── pairing ─────────────────────────────────────────────────────────────────
const CODE_ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
export function generatePairingCode():string{
  const bytes=crypto.randomBytes(8);
  const chars=[...bytes].map(b=>CODE_ALPHABET[b%CODE_ALPHABET.length]).join('');
  return `${chars.slice(0,4)}-${chars.slice(4)}`;
}
export const normalizePairingCode=(v:any)=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export async function createPairingCode(opts:{receivingAccountId?:string;label?:string;createdBy?:string}={}){
  const pairingCode=generatePairingCode();
  const receivingAccountId=String(opts.receivingAccountId||DEFAULT_RECEIVING_ACCOUNT_ID).trim().toLowerCase()||DEFAULT_RECEIVING_ACCOUNT_ID;
  const expiresAt=new Date(Date.now()+PAIRING_TTL_MS);
  await ConnectPairingCode.create({
    codeHash:sha256Hex(normalizePairingCode(pairingCode)),receivingAccountId,
    label:opts.label?String(opts.label).slice(0,80):undefined,
    createdBy:opts.createdBy||'admin',expiresAt});
  return{pairingCode,receivingAccountId,expiresAt,ttlSeconds:PAIRING_TTL_MS/1000};
}

// ── device key handling ─────────────────────────────────────────────────────
// Accepted wire forms (all must be EC P-256 / prime256v1):
//   publicKeySpkiBase64 — base64 (or base64url) of the SPKI DER encoding;
//                         this is what Android Keystore getEncoded() yields.
//   publicKeyPem        — PEM SPKI ("-----BEGIN PUBLIC KEY-----...").
//   publicKeyJwk        — JWK object (or JSON string) {kty:'EC',crv:'P-256',x,y}.
//   publicKey           — any of the above, auto-detected.
export function parseDevicePublicKey(input:any):{pem:string;jwk:any;fingerprint:string}{
  let key:crypto.KeyObject;
  try{
    if(typeof input==='string'&&input.includes('BEGIN')){
      key=crypto.createPublicKey(input);
    }else if(typeof input==='string'&&!input.trim().startsWith('{')){
      // SPKI DER, base64/base64url (Android publicKeySpkiBase64).
      const b64=input.trim().replace(/\s+/g,'').replace(/-/g,'+').replace(/_/g,'/');
      if(!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)||b64.length<40)
        throw new Error('publicKeySpkiBase64 must be base64 SPKI DER');
      const der=Buffer.from(b64,'base64');
      // Buffer.from is lenient about stray chars; require a clean round-trip
      // (modulo padding) so garbage cannot silently decode to some key.
      if(der.toString('base64').replace(/=+$/,'')!==b64.replace(/=+$/,''))
        throw new Error('publicKeySpkiBase64 is not valid base64');
      key=crypto.createPublicKey({key:der,format:'der',type:'spki'});
    }else{
      const jwk=typeof input==='string'?JSON.parse(input):input;
      if(!jwk||jwk.kty!=='EC'||jwk.crv!=='P-256'||!jwk.x||!jwk.y)
        throw new Error('JWK must be EC P-256 with x and y');
      key=crypto.createPublicKey({key:{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y},format:'jwk'});
    }
  }catch(e:any){
    throw connectErr(400,'INVALID_PUBLIC_KEY',
      `publicKey must be EC P-256 as publicKeySpkiBase64 (SPKI DER), publicKeyPem or publicKeyJwk (${e.message})`);
  }
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')
    throw connectErr(400,'INVALID_PUBLIC_KEY','publicKey must be EC P-256 (prime256v1)');
  const pem=key.export({type:'spki',format:'pem'}) as string;
  const der=key.export({type:'spki',format:'der'}) as Buffer;
  return{pem,jwk:key.export({format:'jwk'}),fingerprint:sha256Hex(der)};
}

export async function registerDevice(body:any){
  const code=normalizePairingCode(body?.pairingCode);
  if(!code) throw connectErr(400,'PAIRING_CODE_REQUIRED','pairingCode is required');
  const key=parseDevicePublicKey(
    body?.publicKeySpkiBase64??body?.publicKeySpki??body?.publicKeyJwk
    ??body?.publicKeyPem??body?.publicKey);
  // Single-use: atomically consume only an unused, unexpired code.
  const claimed:any=await ConnectPairingCode.findOneAndUpdate(
    {codeHash:sha256Hex(code),usedAt:null,expiresAt:{$gt:new Date()}},
    {$set:{usedAt:new Date()}},{returnDocument:'after'});
  if(!claimed)
    throw connectErr(401,'PAIRING_CODE_INVALID','Pairing code is wrong, expired or already used. Ask admin for a new code.');
  try{
    // Same active key re-pairing (app reinstall with same Keystore key, or
    // admin re-issues a code): keep the deviceId, refresh the binding.
    let device:any=await ObserverDevice.findOne({keyFingerprint:key.fingerprint,status:'active'});
    if(device){
      device.receivingAccountId=claimed.receivingAccountId;
      if(body?.deviceName) device.name=String(body.deviceName).slice(0,80);
      if(body?.appVersion) device.appVersion=String(body.appVersion).slice(0,40);
      device.lastSeenAt=new Date();await device.save();
    }else{
      device=await ObserverDevice.create({
        deviceId:crypto.randomUUID(),
        name:body?.deviceName?String(body.deviceName).slice(0,80):'Navi Connect observer',
        platform:body?.platform?String(body.platform).slice(0,40):'android',
        appVersion:body?.appVersion?String(body.appVersion).slice(0,40):undefined,
        publicKeyPem:key.pem,publicKeyJwk:key.jwk,keyFingerprint:key.fingerprint,
        receivingAccountId:claimed.receivingAccountId,
        scopes:[...DEVICE_SCOPES],status:'active',
        pairedAt:new Date(),lastSeenAt:new Date()});
    }
    claimed.usedByDeviceId=device.deviceId;await claimed.save();
    return device;
  }catch(e){
    // Registration failed after consuming the code — release it so the admin
    // does not have to mint a new one for a transient failure.
    await ConnectPairingCode.updateOne({_id:claimed._id},{$unset:{usedAt:1,usedByDeviceId:1}}).catch(()=>{});
    throw e;
  }
}
export const publicDevice=(d:any)=>({
  deviceId:d.deviceId,name:d.name,platform:d.platform,appVersion:d.appVersion,
  receivingAccountId:d.receivingAccountId,scopes:d.scopes,status:d.status,
  keyFingerprint:d.keyFingerprint,pairedAt:d.pairedAt,lastSeenAt:d.lastSeenAt,
  lastHeartbeatAt:d.lastHeartbeatAt,lastEvidenceAt:d.lastEvidenceAt,
  health:d.health||null,revokedAt:d.revokedAt||null,
  online:!!d.lastSeenAt&&(Date.now()-new Date(d.lastSeenAt).getTime()<15*60000),
});

// ── signed-request verification ─────────────────────────────────────────────
// Canonical string (UTF-8, LF-joined, no trailing LF):
//   METHOD \n PATH \n DEVICEID \n TIMESTAMP \n NONCE \n BODY_SHA256_HEX
// METHOD uppercase; PATH = pathname only (no query), e.g. /api/connect/evidence
// TIMESTAMP = unix milliseconds as sent in X-Timestamp; BODY_SHA256_HEX =
// lowercase hex SHA-256 of the exact raw request body bytes (empty body =
// hash of ""). Signature = ECDSA P-256 over SHA-256 of the canonical string,
// DER-encoded (Android SHA256withECDSA default), base64 or base64url.
// Raw r||s (64-byte JOSE form) is also accepted.
export function canonicalString(method:string,path:string,deviceId:string,
  timestamp:string,nonce:string,rawBody:Buffer|string):string{
  const bodyHash=sha256Hex(typeof rawBody==='string'?Buffer.from(rawBody):rawBody);
  return [String(method).toUpperCase(),path,deviceId,timestamp,nonce,bodyHash].join('\n');
}
// DER ECDSA signature -> raw r||s (64 bytes, JOSE/WebCrypto form).
export function derToRawSignature(sig:Buffer):Buffer|null{
  if(sig.length===64) return sig;
  try{
    let i=0;
    if(sig[i++]!==0x30) return null;
    let len=sig[i++];
    if(len&0x80){ const n=len&0x7f; len=0; for(let k=0;k<n;k++) len=(len<<8)|sig[i++]; }
    const readInt=():Buffer|null=>{
      if(sig[i++]!==0x02) return null;
      const l=sig[i++]; let v=sig.subarray(i,i+l); i+=l;
      while(v.length>32&&v[0]===0) v=v.subarray(1);
      if(v.length>32) return null;
      return Buffer.concat([Buffer.alloc(32-v.length),v]);
    };
    const r=readInt(), s=readInt();
    if(!r||!s) return null;
    return Buffer.concat([r,s]);
  }catch{ return null; }
}
const decodeSig=(b64:string):Buffer=>
  Buffer.from(String(b64||'').trim().replace(/-/g,'+').replace(/_/g,'/'),'base64');
export function verifyDeviceSignature(publicKeyPem:string,canonical:string,signatureB64:string):boolean{
  const sig=decodeSig(signatureB64);
  if(!sig.length) return false;
  const data=Buffer.from(canonical,'utf8');
  let key:crypto.KeyObject;
  try{ key=crypto.createPublicKey(publicKeyPem); }catch{ return false; }
  try{ if(crypto.verify('sha256',data,{key,dsaEncoding:'der'},sig)) return true; }catch{/* workerd: try raw */}
  const raw=derToRawSignature(sig);
  if(raw){
    try{ return crypto.verify('sha256',data,{key,dsaEncoding:'ieee-p1363'},raw); }catch{ return false; }
  }
  return false;
}
// Cloudflare workerd's node:crypto verify rejected Android DER signatures
// live (SIGNATURE_INVALID on a real Samsung, while Node verified the same
// bytes) — WebCrypto subtle.verify is native to workerd, so it is the
// authoritative path in authenticateDevice; node:crypto stays as fallback.
export async function verifyDeviceSignatureAsync(device:any,canonical:string,signatureB64:string):Promise<boolean>{
  const sig=decodeSig(signatureB64);
  const raw=derToRawSignature(sig);
  const subtle=(globalThis as any).crypto?.subtle;
  if(raw&&subtle&&device?.publicKeyJwk?.x&&device?.publicKeyJwk?.y){
    try{
      const key=await subtle.importKey('jwk',
        {kty:'EC',crv:'P-256',x:device.publicKeyJwk.x,y:device.publicKeyJwk.y},
        {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
      if(await subtle.verify({name:'ECDSA',hash:'SHA-256'},key,raw,
        Buffer.from(canonical,'utf8'))) return true;
    }catch{/* fall through to node:crypto */}
  }
  return verifyDeviceSignature(device.publicKeyPem,canonical,signatureB64);
}
export async function authenticateDevice(req:any):Promise<any>{
  const deviceId=String(req.headers['x-device-id']||'');
  const timestamp=String(req.headers['x-timestamp']||'');
  const nonce=String(req.headers['x-nonce']||'');
  const signature=String(req.headers['x-signature']||'');
  if(!deviceId||!timestamp||!nonce||!signature)
    throw connectErr(401,'DEVICE_AUTH_REQUIRED','X-Device-Id, X-Timestamp, X-Nonce and X-Signature headers are required');
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(nonce))
    throw connectErr(400,'INVALID_NONCE','X-Nonce must be 16-128 chars of [A-Za-z0-9_-]');
  let tsMs=Number(timestamp);
  if(!Number.isFinite(tsMs)) throw connectErr(400,'INVALID_TIMESTAMP','X-Timestamp must be unix milliseconds');
  if(tsMs<1e12) tsMs*=1000; // tolerate unix seconds
  if(Math.abs(Date.now()-tsMs)>SIGNATURE_WINDOW_MS)
    throw connectErr(401,'TIMESTAMP_OUT_OF_WINDOW','X-Timestamp is outside the ±5 minute window; sync device clock');
  const device:any=await ObserverDevice.findOne({deviceId});
  if(!device) throw connectErr(401,'DEVICE_UNKNOWN','Unknown deviceId; pair the device again');
  if(device.status==='revoked')
    throw connectErr(403,'DEVICE_REVOKED','This observer device has been revoked by admin');
  const path=String(req.originalUrl||req.url||'').split('?')[0];
  const canonical=canonicalString(req.method,path,deviceId,timestamp,nonce,req.rawBody??Buffer.alloc(0));
  if(!await verifyDeviceSignatureAsync(device,canonical,signature))
    throw connectErr(401,'SIGNATURE_INVALID','Signature verification failed');
  // Replay store: insert wins, duplicate (deviceId,nonce) is a replay. Done
  // AFTER signature verification so attackers cannot burn a device's nonces.
  try{
    await DeviceNonce.create({deviceId,nonce,
      expiresAt:new Date(Date.now()+SIGNATURE_WINDOW_MS*2)});
  }catch(e:any){
    if(e?.code===11000) throw connectErr(409,'NONCE_REPLAY','This nonce was already used; generate a fresh nonce per request');
    throw e;
  }
  device.lastSeenAt=new Date();
  await device.save().catch(()=>{});
  return device;
}

// ── challenge / heartbeat ───────────────────────────────────────────────────
export async function issueChallenge(device:any){
  const challenge=crypto.randomBytes(32).toString('base64url');
  const expiresAt=new Date(Date.now()+PAIRING_TTL_MS);
  await ConnectChallenge.create({deviceId:device.deviceId,
    challengeHash:sha256Hex(challenge),expiresAt});
  return{challenge,expiresAt,serverTime:new Date().toISOString()};
}
// Consume a challenge previously issued at register / POST /challenge.
// Single-use; the signed request carrying it proves private-key possession.
export async function consumeChallenge(device:any,challenge:any){
  const ok:any=await ConnectChallenge.findOneAndUpdate(
    {deviceId:device.deviceId,challengeHash:sha256Hex(String(challenge||'')),
     usedAt:null,expiresAt:{$gt:new Date()}},{$set:{usedAt:new Date()}},{returnDocument:'after'});
  if(!ok) throw connectErr(401,'CHALLENGE_INVALID','Challenge is wrong, expired or already used');
  return{ok:true,deviceId:device.deviceId,challengeVerified:true,
    serverTime:new Date().toISOString()};
}
export async function recordHeartbeat(device:any,body:any){
  if(body?.challenge) await consumeChallenge(device,body.challenge);
  const health:any={};
  for(const k of ['batteryPercent','notificationAccessEnabled','pendingEvidenceCount','networkType','osVersion'])
    if(body?.[k]!==undefined) health[k]=body[k];
  // Android heartbeat aliases: {pendingCount,paused,listenerConnected}.
  if(health.pendingEvidenceCount===undefined&&body?.pendingCount!==undefined)
    health.pendingEvidenceCount=body.pendingCount;
  if(health.notificationAccessEnabled===undefined&&body?.listenerConnected!==undefined)
    health.notificationAccessEnabled=body.listenerConnected;
  if(body?.paused!==undefined) health.paused=body.paused;
  device.health={...(device.health||{}),...health,reportedAt:new Date()};
  if(body?.appVersion) device.appVersion=String(body.appVersion).slice(0,40);
  device.lastHeartbeatAt=new Date();device.lastSeenAt=new Date();
  await device.save();
  return device;
}

// ── evidence ingest + matching ──────────────────────────────────────────────
export interface EvidenceInput{
  eventId:string;amountPaise?:number;receivingAccountId?:string;receivingAccount?:string;
  reference?:string;payerName?:string;payerVpa?:string;observedAt?:string|number;
  source?:string;appPackage?:string;rawText?:string;
  // Android Navi Connect aliases (accepted interchangeably):
  id?:string;sourceApp?:string;classification?:string;senderName?:string;
  accountLast4?:string;title?:string;body?:string;
  postedAt?:string|number;capturedAt?:string|number;
}
const normRef=(v:any)=>String(v||'').trim().toUpperCase().replace(/[\s-]/g,'')||undefined;

// Exact receiving-account aliases for a candidate attempt: its snapshotted
// VPA, its logical account id, and — for the default 'navi' account — the
// parlor's currently configured recipient VPA (attempts created before
// receivingAccountId existed carry no label).
async function accountAliasesFor(attempt:any,parlorCfg:any):Promise<string[]>{
  const aliases=[attempt?.recipientVpaSnapshot,attempt?.receivingAccountId].filter(Boolean);
  if(!attempt?.receivingAccountId||attempt.receivingAccountId===DEFAULT_RECEIVING_ACCOUNT_ID){
    if(parlorCfg?.recipientVpa) aliases.push(parlorCfg.recipientVpa);
    aliases.push(DEFAULT_RECEIVING_ACCOUNT_ID);
  }
  return aliases;
}

async function buildCandidates(ev:{amountPaise:number;observedAt:Date}){
  const from=new Date(ev.observedAt.getTime()-70*60000);
  const to=new Date(ev.observedAt.getTime()+5*60000);
  const parlor:any=await Parlor.findOne();
  const cfg=parlor?resolvePaymentConfig(parlor):null;
  const attempts:any[]=await PaymentAttempt.find({
    amountPaise:ev.amountPaise,createdAt:{$gte:from,$lte:to},
    status:{$in:['awaiting_payment','verification_pending','reconciliation_required','expired']},
  }).sort({createdAt:1}).limit(50);
  const bookingIds=[...new Set(attempts.map(a=>String(a.bookingId)))];
  const bookings:any[]=bookingIds.length
    ?await Booking.find({_id:{$in:bookingIds}}):[];
  const bookingById=new Map(bookings.map(b=>[String(b._id),b]));
  const candidates:any[]=[];
  for(const a of attempts){
    const b=bookingById.get(String(a.bookingId));
    candidates.push({
      id:String(a._id),attempt:a,booking:b||null,
      amountPaise:a.amountPaise,recipientVpaSnapshot:a.recipientVpaSnapshot,
      receivingAccountId:a.receivingAccountId,
      accountAliases:await accountAliasesFor(a,cfg),
      status:a.status,createdAt:a.createdAt,expiresAt:a.expiresAt,
      transactionReference:a.transactionReference,
      references:[b?.code,b?.paymentReference].filter(Boolean),
    });
  }
  // Pending bookings with no attempt yet (customer has not opened the pay
  // screen / attempt expired and was cleaned): still candidates, matched by
  // booking total + parlor receiving account + creation window.
  const pendingBookings:any[]=await Booking.find({
    paymentStatus:{$in:['pending','upi_pending']},
    status:{$in:['pending','confirmed']},
    createdAt:{$gte:from,$lte:to},
  }).sort({createdAt:1}).limit(50);
  for(const b of pendingBookings){
    if(bookingIds.includes(String(b._id))) continue;
    if(amountPaiseOf(b)!==ev.amountPaise) continue;
    candidates.push({
      id:`booking:${b._id}`,attempt:null,booking:b,
      amountPaise:ev.amountPaise,
      recipientVpaSnapshot:cfg?.recipientVpa||undefined,
      receivingAccountId:DEFAULT_RECEIVING_ACCOUNT_ID,
      accountAliases:[cfg?.recipientVpa,DEFAULT_RECEIVING_ACCOUNT_ID].filter(Boolean),
      status:'awaiting_payment',createdAt:b.createdAt,
      expiresAt:new Date(new Date(b.createdAt).getTime()+30*60000),
      transactionReference:b.paymentReference,
      references:[b.code].filter(Boolean),
    });
  }
  return candidates;
}

async function raiseAdminAlert(obs:any,caseDoc:any){
  const rupees=(obs.amountPaise/100).toFixed(2);
  const title=obs.matchStatus==='EVIDENCE_MATCHED'||obs.matchStatus==='POSSIBLE_MATCH'
    ?`Payment evidence detected ₹${rupees}`
    :obs.matchStatus==='AMBIGUOUS'?`Ambiguous payment evidence ₹${rupees}`
    :`Payment evidence needs review ₹${rupees}`;
  try{
    await AdminAlert.create({
      type:'connect_evidence',title,
      body:`${obs.matchStatus} · ${obs.sourceApp||obs.source||'observer'} · ${obs.receivingAccountId} · ${obs.reference||'no reference'} — admin verification required, booking NOT auto-paid`,
      severity:obs.matchStatus==='AMBIGUOUS'?'warning':'info',
      dedupeKey:`connect-evidence-${obs._id}`,
      observationId:obs._id,caseId:caseDoc?._id,
      bookingId:obs.matchedBookingId,attemptId:obs.matchedAttemptId,
      deviceId:obs.deviceId});
  }catch(e:any){ if(e?.code!==11000) console.error('AdminAlert create failed',e); }
  notifyAdminPush({title,body:`₹${rupees} · ${obs.matchStatus} · verify in admin`,url:'/admin/',tag:`connect-${obs._id}`});
}

// Ingest one evidence event. Idempotent on eventId; a second event carrying
// the same reference+amount+account (notification + SMS of one credit) is
// recorded as DUPLICATE_EVIDENCE and never double-matches. NEVER marks paid:
// any markPaid/paymentStatus fields in the payload are ignored by design.
export async function ingestEvidence(input:EvidenceInput,device:any|null,
  opts:{statementRecordId?:any}={}):Promise<{observation:any;duplicate:boolean}>{
  const eventId=String(input?.eventId||input?.id||'').trim();
  if(!eventId||eventId.length>200)
    throw connectErr(400,'EVENT_ID_REQUIRED','eventId (Android: id; stable per credit alert, ≤200 chars) is required');
  // Android sends notification {title,body} instead of rawText.
  const rawText=input?.rawText?String(input.rawText)
    :[input?.title,input?.body].filter(Boolean).join('\n')||undefined;
  const parsed=rawText?parseEvidenceText(rawText):{};
  const amountPaise=input?.amountPaise!=null?Number(input.amountPaise):parsed.amountPaise;
  if(!Number.isInteger(amountPaise)||(amountPaise as number)<=0)
    throw connectErr(400,'AMOUNT_REQUIRED','amountPaise must be a positive integer (or rawText/title+body must carry the amount)');
  const observedRaw=input?.observedAt??input?.postedAt??input?.capturedAt;
  const observedAt=observedRaw?new Date(observedRaw):new Date();
  if(isNaN(observedAt.getTime()))
    throw connectErr(400,'INVALID_OBSERVED_AT','observedAt must be an ISO date or epoch ms');
  const receivingAccountId=String(
    input?.receivingAccountId||device?.receivingAccountId||DEFAULT_RECEIVING_ACCOUNT_ID)
    .trim().toLowerCase();
  if(device&&receivingAccountId!==device.receivingAccountId)
    throw connectErr(403,'ACCOUNT_SCOPE','Device may only submit evidence for its paired receivingAccountId');
  const reference=normRef(input?.reference||parsed.reference);
  const receivingAccount=input?.receivingAccount
    ?String(input.receivingAccount).trim().toLowerCase():undefined;
  const sourceApp=(input?.sourceApp||input?.source||undefined)?.toString().trim().toLowerCase().slice(0,40)||undefined;
  const source=sourceApp;
  const classification=input?.classification
    ?String(input.classification).trim().toUpperCase():undefined;
  const payloadHash=sha256Hex(JSON.stringify({
    eventId,amountPaise,receivingAccountId,receivingAccount,reference,
    observedAt:observedAt.toISOString(),deviceId:device?.deviceId||null}));

  const existing:any=await PaymentObservation.findOne({eventId});
  if(existing){
    if(existing.payloadHash&&existing.payloadHash!==payloadHash)
      throw connectErr(409,'EVENT_ID_CONFLICT','eventId already exists with a different payload');
    return{observation:existing,duplicate:true};
  }

  // Same credit seen twice through different channels/eventIds.
  let duplicateOf:any=null;
  if(reference){
    duplicateOf=await PaymentObservation.findOne({
      reference,amountPaise,receivingAccountId,
      matchStatus:{$ne:'DUPLICATE_EVIDENCE'},eventId:{$ne:eventId},
    }).sort({createdAt:1});
  }

  let matchStatus:ConnectMatchStatus='UNMATCHED';
  let matchedAttemptId:any,matchedBookingId:any;
  let candidateAttemptIds:any[]=[],candidateBookingIds:any[]=[],reasons:string[]=[];
  if(duplicateOf){
    matchStatus='DUPLICATE_EVIDENCE';
    reasons=[`same reference+amount+account as event ${duplicateOf.eventId}`];
    matchedAttemptId=duplicateOf.matchedAttemptId;
    matchedBookingId=duplicateOf.matchedBookingId;
  }else if(classification&&classification!=='INCOMING'){
    // Android also enqueues REVERSAL alerts. Record for admin review, but a
    // reversal/outgoing alert must never match a booking as a credit.
    matchStatus='REVIEW_REQUIRED';
    reasons=[`classification ${classification} is not an incoming credit; not matched`];
  }else{
    const candidates=await buildCandidates({amountPaise:amountPaise as number,observedAt});
    const accountForMatch=receivingAccount||receivingAccountId;
    const result=matchObserverEvidence(
      {amountPaise:amountPaise as number,receivingAccount:accountForMatch,
       utr:reference,observedAt,source},
      candidates);
    matchStatus=result.matchStatus;reasons=result.reasons;
    const byId=new Map(candidates.map(c=>[c.id,c]));
    const candDocs=result.candidateIds.map(id=>byId.get(id)).filter(Boolean);
    candidateAttemptIds=candDocs.filter(c=>c.attempt).map(c=>c.attempt._id);
    candidateBookingIds=[...new Set(candDocs.filter(c=>c.booking).map(c=>String(c.booking._id)))]
      .map(id=>new Types.ObjectId(id));
    if(result.candidateId){
      const hit=byId.get(result.candidateId);
      if(hit?.attempt) matchedAttemptId=hit.attempt._id;
      if(hit?.booking) matchedBookingId=hit.booking._id;
    }
    // Attach evidence to the single matched attempt/booking. This sets the
    // "detected" flags only — paymentStatus/status are untouched.
    if(matchedAttemptId){
      await PaymentAttempt.updateOne({_id:matchedAttemptId},{$set:{
        verificationStatus:'evidence_observed',
        evidenceDetectedAt:new Date(),
        gatewayEvidence:{event:'navi_connect_evidence',utr:reference,observedAt},
      }});
    }
    if(matchedBookingId){
      await Booking.updateOne({_id:matchedBookingId},{$set:{
        paymentEvidenceDetectedAt:new Date(),paymentEvidenceStatus:matchStatus}});
    }
  }

  let obs:any;
  try{
    obs=await PaymentObservation.create({
      eventId,deviceId:device?.deviceId,source:source||(device?'notification':'statement'),sourceApp,
      receivingAccountId,receivingAccount,amountPaise,currency:'INR',reference,
      payerName:input?.payerName||input?.senderName||parsed.payerName,
      payerVpa:input?.payerVpa||parsed.payerVpa,
      observedAt,receivedAt:new Date(),
      appPackage:input?.appPackage?String(input.appPackage).slice(0,120):undefined,
      rawText:rawText?rawText.slice(0,1000):undefined,
      rawTextHash:rawText?sha256Hex(rawText):undefined,
      payloadHash,matchStatus,matchedAttemptId,matchedBookingId,
      candidateAttemptIds,candidateBookingIds,reasons,
      duplicateOf:duplicateOf?._id,statementRecordId:opts.statementRecordId});
  }catch(e:any){
    if(e?.code===11000){ // lost an eventId race — idempotent return
      const winner:any=await PaymentObservation.findOne({eventId});
      if(winner) return{observation:winner,duplicate:true};
    }
    throw e;
  }
  if(matchedAttemptId)
    await PaymentAttempt.updateOne({_id:matchedAttemptId},
      {$set:{evidenceObservationId:obs._id}}).catch(()=>{});
  if(matchedBookingId)
    await Booking.updateOne({_id:matchedBookingId},
      {$set:{paymentEvidenceObservationId:obs._id}}).catch(()=>{});
  if(device){
    device.lastEvidenceAt=new Date();device.lastSeenAt=new Date();
    await device.save().catch(()=>{});
  }
  // Two-sided unique-paise auto-confirm try (exact payable + claim + signed
  // credit). Duplicate/reversal kabhi auto-confirm nahi karte.
  if(matchStatus!=='DUPLICATE_EVIDENCE'&&!(classification&&classification!=='INCOMING')){
    const auto:any=await tryTwoSidedAutoConfirm({observationId:obs._id}).catch((e:any)=>{console.error('two-sided auto-confirm failed',e);return null;});
    if(auto?.confirmed){ obs=await PaymentObservation.findById(obs._id); return{observation:obs,duplicate:false}; }
    if(auto?.needsReview){ obs=await PaymentObservation.findById(obs._id); matchStatus=obs.matchStatus; }
  }
  // Every non-duplicate observation gets a reconciliation case + durable
  // admin alert (matched ones await admin verification; unmatched/ambiguous
  // await a human decision). Duplicates are recorded silently.
  if(matchStatus!=='DUPLICATE_EVIDENCE'){
    const caseDoc:any=await PaymentReconciliationCase.create({
      observationId:obs._id,matchStatus,status:'OPEN',receivingAccountId,
      amountPaise,reference,candidateAttemptIds,candidateBookingIds,
      selectedAttemptId:matchedAttemptId,selectedBookingId:matchedBookingId,
      alertedAt:new Date()}).catch((e:any)=>{
        if(e?.code===11000) return PaymentReconciliationCase.findOne({observationId:obs._id});
        throw e;});
    await raiseAdminAlert(obs,caseDoc);
  }
  return{observation:obs,duplicate:false};
}
export const publicObservation=(o:any)=>({
  id:String(o._id),eventId:o.eventId,deviceId:o.deviceId||null,source:o.source,
  sourceApp:o.sourceApp||o.source||null,appPackage:o.appPackage||null,
  receivingAccountId:o.receivingAccountId,receivingAccount:o.receivingAccount||null,
  amountPaise:o.amountPaise,currency:o.currency,reference:o.reference||null,
  payerName:o.payerName||null,payerVpa:o.payerVpa||null,
  observedAt:o.observedAt,receivedAt:o.receivedAt,matchStatus:o.matchStatus,
  matchedAttemptId:o.matchedAttemptId?String(o.matchedAttemptId):null,
  matchedBookingId:o.matchedBookingId?String(o.matchedBookingId):null,
  candidateAttemptIds:(o.candidateAttemptIds||[]).map(String),
  candidateBookingIds:(o.candidateBookingIds||[]).map(String),
  reasons:o.reasons||[],duplicateOf:o.duplicateOf?String(o.duplicateOf):null,
  markBookingPaid:false,
});

// Customer-facing detected flag for GET /bookings/:id/payment-status.
export async function paymentDetectedFor(booking:any){
  const obs:any=await PaymentObservation.findOne({
    $or:[{matchedBookingId:booking._id},{candidateBookingIds:booking._id}],
    matchStatus:{$in:['POSSIBLE_MATCH','EVIDENCE_MATCHED','AMBIGUOUS','REVIEW_REQUIRED']},
  }).sort({createdAt:-1});
  if(!obs&&!booking.paymentEvidenceDetectedAt)
    return{paymentDetected:false,detectedAt:null,detectionStatus:null};
  return{
    paymentDetected:true,
    detectedAt:obs?.receivedAt||booking.paymentEvidenceDetectedAt||null,
    detectionStatus:obs?.matchStatus||booking.paymentEvidenceStatus||null,
  };
}


// ── two-sided unique-paise auto-confirm ─────────────────────────────────────
// Auto-confirm ONLY when: exact payable paise (base+unique offset) credit
// from signed observer + (BOTH_SIDES: customer claim bhi) + time window +
// UTR last4 match (dono ho to) + exactly one candidate. Warna NEEDS_REVIEW
// (REVIEW_REQUIRED) admin popup. MANUAL_ONLY me kabhi auto nahi.
export async function tryTwoSidedAutoConfirm(opts:{bookingId?:any;observationId?:any}={}){
  const parlor:any=await Parlor.findOne();
  const mode=parlor?resolvePaymentConfig(parlor).autoConfirmMode:'BOTH_SIDES';
  if(mode==='MANUAL_ONLY') return{confirmed:false,reason:'manual_only',mode};
  const attemptQuery:any={status:{$in:['awaiting_payment','verification_pending']},
    uniqueOffsetPaise:{$gte:1,$lte:99}};
  if(opts.bookingId) attemptQuery.bookingId=opts.bookingId;
  const attempts:any[]=await PaymentAttempt.find(attemptQuery).sort({createdAt:1}).limit(50);
  for(const attempt of attempts){
    const booking:any=await Booking.findById(attempt.bookingId);
    if(!booking||booking.paymentStatus==='paid') continue;
    if(!['pending','confirmed'].includes(booking.status)) continue;
    const claimed=!!(attempt.claimedAt||booking.paymentClaimedAt);
    if(mode==='BOTH_SIDES'&&!claimed) continue;
    // exactly one active attempt with this payable amount
    const samePayable=await PaymentAttempt.countDocuments({
      amountPaise:attempt.amountPaise,status:{$in:['awaiting_payment','verification_pending']},
      _id:{$ne:attempt._id}});
    const obsQuery:any={amountPaise:attempt.amountPaise,
      matchStatus:{$in:['POSSIBLE_MATCH','EVIDENCE_MATCHED','UNMATCHED','REVIEW_REQUIRED']},
      consumedAt:null};
    if(opts.observationId) obsQuery._id=opts.observationId;
    const observations:any[]=await PaymentObservation.find(obsQuery).sort({observedAt:1}).limit(10);
    for(const obs of observations){
      const observedMs=new Date(obs.observedAt).getTime();
      const startMs=new Date(attempt.createdAt).getTime()-30000;
      const endMs=(attempt.expiresAt?new Date(attempt.expiresAt).getTime():startMs)+120000;
      if(observedMs<startMs||observedMs>endMs) continue;
      // receiving account must agree when observation carries exact VPA
      if(obs.receivingAccount&&attempt.recipientVpaSnapshot&&
         obs.receivingAccount.toLowerCase()!==String(attempt.recipientVpaSnapshot).toLowerCase()) continue;
      const last4=attempt.userUtrLast4||booking.userUtrLast4;
      const utrMismatch=!!(last4&&obs.reference&&String(obs.reference).slice(-4)!==String(last4));
      if(samePayable>0||utrMismatch){
        obs.matchStatus='REVIEW_REQUIRED';
        obs.reasons=[...(obs.reasons||[]),samePayable>0
          ?'NEEDS_REVIEW: multiple active bookings same payable amount'
          :'NEEDS_REVIEW: UTR last4 mismatch'];
        obs.candidateAttemptIds=[attempt._id];obs.candidateBookingIds=[booking._id];
        await obs.save();
        await PaymentReconciliationCase.findOneAndUpdate({observationId:obs._id},
          {$set:{matchStatus:'REVIEW_REQUIRED',status:'OPEN',amountPaise:obs.amountPaise,
            reference:obs.reference,candidateAttemptIds:[attempt._id],
            candidateBookingIds:[booking._id],selectedAttemptId:attempt._id,
            selectedBookingId:booking._id,alertedAt:new Date()}},
          {upsert:true}).catch(()=>{});
        try{await AdminAlert.create({type:'connect_evidence',
          title:`Payment NEEDS REVIEW ₹${(obs.amountPaise/100).toFixed(2)}`,
          body:`${booking.code} · ${utrMismatch?'UTR last4 mismatch':'multiple match'} — admin check karo`,
          severity:'warning',dedupeKey:`needs-review-${obs._id}-${booking._id}`,
          observationId:obs._id,bookingId:booking._id,attemptId:attempt._id});}catch(e:any){if(e?.code!==11000)console.error(e);}
        notifyAdminPush({title:'Payment needs review',body:`${booking.code} · ₹${(obs.amountPaise/100).toFixed(2)}`,url:'/admin/',tag:`review-${obs._id}`});
        return{confirmed:false,reason:utrMismatch?'utr_last4_mismatch':'ambiguous',mode,needsReview:true};
      }
      const by=mode==='BOTH_SIDES'?'AUTO_BOTH_SIDES':'AUTO_OBSERVER_ONLY';
      attempt.autoConfirmedBy=by;booking.autoConfirmedBy=by;
      if(obs.reference&&!attempt.transactionReference) attempt.transactionReference=obs.reference;
      await verifyPayment(booking,attempt,{verifiedBy:by});
      obs.matchStatus='EVIDENCE_MATCHED';obs.matchedAttemptId=attempt._id;
      obs.matchedBookingId=booking._id;obs.consumedAt=new Date();
      obs.autoConfirmedBookingCode=booking.code;
      obs.reasons=[...(obs.reasons||[]),`auto-confirmed ${by}: exact unique paise + ${claimed?'customer claim + ':''}signed observer credit`];
      await obs.save();
      await PaymentReconciliationCase.findOneAndUpdate({observationId:obs._id},
        {$set:{matchStatus:'EVIDENCE_MATCHED',status:'RESOLVED',resolution:by,
          selectedAttemptId:attempt._id,selectedBookingId:booking._id,
          resolvedBy:by,resolvedAt:new Date()}},{upsert:true}).catch(()=>{});
      await Booking.updateOne({_id:booking._id},{$set:{autoConfirmedBy:by,
        paymentEvidenceDetectedAt:new Date(),paymentEvidenceStatus:'EVIDENCE_MATCHED',
        paymentEvidenceObservationId:obs._id}});
      notifyAdminPush({title:'Payment auto-confirm ho gaya',body:`${booking.code} · ₹${(obs.amountPaise/100).toFixed(2)} · ${by}`,url:'/admin/',tag:`auto-${booking._id}`});
      return{confirmed:true,mode,by,bookingId:String(booking._id),code:booking.code,observationId:String(obs._id)};
    }
  }
  return{confirmed:false,reason:'no_match',mode};
}

// ── admin reconcile ─────────────────────────────────────────────────────────
// action confirm_match: attach observation to the chosen attempt/booking
// (exact amount required). markPaid:true additionally runs the EXISTING
// admin verifyPayment — the only path that marks a booking paid, and it is
// admin-session + CSRF gated at the route. dismiss: close without matching.
export async function reconcileCase(body:any,adminId='admin'){
  const caseId=body?.caseId,observationId=body?.observationId;
  let caseDoc:any=null;
  if(caseId&&Types.ObjectId.isValid(caseId)) caseDoc=await PaymentReconciliationCase.findById(caseId);
  if(!caseDoc&&observationId&&Types.ObjectId.isValid(observationId))
    caseDoc=await PaymentReconciliationCase.findOne({observationId});
  if(!caseDoc) throw connectErr(404,'CASE_NOT_FOUND','Reconciliation case not found');
  const obs:any=await PaymentObservation.findById(caseDoc.observationId);
  if(!obs) throw connectErr(404,'OBSERVATION_NOT_FOUND','Observation not found');
  const action=String(body?.action||'confirm_match');
  if(action==='dismiss'){
    caseDoc.status='DISMISSED';caseDoc.resolution='dismissed';
    caseDoc.note=body?.note?String(body.note).slice(0,500):undefined;
    caseDoc.resolvedBy=adminId;caseDoc.resolvedAt=new Date();await caseDoc.save();
    return{case:caseDoc,observation:obs,markedPaid:false};
  }
  if(action!=='confirm_match')
    throw connectErr(400,'INVALID_ACTION',"action must be 'confirm_match' or 'dismiss'");
  let attempt:any=null,booking:any=null;
  const attemptId=body?.attemptId||caseDoc.selectedAttemptId;
  const bookingId=body?.bookingId||caseDoc.selectedBookingId;
  if(attemptId&&Types.ObjectId.isValid(String(attemptId)))
    attempt=await PaymentAttempt.findById(attemptId);
  if(attempt) booking=await Booking.findById(attempt.bookingId);
  if(!booking&&bookingId&&Types.ObjectId.isValid(String(bookingId)))
    booking=await Booking.findById(bookingId);
  if(!attempt&&!booking)
    throw connectErr(400,'TARGET_REQUIRED','attemptId or bookingId is required to confirm a match');
  const targetAmount=attempt?attempt.amountPaise:amountPaiseOf(booking);
  if(targetAmount!==obs.amountPaise)
    throw connectErr(422,'AMOUNT_MISMATCH',
      `Evidence amount ${obs.amountPaise} paise != target amount ${targetAmount} paise; exact amount is required`);
  obs.matchStatus='EVIDENCE_MATCHED';
  obs.matchedAttemptId=attempt?._id;obs.matchedBookingId=booking?._id;
  obs.reasons=[...(obs.reasons||[]),`admin confirmed match (${adminId})`];
  await obs.save();
  if(attempt) await PaymentAttempt.updateOne({_id:attempt._id},{$set:{
    verificationStatus:'evidence_observed',evidenceDetectedAt:new Date(),
    evidenceObservationId:obs._id}});
  if(booking) await Booking.updateOne({_id:booking._id},{$set:{
    paymentEvidenceDetectedAt:new Date(),paymentEvidenceStatus:'EVIDENCE_MATCHED',
    paymentEvidenceObservationId:obs._id}});
  caseDoc.matchStatus='EVIDENCE_MATCHED';caseDoc.status='RESOLVED';
  caseDoc.selectedAttemptId=attempt?._id;caseDoc.selectedBookingId=booking?._id;
  caseDoc.resolution=body?.markPaid?'confirmed_and_marked_paid':'confirmed_match';
  caseDoc.note=body?.note?String(body.note).slice(0,500):undefined;
  caseDoc.resolvedBy=adminId;caseDoc.resolvedAt=new Date();await caseDoc.save();
  let markedPaid=false;
  if(body?.markPaid){
    if(!booking) throw connectErr(400,'TARGET_REQUIRED','markPaid requires a booking');
    await verifyPayment(booking,attempt);
    markedPaid=true;
  }
  return{case:caseDoc,observation:obs,markedPaid,
    bookingId:booking?String(booking._id):null,
    attemptId:attempt?String(attempt._id):null};
}

// ── statement import ────────────────────────────────────────────────────────
export async function importStatement(csv:string,receivingAccountIdRaw?:string){
  const receivingAccountId=String(receivingAccountIdRaw||DEFAULT_RECEIVING_ACCOUNT_ID)
    .trim().toLowerCase()||DEFAULT_RECEIVING_ACCOUNT_ID;
  const {rows,errors}=parseStatementCsv(csv);
  const importBatchId=crypto.randomUUID();
  const out={importBatchId,receivingAccountId,totalRows:rows.length,
    imported:0,duplicates:0,creditsMatched:0,errors:[...errors],results:[] as any[]};
  for(const row of rows){
    const rowHash=sha256Hex(JSON.stringify({receivingAccountId,
      at:row.observedAt.toISOString(),amountPaise:row.amountPaise,
      reference:row.reference||'',description:row.description||'',
      balancePaise:row.balancePaise??''}));
    let record:any;
    try{
      record=await BankStatementRecord.create({importBatchId,receivingAccountId,rowHash,
        observedAt:row.observedAt,amountPaise:row.amountPaise,direction:row.direction,
        reference:row.reference,description:row.description,
        balancePaise:row.balancePaise,raw:row.raw});
    }catch(e:any){
      if(e?.code===11000){out.duplicates++;continue;}
      throw e;
    }
    out.imported++;
    if(row.direction==='credit'){
      const {observation,duplicate}=await ingestEvidence({
        eventId:`stmt:${rowHash}`,amountPaise:row.amountPaise,receivingAccountId,
        reference:row.reference,observedAt:row.observedAt.toISOString(),
        source:'statement',rawText:row.description},null,
        {statementRecordId:record._id});
      record.matchStatus=observation.matchStatus;
      record.observationId=observation._id;await record.save();
      if(!duplicate&&observation.matchStatus!=='UNMATCHED') out.creditsMatched++;
      out.results.push({recordId:String(record._id),eventId:observation.eventId,
        amountPaise:row.amountPaise,reference:row.reference||null,
        matchStatus:observation.matchStatus,duplicate});
    }
  }
  return out;
}

// ── health ──────────────────────────────────────────────────────────────────
export async function connectHealth(){
  const dayAgo=new Date(Date.now()-24*3600000);
  const [devices,openCases,byStatus,lastObs]=await Promise.all([
    ObserverDevice.find({}).sort({createdAt:1}),
    PaymentReconciliationCase.countDocuments({status:'OPEN'}),
    PaymentObservation.aggregate([
      {$match:{createdAt:{$gte:dayAgo}}},
      {$group:{_id:'$matchStatus',count:{$sum:1}}}]),
    PaymentObservation.findOne({}).sort({createdAt:-1}),
  ]);
  const active=devices.filter((d:any)=>d.status==='active');
  return{
    serverTime:new Date().toISOString(),
    pairingGated:true, // no device registers without an admin pairing code
    autoConfirmMode:(await Parlor.findOne().then((p:any)=>p?resolvePaymentConfig(p).autoConfirmMode:'BOTH_SIDES').catch(()=>'BOTH_SIDES')),
    observerOnline:(await ObserverDevice.find({status:'active'}).then((ds:any[])=>ds.some((d:any)=>d.lastHeartbeatAt&&Date.now()-new Date(d.lastHeartbeatAt).getTime()<90000)).catch(()=>false)),
    devices:{total:devices.length,active:active.length,
      revoked:devices.length-active.length,
      online:active.filter((d:any)=>d.lastSeenAt&&
        Date.now()-new Date(d.lastSeenAt).getTime()<15*60000).length,
      stale:active.filter((d:any)=>!d.lastSeenAt||
        Date.now()-new Date(d.lastSeenAt).getTime()>=15*60000).length},
    openCases,
    observationsLast24h:Object.fromEntries(byStatus.map((r:any)=>[r._id,r.count])),
    lastObservationAt:lastObs?.createdAt||null,
    deviceList:devices.map(publicDevice),
  };
}
