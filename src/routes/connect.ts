// NOVYX Navi Connect routes.
//   Admin  (cookie session + CSRF, existing requireAdmin):
//     POST /api/admin/connect/pairing-code
//     GET  /api/admin/connect/devices
//     POST /api/admin/connect/devices/:id/revoke
//     GET  /api/admin/connect/health
//     GET  /api/admin/connect/evidence
//     POST /api/admin/connect/reconcile
//     POST /api/admin/connect/statement/import
//   Device (ECDSA-signed, evidence scope only — no mark-paid route exists):
//     POST /api/connect/register        (pairing code + public key)
//     POST /api/connect/challenge       (signed)
//     POST /api/connect/heartbeat       (signed)
//     POST /api/connect/evidence        (signed)
//     POST /api/connect/evidence/batch  (signed)
import express,{Router} from 'express';
import {ObserverDevice,PaymentObservation,PaymentReconciliationCase} from '../models';
import {requireAdmin} from '../middleware/adminAuth';
import {
  createPairingCode,registerDevice,publicDevice,authenticateDevice,
  issueChallenge,consumeChallenge,recordHeartbeat,ingestEvidence,publicObservation,
  reconcileCase,importStatement,connectHealth,connectErr,DEVICE_SCOPES,
} from '../services/connect.service';

const ok=(res:any,d:any,status=200)=>res.status(status).json({data:d});
function fail(res:any,e:any){
  if(e?.status&&e?.code) return res.status(e.status).json({error:e.code,message:e.message});
  console.error(e);
  return res.status(500).json({error:'SERVER_ERROR',message:e?.message||'Something went wrong'});
}

// Fixed-window rate limit (per key). In-memory: on multi-instance/serverless
// each instance counts separately — the Mongo nonce store + pairing-code
// single-use remain the hard guarantees; this only sheds abuse bursts.
const buckets=new Map<string,{count:number;resetAt:number}>();
export function rateLimit(key:string,max:number,windowMs=60000){
  const now=Date.now();const b=buckets.get(key);
  if(!b||b.resetAt<=now){buckets.set(key,{count:1,resetAt:now+windowMs});return true;}
  if(b.count>=max) return false;
  b.count++;return true;
}
export const __resetRateLimits=()=>buckets.clear();
const tooMany=(res:any)=>res.status(429).json(
  {error:'RATE_LIMITED',message:'Too many requests; slow down and retry'});

// ── device router ───────────────────────────────────────────────────────────
export const connectDevice=Router();
// Device responses use the standard {data:...} envelope AND mirror the same
// fields at top level: the first Navi Connect APK read deviceId/accepted
// from the top level, so an already-installed copy keeps pairing/syncing
// against this backend without an update. New clients read data.*.
const okDevice=(res:any,d:any,status=200)=>res.status(status).json({data:d,...d});

connectDevice.post('/register',async(req,res)=>{
  try{
    if(!rateLimit(`register:${req.ip}`,10)) return tooMany(res);
    const device=await registerDevice(req.body||{});
    // Android answers this challenge with a signed POST /challenge (or
    // heartbeat) to prove it holds the private key it just registered.
    const {challenge,expiresAt:challengeExpiresAt}=await issueChallenge(device);
    okDevice(res,{
      deviceId:device.deviceId,receivingAccountId:device.receivingAccountId,
      scopes:device.scopes,status:device.status,challenge,challengeExpiresAt,
      serverTime:new Date().toISOString(),
      signing:{
        algorithm:'ECDSA_P256_SHA256',
        headers:['X-Device-Id','X-Timestamp','X-Nonce','X-Signature'],
        canonical:'METHOD\\nPATH\\nDEVICEID\\nTIMESTAMP\\nNONCE\\nBODY_SHA256_HEX',
        timestampUnit:'unix_ms',timestampWindowSeconds:300,
        signatureEncoding:'DER, base64 (raw r||s also accepted)',
      },
    },201);
  }catch(e){fail(res,e);}
});

