import express,{Router} from 'express';
import crypto from 'crypto';
import {Parlor,Booking,PaymentAttempt,WebhookEvent} from '../models';
import {decryptGatewaySecret,gatewayReady,verifyRazorpaySignature,verifyPaytmChecksum,checkJadupeStatus,jadupePaymentConfirmed} from '../services/gateway.service';
import {verifyPayment} from '../services/payment.service';

// Authorized gateway webhook (Paytm PG / Razorpay) — OPTIONAL, band default.
// Gateway enabled + keys complete na ho to 503, kuch confirm nahi hota.
// Signature verify + amount match + delivery dedupe ke baad hi auto-confirm;
// duplicate delivery idempotent ack. Raw body (app.ts me JSON parser se pehle).
export const gatewayWebhook=Router();

async function loadGateway(provider:string){
  const p:any=await Parlor.findOne().select('+paymentConfig.gatewaySecretEnc +paymentConfig.gatewayWebhookSecretEnc');
  const cfg=p?.paymentConfig?.toObject?p.paymentConfig.toObject():(p?.paymentConfig||{});
  if(cfg.gatewayProvider!==provider||!gatewayReady(cfg)) return null;
  try{ return{cfg,secret:decryptGatewaySecret(cfg.gatewaySecretEnc),webhookSecret:cfg.gatewayWebhookSecretEnc?decryptGatewaySecret(cfg.gatewayWebhookSecretEnc):''}; }
  catch{ return null; }
}

async function confirmByOrder(orderId:string,amountPaise:number,deliveryId:string,provider:string,event:string,raw:Buffer,paymentId=''){
  const payloadHash=crypto.createHash('sha256').update(raw).digest('hex');
  const existing:any=await WebhookEvent.findOne({deliveryId});
  if(existing){
    if(existing.payloadHash!==payloadHash) return{statusCode:409,body:{error:'DELIVERY_CONFLICT'}};
    return{statusCode:200,body:{ok:true,duplicate:true}};
  }
  const attempt:any=await PaymentAttempt.findOne({gatewayOrderId:orderId}).sort({createdAt:-1});
  const ev:any=await WebhookEvent.create({provider,deliveryId,event,payloadHash,
    gatewayOrderId:orderId,attemptId:attempt?._id,amountPaise,currency:'INR',status:'received'});
  if(!attempt){ ev.status='ignored'; ev.reason='attempt not found'; ev.processedAt=new Date(); await ev.save();
    return{statusCode:200,body:{ok:true,ignored:true}}; }
  if(Math.round(attempt.amountPaise)!==Math.round(amountPaise)){
    ev.status='rejected'; ev.reason='amount mismatch'; ev.processedAt=new Date(); await ev.save();
    return{statusCode:422,body:{error:'AMOUNT_MISMATCH'}};
  }
  const booking:any=await Booking.findById(attempt.bookingId);
  if(!booking){ ev.status='ignored'; ev.reason='booking not found'; ev.processedAt=new Date(); await ev.save();
    return{statusCode:200,body:{ok:true,ignored:true}}; }
  attempt.gatewayStatus='PAID'; attempt.gatewayUpdatedAt=new Date(); attempt.receivedAmountPaise=amountPaise; attempt.providerOrderId=orderId; if(paymentId){attempt.gatewayPaymentId=paymentId; attempt.providerPaymentId=paymentId; attempt.transactionReference=paymentId;} if(provider==='razorpay'){attempt.paymentProvider='razorpay'; attempt.paymentMethod='RAZORPAY';} if(provider==='jadupe'){attempt.paymentProvider='jadupe'; attempt.paymentMethod='JADUPE';} await attempt.save();
  await verifyPayment(booking,attempt,{verifiedBy:`gateway:${provider}`});
  ev.status='processed'; ev.processedAt=new Date(); await ev.save();
  return{statusCode:200,body:{ok:true,bookingCode:booking.code}};
}

