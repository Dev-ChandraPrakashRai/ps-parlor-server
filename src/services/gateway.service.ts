import crypto from 'crypto';
import {env} from '../config/env';

// ── Authorized merchant gateway (OPTIONAL, band default) ────────────────────
// Legal tareeka hi hai: Paytm Payment Gateway / Razorpay merchant onboarding
// ke baad mile Merchant ID + key/secret Admin Settings me dalo, tabhi enable
// hoga. Keys na ho to merchant QR + app selector + manual verify chalta hai.
// Secret kabhi frontend me nahi jata: DB me AES-256-GCM encrypted, admin API
// me sirf hasSecret + masked id. Koi security bypass / fake param nahi.

export type GatewayProvider='none'|'paytm'|'razorpay'|'jadupe';

const encKey=()=>crypto.createHash('sha256')
  .update(process.env.GATEWAY_ENCRYPTION_KEY||env.jwt||'novyx-dev-only').digest();

export function encryptGatewaySecret(secret:string):string{
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',encKey(),iv);
  const ct=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return ['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),ct.toString('base64')].join('.');
}
export function decryptGatewaySecret(enc:string):string{
  const [v,iv,tag,ct]=String(enc||'').split('.');
  if(v!=='v1'||!iv||!tag||!ct) throw new Error('gateway secret format invalid');
  const decipher=crypto.createDecipheriv('aes-256-gcm',encKey(),Buffer.from(iv,'base64'));
  decipher.setAuthTag(Buffer.from(tag,'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct,'base64')),decipher.final()]).toString('utf8');
}
export const maskId=(v?:string|null)=>{
  const s=String(v||'').trim(); if(!s) return '';
  return s.length<=4?'••••':'••••'+s.slice(-4);
};

// Admin API ke liye safe view: secret/enc kabhi bahar nahi.
export function publicGatewayConfig(cfg:any){
  const c=cfg||{};
  return{
    gatewayProvider:['paytm','razorpay','jadupe'].includes(c.gatewayProvider)?c.gatewayProvider:'none',
    gatewayEnabled:!!c.gatewayEnabled,
    gatewayMode:c.gatewayMode==='live'?'live':'test',
    gatewayMerchantId:c.gatewayMerchantId||'',
    gatewayKeyIdMasked:maskId(c.gatewayKeyId),
    gatewayHasSecret:!!c.gatewaySecretEnc,
    gatewayHasWebhookSecret:!!c.gatewayWebhookSecretEnc,
  };
}
export function gatewayReady(cfg:any):boolean{
  const c=cfg||{};
  if(!c.gatewayEnabled||!c.gatewaySecretEnc) return false;
  if(c.gatewayProvider==='jadupe') return true; // bearer token hi credential hai
  return ['paytm','razorpay'].includes(c.gatewayProvider)
    &&!!String(c.gatewayMerchantId||c.gatewayKeyId||'').trim();
}

// Merge admin gateway fields into paymentConfig. gatewaySecret write-only:
// blank = purana secret rahega, 'CLEAR' = hatao (enable bhi band).
export function mergeGatewayConfig(next:any,input:any,err:(s:number,c:string,m:string)=>Error){
  if(input.gatewayProvider!==undefined){
    if(!['none','paytm','razorpay','jadupe'].includes(input.gatewayProvider))
      throw err(400,'INVALID_GATEWAY_PROVIDER',"gatewayProvider must be 'none', 'paytm', 'razorpay' or 'jadupe'");
    next.gatewayProvider=input.gatewayProvider;
  }
  if(input.gatewayMode!==undefined){
    if(!['test','live'].includes(input.gatewayMode))
      throw err(400,'INVALID_GATEWAY_MODE',"gatewayMode must be 'test' or 'live'");
    next.gatewayMode=input.gatewayMode;
  }
  for(const k of ['gatewayMerchantId','gatewayKeyId'])
    if(input[k]!==undefined) next[k]=input[k]==null?undefined:String(input[k]).trim()||undefined;
  if(input.gatewaySecret!==undefined&&String(input.gatewaySecret).trim()!==''){
    if(String(input.gatewaySecret).trim()==='CLEAR'){ next.gatewaySecretEnc=undefined; next.gatewayEnabled=false; }
    else next.gatewaySecretEnc=encryptGatewaySecret(String(input.gatewaySecret).trim());
  }
  if(input.gatewayWebhookSecret!==undefined&&String(input.gatewayWebhookSecret).trim()!==''){
    if(String(input.gatewayWebhookSecret).trim()==='CLEAR') next.gatewayWebhookSecretEnc=undefined;
    else next.gatewayWebhookSecretEnc=encryptGatewaySecret(String(input.gatewayWebhookSecret).trim());
  }
  if(input.gatewayEnabled!==undefined) next.gatewayEnabled=!!input.gatewayEnabled;
  next.gatewayProvider=next.gatewayProvider||'none';
  next.gatewayMode=next.gatewayMode||'test';
  next.gatewayEnabled=!!next.gatewayEnabled;
  if(next.gatewayEnabled&&!gatewayReady(next))
    throw err(400,'GATEWAY_CONFIG_INCOMPLETE',
      'Gateway enable karne ke liye provider, Merchant/Key ID aur secret — teeno chahiye. Keys na ho to gateway band rakho, QR + manual verify chalega.');
  return next;
}

// ── Order payload builders (server-side, amount authoritative paise se) ────
export function razorpayOrderPayload(opts:{amountPaise:number;bookingCode:string;attemptId:string}){
  return{amount:Math.round(opts.amountPaise),currency:'INR',
    receipt:opts.bookingCode,notes:{bookingCode:opts.bookingCode,paymentAttemptId:opts.attemptId}};
}
export function paytmOrderPayload(opts:{merchantId:string;amountPaise:number;bookingCode:string;attemptId:string;mode:'test'|'live'}){
  return{body:{requestType:'Payment',mid:opts.merchantId,
    websiteName:opts.mode==='live'?'DEFAULT':'WEBSTAGING',
    orderId:`${opts.bookingCode}-${String(opts.attemptId).slice(-6)}`,
    txnAmount:{value:(Math.round(opts.amountPaise)/100).toFixed(2),currency:'INR'},
    userInfo:{custId:opts.bookingCode}}};
}

// ── Webhook signature verify ────────────────────────────────────────────────
const timingSafeEq=(a:string,b:string)=>{
  const ba=Buffer.from(a),bb=Buffer.from(b);
  return ba.length===bb.length&&crypto.timingSafeEqual(ba,bb);
};
// Razorpay: HMAC-SHA256(rawBody, webhookSecret) hex, header x-razorpay-signature.
export function verifyRazorpaySignature(rawBody:Buffer|string,signature:string,secret:string):boolean{
  if(!signature||!secret) return false;
  const expected=crypto.createHmac('sha256',secret).update(rawBody).digest('hex');
  return timingSafeEq(expected,String(signature).trim().toLowerCase());
}
// Paytm checksum: AES-128-CBC(sha256(sortedValues|salt)+salt, merchantKey).
const PAYTM_IV='@@@@&&&&####$$$$';
export function paytmChecksum(params:Record<string,string>,merchantKey:string,salt=crypto.randomBytes(2).toString('hex')):string{
  const data=Object.keys(params).sort().map(k=>params[k]).join('|');
  const hash=crypto.createHash('sha256').update(`${data}|${salt}`).digest('hex');
  const key=Buffer.from(merchantKey.padEnd(16,'\0').slice(0,16),'utf8');
  const cipher=crypto.createCipheriv('aes-128-cbc',key,Buffer.from(PAYTM_IV,'utf8'));
  return Buffer.concat([cipher.update(hash+salt,'utf8'),cipher.final()]).toString('base64');
}
export function verifyPaytmChecksum(params:Record<string,string>,checksum:string,merchantKey:string):boolean{
  try{
    const key=Buffer.from(merchantKey.padEnd(16,'\0').slice(0,16),'utf8');
    const decipher=crypto.createDecipheriv('aes-128-cbc',key,Buffer.from(PAYTM_IV,'utf8'));
    const plain=Buffer.concat([decipher.update(Buffer.from(checksum,'base64')),decipher.final()]).toString('utf8');
    const salt=plain.slice(-4),hash=plain.slice(0,-4);
    const data=Object.keys(params).sort().map(k=>params[k]).join('|');
    const expected=crypto.createHash('sha256').update(`${data}|${salt}`).digest('hex');
    return timingSafeEq(expected,hash);
  }catch{ return false; }
}

// ── Razorpay live helpers (server-side only) ────────────────────────────────
export function razorpayConfig(parlor:any){
  const cfg=parlor?.paymentConfig?.toObject?parlor.paymentConfig.toObject():(parlor?.paymentConfig||{});
  if(cfg.gatewayProvider!=='razorpay'||!gatewayReady(cfg)) return null;
  try{
    return {keyId:String(cfg.gatewayKeyId||cfg.gatewayMerchantId||'').trim(),
      secret:decryptGatewaySecret(cfg.gatewaySecretEnc),
      mode:cfg.gatewayMode==='live'?'live':'test'};
  }catch{ return null; }
}
export function publicRazorpay(parlor:any){
  const c=razorpayConfig(parlor);
  // Test mode customer ko kabhi enabled nahi dikhta (2026-12-19).
  return (c&&c.mode!=='test')?{enabled:true,provider:'razorpay',mode:c.mode,keyId:c.keyId}
          :{enabled:false,provider:'none',mode:'test',keyId:''};
}
const rzpAuth=(keyId:string,secret:string)=>'Basic '+Buffer.from(`${keyId}:${secret}`).toString('base64');
export async function createRazorpayOrder(cfg:{keyId:string;secret:string},
  opts:{amountPaise:number;bookingCode:string;attemptId:string}){
  const r=await fetch('https://api.razorpay.com/v1/orders',{method:'POST',
    headers:{Authorization:rzpAuth(cfg.keyId,cfg.secret),'Content-Type':'application/json'},
    body:JSON.stringify(razorpayOrderPayload(opts))});
  const data:any=await r.json().catch(()=>({}));
  if(!r.ok||!data?.id) throw Object.assign(new Error(data?.error?.description||'Razorpay order create failed'),{status:502,code:'RAZORPAY_ORDER_FAILED'});
  return data;
}
export async function fetchRazorpayPayment(cfg:{keyId:string;secret:string},paymentId:string){
  const r=await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
    {headers:{Authorization:rzpAuth(cfg.keyId,cfg.secret)}});
  const data:any=await r.json().catch(()=>({}));
  if(!r.ok||!data?.id) throw Object.assign(new Error('Razorpay payment fetch failed'),{status:502,code:'RAZORPAY_FETCH_FAILED'});
  return data;
}
// Checkout handler signature: HMAC-SHA256(order_id|payment_id, keySecret)
export function verifyRazorpayCheckout(orderId:string,paymentId:string,signature:string,secret:string):boolean{
  if(!orderId||!paymentId||!signature||!secret) return false;
  const expected=crypto.createHmac('sha256',secret).update(`${orderId}|${paymentId}`).digest('hex');
  return timingSafeEq(expected,String(signature).trim().toLowerCase());
}

// ── JaduPe (docs 2026-12-19) ────────────────────────────────────────────────
// Docs me webhook signature NAHI hai. Isliye webhook/callback par kabhi
// auto-confirm nahi: confirmation sirf server-to-server check-payment-status
// (Bearer auth) + exact amount match + txn id match par hota hai.
export function jadupeConfig(parlor:any){
  const cfg=parlor?.paymentConfig?.toObject?parlor.paymentConfig.toObject():(parlor?.paymentConfig||{});
  if(cfg.gatewayProvider!=='jadupe'||!gatewayReady(cfg)) return null;
  try{ return {token:decryptGatewaySecret(cfg.gatewaySecretEnc),mode:cfg.gatewayMode==='live'?'live':'test'}; }
  catch{ return null; }
}
export function publicGateway(parlor:any){
  const j=jadupeConfig(parlor);
  if(j) return {enabled:true,provider:'jadupe',mode:j.mode,keyId:''};
  return publicRazorpay(parlor);
}
const JADUPE_BASE='https://jadupe.com/api';
async function jadupeFetch(token:string,path:string,body?:any){
  const r=await fetch(JADUPE_BASE+path,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},
    body:body?JSON.stringify(body):undefined});
  const data:any=await r.json().catch(()=>({}));
  if(!r.ok||data?.success===false)
    throw Object.assign(new Error(data?.message||'JaduPe request failed'),{status:502,code:'JADUPE_FAILED'});
  return data;
}
export async function createJadupeTransaction(token:string,opts:{amountPaise:number;name:string;email:string;mobile:string;redirectUrl:string}){
  const data=await jadupeFetch(token,'/transactions/create',{type:'any',
    user_name:opts.name||'Customer',user_email:opts.email||'customer@novyx.in',
    user_mobile:String(opts.mobile||'').replace(/\D/g,'').slice(-10)||'9999999999',
    amount:Math.round(opts.amountPaise)/100,redirect_url:opts.redirectUrl});
  const d=data?.data||{};
  if(!d.paymentLink||!(d.txnId||d.txn_id)) throw Object.assign(new Error('JaduPe payment link nahi mila'),{status:502,code:'JADUPE_FAILED'});
  return {paymentLink:String(d.paymentLink),txnId:String(d.txnId||d.txn_id)};
}
export async function checkJadupeStatus(token:string,txnId:string){
  const data=await jadupeFetch(token,'/check-payment-status',{txn_id:String(txnId)});
  return data?.data?.transaction||{};
}
// NOVYX PAY V3.0 state machine: internal attempt/booking state -> spec state.
// Provider status ka matlab docs se confirm nahi hai, isliye mapping sirf
// apne verified evidence par hai — success shabd tabhi VERIFIED jab
// jadupePaymentConfirmed (status API + exact amount + txn) pass ho chuka ho.
export function specStateOf(attempt:any,booking?:any):string{
  if(attempt?.specStatus&&['VERIFIED','REFUNDED','RECONCILIATION_REQUIRED'].includes(attempt.specStatus))
    return attempt.specStatus;
  const as=String(attempt?.status||'').toLowerCase();
  if(booking?.paymentStatus==='paid'||as==='verified') return 'VERIFIED';
  if(as==='refunded'||booking?.paymentStatus==='refunded') return 'REFUNDED';
  if(as==='reconciliation_required') return 'RECONCILIATION_REQUIRED';
  if(as==='expired') return 'EXPIRED';
  if(as==='rejected') return 'FAILED';
  if(as==='verification_pending') return 'VERIFICATION_PENDING';
  if(attempt?.specStatus) return attempt.specStatus;
  if(attempt?.gatewayOrderId) return 'PAYMENT_INITIATED';
  if(attempt) return 'AWAITING_PAYMENT';
  return 'CREATED';
}
const JADUPE_SUCCESS=['success','successful','completed','complete','paid','captured','approved'];
// Pure decision: status API response + expected amount/txn -> confirmed?
export function jadupePaymentConfirmed(txn:any,expectedAmountPaise:number,expectedTxnId:string):boolean{
  if(!txn) return false;
  const status=String(txn.status||'').trim().toLowerCase();
  if(!JADUPE_SUCCESS.includes(status)) return false;
  const amtPaise=Math.round(parseFloat(String(txn.amount))*100);
  if(!Number.isFinite(amtPaise)||amtPaise!==Math.round(expectedAmountPaise)) return false;
  const ids=[txn.id,txn.txn_id,txn.txnId].filter((v:any)=>v!=null).map(String);
  // txn id response me ho to match zaroori; na ho to query_url ke tr se match
  if(ids.length&&!ids.includes(String(expectedTxnId))){
    const m=String(txn.query_url||'').match(/[?&]tr=([^&]+)/);
    if(!m||decodeURIComponent(m[1])!==String(expectedTxnId)) return false;
  }
  return true;
}