async function signed(req:any,res:any,scope:string,maxPerMin:number){
  const device=await authenticateDevice(req);
  if(!rateLimit(`device:${device.deviceId}:${scope}`,maxPerMin)){
    tooMany(res);return null;
  }
  if(!(device.scopes||[]).includes(scope))
    throw connectErr(403,'SCOPE_DENIED',`Device scope does not include ${scope}`);
  return device;
}

connectDevice.post('/challenge',async(req,res)=>{
  try{
    const device=await signed(req,res,'heartbeat',30);if(!device) return;
    // {challenge} answers a previously issued challenge (Android pairing);
    // no challenge in body issues a fresh one (then answered via heartbeat).
    if(req.body?.challenge) return okDevice(res,await consumeChallenge(device,req.body.challenge));
    okDevice(res,await issueChallenge(device));
  }catch(e){fail(res,e);}
});
connectDevice.post('/heartbeat',async(req,res)=>{
  try{
    const device=await signed(req,res,'heartbeat',60);if(!device) return;
    await recordHeartbeat(device,req.body||{});
    okDevice(res,{ok:true,deviceId:device.deviceId,status:device.status,
      receivingAccountId:device.receivingAccountId,scopes:device.scopes,
      serverTime:new Date().toISOString()});
  }catch(e){fail(res,e);}
});
connectDevice.post('/evidence',async(req,res)=>{
  try{
    const device=await signed(req,res,'evidence:write',120);if(!device) return;
    const {observation,duplicate}=await ingestEvidence(req.body||{},device);
    okDevice(res,{...publicObservation(observation),duplicate},duplicate?200:201);
  }catch(e){fail(res,e);}
});
connectDevice.post('/evidence/batch',async(req,res)=>{
  try{
    const device=await signed(req,res,'evidence:write',30);if(!device) return;
    const events=req.body?.events;
    if(!Array.isArray(events)||!events.length||events.length>50)
      throw connectErr(400,'INVALID_BATCH','events must be an array of 1-50 evidence events');
    const results:any[]=[];
    for(const ev of events){
      // Android events carry `id`; canonical events carry `eventId`.
      const eventId=ev?.eventId||ev?.id||null;
      try{
        const {observation,duplicate}=await ingestEvidence(ev,device);
        results.push({eventId,id:eventId,ok:true,duplicate,
          matchStatus:observation.matchStatus,
          matchedBookingId:observation.matchedBookingId?String(observation.matchedBookingId):null,
          matchedAttemptId:observation.matchedAttemptId?String(observation.matchedAttemptId):null});
      }catch(e:any){
        results.push({eventId,id:eventId,ok:false,
          error:e?.code||'SERVER_ERROR',message:e?.message});
      }
    }
    // Contract: accepted = ids the device may mark sent (Android reads this
    // list); results keeps per-event detail. acceptedCount for count readers.
    const accepted=results.filter(r=>r.ok&&r.eventId).map(r=>r.eventId);
    const rejected=results.filter(r=>!r.ok&&r.eventId).map(r=>r.eventId);
    okDevice(res,{results,accepted,acceptedIds:accepted,rejected,
      acceptedCount:accepted.length,total:results.length});
  }catch(e){fail(res,e);}
});
// Evidence scope only: anything else under /api/connect (mark-paid, verify,
// bookings, ...) does not exist for a device, signed or not.
connectDevice.use((_req,res)=>res.status(404).json(
  {error:'NOT_FOUND',message:'Observer devices may only register, heartbeat and submit evidence'}));

// ── admin router ────────────────────────────────────────────────────────────
export const connectAdmin=Router();
connectAdmin.use(requireAdmin);