const webhookHandler=async(req:any,res:any)=>{
  try{
    const provider=String(req.params.provider||req.webhookProvider||'').toLowerCase();
    if(!['paytm','razorpay','jadupe'].includes(provider)) return res.status(404).json({error:'UNKNOWN_PROVIDER'});
    const gw=await loadGateway(provider);
    if(!gw) return res.status(503).json({error:'GATEWAY_DISABLED',message:'Gateway band hai — QR + manual verify chal raha hai'});
    const raw:Buffer=Buffer.isBuffer(req.body)?req.body:Buffer.from('');
    if(provider==='razorpay'){
      const sig=String(req.headers['x-razorpay-signature']||'');
      if(!gw.webhookSecret||!verifyRazorpaySignature(raw,sig,gw.webhookSecret))
        return res.status(401).json({error:'INVALID_SIGNATURE'});
      const body=JSON.parse(raw.toString('utf8')||'{}');
      const entity=body?.payload?.payment?.entity||{};
      const event=String(body?.event||'');
      if(!['payment.captured','order.paid'].includes(event))
        return res.json({ok:true,ignored:true,event});
      const deliveryId=String(req.headers['x-razorpay-event-id']||entity.id||crypto.createHash('sha256').update(raw).digest('hex'));
      const r=await confirmByOrder(String(entity.order_id||''),Number(entity.amount||0),deliveryId,provider,event,raw,String(entity.id||''));
      return res.status(r.statusCode).json(r.body);
    }
    if(provider==='jadupe'){
      // Docs me signature nahi: webhook sirf trigger hai. Confirm tabhi jab
      // server-to-server status API success + exact amount bole.
      let body:any={}; try{ body=JSON.parse(raw.toString('utf8')||'{}'); }catch{ body=Object.fromEntries(new URLSearchParams(raw.toString('utf8'))); }
      const txnId=String(body.txn_id||body.txnId||body.id||body.data?.txn_id||body.data?.id||body.transaction?.id||'');
      const payloadHash=crypto.createHash('sha256').update(raw).digest('hex');
      const deliveryId=`jadupe-trigger:${payloadHash}`;
      let duplicate=false;
      let attempt:any=txnId?await PaymentAttempt.findOne({gatewayOrderId:txnId,paymentProvider:'jadupe'}).sort({createdAt:-1}):null;
      try{
        await WebhookEvent.create({provider:'jadupe',deliveryId,event:'trigger',payloadHash,
          gatewayOrderId:txnId||undefined,attemptId:attempt?._id,
          amountPaise:attempt?.amountPaise,currency:'INR',
          status:attempt?'received':'ignored',reason:attempt?undefined:(txnId?'attempt not found':'no txn id'),
          processedAt:new Date()});
      }catch(e:any){ if(e?.code===11000) duplicate=true; else throw e; }
      if(!txnId) return res.json({ok:true,ignored:true,reason:'no txn id',duplicate});
      let txn:any;
      try{ txn=await checkJadupeStatus(gw.secret,txnId); }
      catch{ return res.json({ok:true,ignored:true,reason:'status check failed',duplicate}); }
      if(!attempt){
        // SDK checkout transaction browser se banta hai, isliye attempt par
        // txn id pehle se nahi hota. Status API success + exact amount +
        // window me EK hi awaiting jadupe attempt ho tabhi attach+confirm;
        // ambiguity par kuch confirm nahi, admin review.
        const amtPaise=Math.round(parseFloat(String(txn.amount))*100);
        const candidates=Number.isFinite(amtPaise)?await PaymentAttempt.find({
          paymentProvider:'jadupe',status:'awaiting_payment',amountPaise:amtPaise,
          expiresAt:{$gte:new Date(Date.now()-30*60000)}}).sort({createdAt:-1}).limit(2):[];
        if(candidates.length!==1||!jadupePaymentConfirmed(txn,amtPaise,txnId))
          return res.json({ok:true,ignored:true,reason:'attempt not found or ambiguous',duplicate});
        attempt=candidates[0];
        attempt.gatewayOrderId=txnId; attempt.providerOrderId=txnId;
        await attempt.save();
      }
      attempt.providerStatus=String(txn.status||''); attempt.gatewayUpdatedAt=new Date();
      if(attempt.status==='awaiting_payment') attempt.specStatus='VERIFICATION_PENDING';
      await attempt.save();
      if(!jadupePaymentConfirmed(txn,attempt.amountPaise,txnId))
        return res.json({ok:true,ignored:true,status:txn.status||'ongoing',duplicate});
      const r=await confirmByOrder(txnId,attempt.amountPaise,`jadupe:${txnId}:paid`,provider,'payment.captured',raw,txnId);
      return res.status(r.statusCode).json(r.body);
    }
    // Paytm: form-encoded ya JSON params + CHECKSUMHASH (merchant key se verify)
    const text=raw.toString('utf8');
    let params:Record<string,string>={};
    try{ const j=JSON.parse(text); params=Object.fromEntries(Object.entries(j).map(([k,v])=>[k,String(v)])); }
    catch{ params=Object.fromEntries(new URLSearchParams(text)); }
    const checksum=params.CHECKSUMHASH||'';
    const {CHECKSUMHASH:_drop,...signed}=params;
    if(!verifyPaytmChecksum(signed,checksum,gw.secret))
      return res.status(401).json({error:'INVALID_SIGNATURE'});
    if(params.STATUS!=='TXN_SUCCESS') return res.json({ok:true,ignored:true,status:params.STATUS||''});
    const amountPaise=Math.round(parseFloat(params.TXNAMOUNT||'0')*100);
    const deliveryId=params.TXNID||crypto.createHash('sha256').update(raw).digest('hex');
    const r=await confirmByOrder(params.ORDERID||'',amountPaise,deliveryId,provider,'payment.captured',raw);
    return res.status(r.statusCode).json(r.body);
  }catch(e:any){
    console.error('gateway webhook failed',e?.message||e);
    return res.status(500).json({error:'WEBHOOK_PROCESSING_FAILED'});
  }
};
gatewayWebhook.post('/gateway/:provider',express.raw({type:'*/*',limit:'256kb'}),webhookHandler);
// NOVYX PAY V3.0 spec path — JaduPe dashboard me yahi URL dalna hai:
// POST https://novyx.novyx-gaming.workers.dev/api/webhooks/jadupe
gatewayWebhook.post('/jadupe',express.raw({type:'*/*',limit:'256kb'}),
  (req:any,res:any)=>{ req.webhookProvider='jadupe'; return webhookHandler(req,res); });