connectAdmin.post('/pairing-code',async(req,res)=>{
  try{
    ok(res,await createPairingCode({
      receivingAccountId:req.body?.receivingAccountId,
      label:req.body?.label,createdBy:'admin'}),201);
  }catch(e){fail(res,e);}
});
connectAdmin.get('/devices',async(_req,res)=>{
  try{
    const devices:any[]=await ObserverDevice.find({}).sort({createdAt:-1});
    ok(res,devices.map(publicDevice));
  }catch(e){fail(res,e);}
});
connectAdmin.post('/devices/:id/revoke',async(req,res)=>{
  try{
    const device:any=await ObserverDevice.findOne({deviceId:req.params.id})
      ||(/^[0-9a-f]{24}$/i.test(req.params.id)
        ?await ObserverDevice.findById(req.params.id):null);
    if(!device) throw connectErr(404,'DEVICE_NOT_FOUND','Device not found');
    if(device.status!=='revoked'){
      device.status='revoked';device.revokedAt=new Date();device.revokedBy='admin';
      await device.save();
    }
    ok(res,publicDevice(device));
  }catch(e){fail(res,e);}
});
connectAdmin.get('/health',async(_req,res)=>{
  try{ ok(res,await connectHealth()); }catch(e){fail(res,e);}
});
connectAdmin.get('/evidence',async(req,res)=>{
  try{
    const q:any={};
    if(req.query.status) q.matchStatus=String(req.query.status);
    if(req.query.receivingAccountId) q.receivingAccountId=String(req.query.receivingAccountId);
    if(req.query.deviceId) q.deviceId=String(req.query.deviceId);
    if(req.query.from||req.query.to){
      q.observedAt={};
      if(req.query.from) q.observedAt.$gte=new Date(String(req.query.from));
      if(req.query.to) q.observedAt.$lte=new Date(String(req.query.to));
    }
    const limit=Math.min(200,Math.max(1,+(req.query.limit||50)));
    const offset=Math.max(0,+(req.query.offset||0));
    const [rows,total]=await Promise.all([
      PaymentObservation.find(q).sort({createdAt:-1}).skip(offset).limit(limit),
      PaymentObservation.countDocuments(q)]);
    const cases:any[]=await PaymentReconciliationCase.find(
      {observationId:{$in:rows.map((r:any)=>r._id)}});
    const caseByObs=new Map(cases.map(c=>[String(c.observationId),c]));
    ok(res,{total,limit,offset,evidence:rows.map((r:any)=>{
      const c=caseByObs.get(String(r._id));
      return{...publicObservation(r),rawText:r.rawText||null,
        case:c?{id:String(c._id),status:c.status,matchStatus:c.matchStatus,
          selectedAttemptId:c.selectedAttemptId?String(c.selectedAttemptId):null,
          selectedBookingId:c.selectedBookingId?String(c.selectedBookingId):null,
          resolution:c.resolution||null}:null};
    })});
  }catch(e){fail(res,e);}
});
connectAdmin.post('/reconcile',async(req,res)=>{
  try{
    const r=await reconcileCase(req.body||{},'admin');
    ok(res,{caseId:String(r.case._id),caseStatus:r.case.status,
      matchStatus:r.observation.matchStatus,markedPaid:r.markedPaid,
      bookingId:(r as any).bookingId||null,attemptId:(r as any).attemptId||null,
      observation:publicObservation(r.observation)});
  }catch(e){fail(res,e);}
});
// JSON {csv, receivingAccountId} or raw text/csv body (?receivingAccountId=).
connectAdmin.post('/statement/import',
  express.text({type:['text/csv','text/plain'],limit:'2mb'}),
  async(req,res)=>{
    try{
      const csv=typeof req.body==='string'?req.body:String(req.body?.csv||'');
      if(!csv.trim()) throw connectErr(400,'CSV_REQUIRED','Send {csv:"..."} JSON or a text/csv body');
      const accountId=(typeof req.body==='object'&&req.body?.receivingAccountId)
        ||req.query.receivingAccountId;
      ok(res,await importStatement(csv,accountId?String(accountId):undefined));
    }catch(e){fail(res,e);}
  });
export {DEVICE_SCOPES};
