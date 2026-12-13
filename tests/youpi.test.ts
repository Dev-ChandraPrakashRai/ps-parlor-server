import {describe,it,expect,vi} from 'vitest';
import crypto from 'crypto';
import {parsePaymentEnv} from '../src/config/env';
import {PaymentProviderError} from '../src/services/providers/payment-provider.interface';
import {ManualUpiAdapter} from '../src/services/providers/manual-upi.adapter';
import {YouPiAdapter} from '../src/services/providers/youpi.adapter';
import {mapGatewayStatus} from '../src/services/providers/payment-lifecycle';
import {matchObserverEvidence} from '../src/services/payment-matching';
import {processYouPiWebhook,verifyYouPiSignature} from '../src/services/youpi-webhook.service';
import {attachGatewayToAttempt} from '../src/services/payment.service';
import {PaymentAttempt,WebhookEvent} from '../src/models';

const input={attemptId:'attempt-123',bookingId:'booking-9',bookingCode:'PSB9',
  amountPaise:48000,currency:'INR' as const,method:'MANUAL_UPI' as const};
const okResponse=(over:any={})=>({ok:true,status:201,json:async()=>({
  paymentId:'pay_1',orderId:'attempt-123',amount:'480.00',amountPaise:'48000',
  currency:'INR',status:'INITIATED',
  checkoutUrl:'https://pay.example.com/checkout/pay_1',...over})});
const adapterWith=(fetchFn:any,over:any={})=>new YouPiAdapter({
  enabled:true,apiUrl:'https://gateway.example.com',merchantId:'merch-1',
  apiKey:'api-key-xyz',returnOrigin:'https://novyx.example.com',
  fetchFn,...over});

describe('parsePaymentEnv (defaults manual/off)',()=>{
  it('defaults: manual, observer off, YouPI disabled, return origin = SITE_URL',()=>{
    const e=parsePaymentEnv({SITE_URL:'https://site.example.com'});
    expect(e).toMatchObject({paymentMode:'manual',paymentObserverEnabled:false,
      youpiEnabled:false,youpiEnabledFlag:false,youpiConfigured:false,
      paymentReturnOrigin:'https://site.example.com'});
  });
  it('YouPI enabled only with flag + all four settings',()=>{
    const full={YOUPI_ENABLED:'true',YOUPI_API_URL:'https://gw.example.com/',
      YOUPI_MERCHANT_ID:'m1',YOUPI_API_KEY:'k',YOUPI_WEBHOOK_SECRET:'s'};
    expect(parsePaymentEnv(full).youpiEnabled).toBe(true);
    expect(parsePaymentEnv(full).youpiApiUrl).toBe('https://gw.example.com');
    for(const k of Object.keys(full)){
      const partial:any={...full}; delete partial[k];
      expect(parsePaymentEnv(partial).youpiEnabled).toBe(false);
    }
    expect(parsePaymentEnv({...full,YOUPI_ENABLED:'false'}).youpiEnabled).toBe(false);
    expect(parsePaymentEnv({...full,PAYMENT_MODE:'youpi'}).paymentMode).toBe('youpi');
  });
});

describe('YouPiAdapter.createPayment (mock fetch)',()=>{
  it('forwards MANUAL_UPI, headers, amount string, env returnUrl, metadata',async()=>{
    const fetchFn=vi.fn(async()=>okResponse());
    const r=await adapterWith(fetchFn).createPayment(input);
    expect(r).toMatchObject({provider:'youpi',gatewayPaymentId:'pay_1',
      gatewayOrderId:'attempt-123',gatewayStatus:'INITIATED',amountPaise:48000});
    const [url,init]=fetchFn.mock.calls[0] as any[];
    expect(url).toBe('https://gateway.example.com/api/v1/payments');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({'X-Merchant-Id':'merch-1',
      'X-Merchant-Key':'api-key-xyz','Idempotency-Key':'attempt-123'});
    const body=JSON.parse(init.body);
    expect(body).toEqual({orderId:'attempt-123',amount:'480.00',currency:'INR',
      method:'MANUAL_UPI',returnUrl:'https://novyx.example.com/',
      metadata:{bookingId:'booking-9',attemptId:'attempt-123',bookingCode:'PSB9'}});
    // Webhook secret is never a credential: no such header/value anywhere.
    expect(JSON.stringify(init)).not.toContain('webhook');
  });
  it('disabled adapter throws DISABLED and makes no network call',async()=>{
    const fetchFn=vi.fn(async()=>okResponse());
    const a=adapterWith(fetchFn,{enabled:false});
    expect(a.isEnabled()).toBe(false);
    await expect(a.createPayment(input)).rejects.toMatchObject({code:'DISABLED'});
    expect(fetchFn).not.toHaveBeenCalled();
    const noKey=adapterWith(fetchFn,{apiKey:''});
    await expect(noKey.createPayment(input)).rejects.toMatchObject({code:'DISABLED'});
  });
  it('rejects response mismatches: order/amount/currency/status/checkoutUrl',async()=>{
    const cases:[any,string][]=[
      [{orderId:'other'},'MISMATCH'],[{amount:'479.00'},'MISMATCH'],
      [{amount:480},'MISMATCH'],[{amountPaise:'47900'},'MISMATCH'],
      [{currency:'USD'},'MISMATCH'],[{status:'PAID_LOL'},'INVALID_RESPONSE'],
      [{paymentId:''},'INVALID_RESPONSE'],
      [{checkoutUrl:'http://evil.example.com/x'},'MISMATCH'],
      [{checkoutUrl:'javascript:alert(1)'},'MISMATCH'],
      [{checkoutUrl:'https://user:pass@pay.example.com/x'},'MISMATCH'],
    ];
    for(const [over,code] of cases)
      await expect(adapterWith(vi.fn(async()=>okResponse(over))).createPayment(input))
        .rejects.toMatchObject({code});
    // https checkout on any host + http on the configured gateway origin pass.
    await expect(adapterWith(vi.fn(async()=>okResponse(
      {checkoutUrl:'https://gateway.example.com/checkout/pay_1'}))).createPayment(input))
      .resolves.toMatchObject({gatewayPaymentId:'pay_1'});
  });
  it('typed errors: HTTP, timeout, network, bad amount',async()=>{
    const http=adapterWith(vi.fn(async()=>({ok:false,status:503,
      json:async()=>({code:'OBSERVERS_UNHEALTHY'})})));
    await expect(http.createPayment(input)).rejects.toMatchObject(
      {code:'HTTP_ERROR',status:503,retryable:true});
    const slow=adapterWith(vi.fn((_u:string,init:any)=>new Promise((_res,rej)=>{
      init.signal.addEventListener('abort',()=>{
        const e:any=new Error('aborted'); e.name='AbortError'; rej(e);});})),
      {timeoutMs:10});
    await expect(slow.createPayment(input)).rejects.toMatchObject({code:'TIMEOUT'});
    const down=adapterWith(vi.fn(async()=>{ throw new Error('ECONNREFUSED'); }));
    await expect(down.createPayment(input)).rejects.toMatchObject({code:'NETWORK'});
    await expect(adapterWith(vi.fn(async()=>okResponse()))
      .createPayment({...input,amountPaise:10.5}))
      .rejects.toBeInstanceOf(PaymentProviderError);
  });
  it('manual adapter: enabled, no gateway ids, validates input',async()=>{
    const m=new ManualUpiAdapter();
    expect(m.isEnabled()).toBe(true);
    await expect(m.createPayment(input)).resolves.toMatchObject(
      {provider:'manual_upi',gatewayStatus:'MANUAL',amountPaise:48000});
    await expect(m.createPayment({...input,amountPaise:0}))
      .rejects.toMatchObject({code:'INVALID_INPUT'});
  });
});

describe('attachGatewayToAttempt (creation hook)',()=>{
  const booking={_id:'booking-9',code:'PSB9'};
  const fakeAttempt=()=>({_id:'attempt-123',amountPaise:48000,
    paymentProvider:'manual_upi',save:vi.fn(async()=>{})} as any);
  it('stores gateway ids on success',async()=>{
    const a=fakeAttempt();
    const r=await attachGatewayToAttempt(a,booking,
      adapterWith(vi.fn(async()=>okResponse())));
    expect(r.attached).toBe(true);
    expect(a).toMatchObject({paymentProvider:'youpi',merchantId:'merch-1',
      gatewayPaymentId:'pay_1',gatewayOrderId:'attempt-123',
      gatewayStatus:'INITIATED',currency:'INR',paymentMethod:'MANUAL_UPI',
      idempotencyKey:'attempt-123'});
    expect(a.gatewayCheckoutUrl).toContain('https://pay.example.com/');
  });
  it('gateway failure keeps attempt manual + records failureReason',async()=>{
    const a=fakeAttempt();
    const r=await attachGatewayToAttempt(a,booking,
      adapterWith(vi.fn(async()=>{ throw new Error('down'); })));
    expect(r.attached).toBe(false);
    expect(a.paymentProvider).toBe('manual_upi');
    expect(a.gatewayPaymentId).toBeUndefined();
    expect(a.failureReason).toContain('YOUPI_NETWORK');
  });
  it('disabled/manual provider is a no-op',async()=>{
    const a=fakeAttempt();
    const r=await attachGatewayToAttempt(a,booking,new ManualUpiAdapter());
    expect(r).toMatchObject({attached:false,provider:'manual_upi'});
    expect(a.save).not.toHaveBeenCalled();
  });
});

// ── webhook ─────────────────────────────────────────────────────────────────
const SECRET='whsec-test';
const NOW=1_800_000_000_000;
function signed(payload:any,opts:{v2?:boolean;v1?:boolean;ts?:number;
  secret?:string;headers?:any}={}){
  const body=JSON.stringify(payload);
  const ts=String(opts.ts??NOW);
  const secret=opts.secret??SECRET;
  const h=(data:string)=>'sha256='+crypto.createHmac('sha256',secret)
    .update(data,'utf8').digest('hex');
  const headers:any={'x-gateway-event':payload.event,
    'x-gateway-delivery-id':payload.deliveryId,'x-gateway-timestamp':ts,
    ...(opts.headers||{})};
  if(opts.v2!==false) headers['x-gateway-signature-v2']=h(`${ts}.${body}`);
  if(opts.v1) headers['x-gateway-signature']=h(body);
  return{body,headers};
}
const whPayload=(over:any={})=>({event:'OBSERVED_SUCCESS',deliveryId:'del-1',
  timestamp:NOW,paymentId:'pay_1',orderId:'attempt-123',attemptId:'attempt-123',
  amount:'480.00',amountPaise:48000,currency:'INR',method:'MANUAL_UPI',
  utr:'UTR123456',verificationTag:'OBSERVED',verificationLevel:1,
  metadata:{bookingId:'booking-9',attemptId:'attempt-123'},
  settlementState:'NOT_RECONCILED',...over});
function fakeDeps(attemptOver:any={}){
  const events=new Map<string,any>();
  const attempt:any={_id:'attempt-123',bookingId:'booking-9',amountPaise:48000,
    currency:'INR',status:'awaiting_payment',merchantId:'merch-1',
    gatewayPaymentId:'pay_1',gatewayOrderId:'attempt-123',
    paymentProvider:'youpi',save:vi.fn(async()=>{}),...attemptOver};
  const deps:any={
    config:{enabled:true,merchantId:'merch-1',webhookSecret:SECRET},
    now:()=>NOW,
    findEvent:async(id:string)=>events.get(id)||null,
    createEvent:async(doc:any)=>{ const e={...doc,save:vi.fn(async()=>{})};
      events.set(doc.deliveryId,e); return e; },
    saveEvent:async()=>{},
    findAttempt:async()=>attempt,
    saveAttempt:async()=>{},
  };
  return{deps,events,attempt};
}

describe('verifyYouPiSignature',()=>{
  it('V2 timestamp-bound preferred; V1 fallback only without V2',()=>{
    const p=whPayload();
    const v2=signed(p);
    expect(verifyYouPiSignature(v2.body,v2.headers,SECRET,NOW))
      .toMatchObject({ok:true,version:'v2'});
    const v1=signed(p,{v2:false,v1:true});
    expect(verifyYouPiSignature(v1.body,v1.headers,SECRET,NOW))
      .toMatchObject({ok:true,version:'v1'});
    // Bad V2 must NOT downgrade to a valid V1.
    const both=signed(p,{v1:true});
    both.headers['x-gateway-signature-v2']='sha256='+'0'.repeat(64);
    expect(verifyYouPiSignature(both.body,both.headers,SECRET,NOW).ok).toBe(false);
    // Wrong secret / tampered body / stale + future timestamps.
    expect(verifyYouPiSignature(v2.body,v2.headers,'wrong',NOW).ok).toBe(false);
    expect(verifyYouPiSignature(v2.body+' ',v2.headers,SECRET,NOW).ok).toBe(false);
    const stale=signed({...p,timestamp:NOW-3*3600*1000},{ts:NOW-3*3600*1000});
    expect(verifyYouPiSignature(stale.body,stale.headers,SECRET,NOW).ok).toBe(false);
    const future=signed({...p,timestamp:NOW+3600*1000},{ts:NOW+3600*1000});
    expect(verifyYouPiSignature(future.body,future.headers,SECRET,NOW).ok).toBe(false);
    // Retry inside tolerance (original timestamp ~1h old) still verifies.
    const retry=signed({...p,timestamp:NOW-3600*1000},{ts:NOW-3600*1000});
    expect(verifyYouPiSignature(retry.body,retry.headers,SECRET,NOW).ok).toBe(true);
  });
});

describe('processYouPiWebhook',()=>{
  it('503 when disabled, 401 on bad signature',async()=>{
    const {deps}=fakeDeps();
    const {body,headers}=signed(whPayload());
    const off=await processYouPiWebhook(body,headers,
      {...deps,config:{enabled:false,merchantId:'merch-1',webhookSecret:SECRET}});
    expect(off.statusCode).toBe(503);
    const bad=await processYouPiWebhook(body,
      {...headers,'x-gateway-signature-v2':'sha256='+'f'.repeat(64)},deps);
    expect(bad.statusCode).toBe(401);
  });
  it('OBSERVED_SUCCESS attaches evidence, verification_pending, never paid',async()=>{
    const {deps,attempt,events}=fakeDeps();
    const {body,headers}=signed(whPayload());
    const r=await processYouPiWebhook(body,headers,deps);
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatchObject({received:true,duplicate:false,
      attemptStatus:'verification_pending',verificationStatus:'evidence_observed',
      bookingPaid:false});
    expect(attempt.gatewayStatus).toBe('OBSERVED_SUCCESS');
    expect(attempt.transactionReference).toBe('UTR123456');
    expect(attempt.gatewayEvidence.utr).toBe('UTR123456');
    expect(events.get('del-1')).toMatchObject({status:'processed'});
    expect(events.get('del-1').processedAt).toBeInstanceOf(Date);
  });
  it('duplicate delivery acked without reprocessing; hash conflict 409',async()=>{
    const {deps,attempt}=fakeDeps();
    const first=signed(whPayload());
    await processYouPiWebhook(first.body,first.headers,deps);
    attempt.status='verified'; // prove duplicate does not touch attempt again
    const dup=await processYouPiWebhook(first.body,first.headers,deps);
    expect(dup).toMatchObject({statusCode:200,body:{duplicate:true}});
    expect(attempt.status).toBe('verified');
    const tampered=signed(whPayload({amount:'1.00',amountPaise:100}));
    const conflict=await processYouPiWebhook(tampered.body,tampered.headers,deps);
    expect(conflict.statusCode).toBe(409);
  });
  it('MANUAL_REVIEW -> verification_pending + reconciliation; SUCCESS != paid',async()=>{
    const a=fakeDeps();
    const mr=signed(whPayload({event:'MANUAL_REVIEW',deliveryId:'del-mr'}));
    const r1=await processYouPiWebhook(mr.body,mr.headers,a.deps);
    expect(r1.body).toMatchObject({attemptStatus:'verification_pending',
      verificationStatus:'verification_pending',
      reconciliationStatus:'required',bookingPaid:false});
    const b=fakeDeps();
    const su=signed(whPayload({event:'SUCCESS',deliveryId:'del-su'}));
    const r2=await processYouPiWebhook(su.body,su.headers,b.deps);
    expect(r2.body).toMatchObject({attemptStatus:'verification_pending',
      bookingPaid:false});
    expect(b.attempt.status).not.toBe('verified');
  });
  it('rejects unknown event, merchant/amount/method mismatch, unknown attempt',async()=>{
    const {deps}=fakeDeps();
    const unknown=signed(whPayload({event:'PAID',deliveryId:'del-u'}));
    expect((await processYouPiWebhook(unknown.body,unknown.headers,deps)).statusCode).toBe(400);
    const merch=signed(whPayload({deliveryId:'del-m',merchantId:'other'}));
    expect((await processYouPiWebhook(merch.body,merch.headers,deps)).statusCode).toBe(422);
    const amt=signed(whPayload({deliveryId:'del-a',amount:'1.00',amountPaise:100}));
    expect((await processYouPiWebhook(amt.body,amt.headers,deps)).statusCode).toBe(422);
    const meth=signed(whPayload({deliveryId:'del-me',method:'COD'}));
    expect((await processYouPiWebhook(meth.body,meth.headers,deps)).statusCode).toBe(422);
    const noAttempt=fakeDeps(); noAttempt.deps.findAttempt=async()=>null;
    const nf=signed(whPayload({deliveryId:'del-nf'}));
    expect((await processYouPiWebhook(nf.body,nf.headers,noAttempt.deps)).statusCode).toBe(404);
    // Unprocessed (404) delivery reprocesses on retry once attempt exists.
    noAttempt.deps.findAttempt=async()=>noAttempt.attempt;
    expect((await processYouPiWebhook(nf.body,nf.headers,noAttempt.deps)).statusCode).toBe(200);
  });
  it('out-of-order FAILED after evidence does not downgrade the claim',async()=>{
    const {deps,attempt}=fakeDeps({status:'verification_pending',
      transactionReference:'UTR123456'});
    const f=signed(whPayload({event:'FAILED',deliveryId:'del-f',utr:''}));
    const r=await processYouPiWebhook(f.body,f.headers,deps);
    expect(r.statusCode).toBe(200);
    expect(attempt.status).toBe('verification_pending');
    expect(attempt.gatewayStatus).toBe('FAILED');
    expect(attempt.failureReason).toBe('gateway FAILED');
  });
  it('gateway UTR contradicting claimed UTR -> reconciliation, claim kept',async()=>{
    const {deps,attempt}=fakeDeps({status:'verification_pending',
      transactionReference:'CLAIMED111'});
    const s=signed(whPayload({deliveryId:'del-utr'}));
    await processYouPiWebhook(s.body,s.headers,deps);
    expect(attempt.transactionReference).toBe('CLAIMED111');
    expect(attempt.status).toBe('reconciliation_required');
  });
});

describe('mapGatewayStatus (conservative lifecycle)',()=>{
  it('money evidence never marks paid; observed/manual-review mapping',()=>{
    for(const s of ['OBSERVED_SUCCESS','SUCCESS','RECONCILED','MANUAL_REVIEW']){
      const m=mapGatewayStatus(s,'awaiting_payment');
      expect(m.markBookingPaid).toBe(false);
      expect(m.attemptStatus).toBe('verification_pending');
    }
    expect(mapGatewayStatus('OBSERVED_SUCCESS','awaiting_payment'))
      .toMatchObject({verificationStatus:'evidence_observed',evidence:'observed'});
    expect(mapGatewayStatus('MANUAL_REVIEW','awaiting_payment'))
      .toMatchObject({verificationStatus:'verification_pending',
        reconciliationStatus:'required'});
  });
  it('late evidence after expiry/rejection -> reconciliation; verified never downgraded',()=>{
    expect(mapGatewayStatus('SUCCESS','expired').attemptStatus)
      .toBe('reconciliation_required');
    expect(mapGatewayStatus('OBSERVED_SUCCESS','rejected').attemptStatus)
      .toBe('reconciliation_required');
    expect(mapGatewayStatus('FAILED','verified').attemptStatus).toBeNull();
    expect(mapGatewayStatus('EXPIRED','verification_pending').attemptStatus).toBeNull();
    expect(mapGatewayStatus('EXPIRED','awaiting_payment').attemptStatus).toBe('expired');
    expect(mapGatewayStatus('FAILED','awaiting_payment').attemptStatus).toBeNull();
    expect(mapGatewayStatus('INITIATED','awaiting_payment').attemptStatus).toBeNull();
    expect(mapGatewayStatus('WHATEVER','awaiting_payment'))
      .toMatchObject({known:false,attemptStatus:null});
  });
});

describe('matchObserverEvidence',()=>{
  const t0=new Date('2026-12-13T10:00:00Z');
  const cand=(over:any={})=>({id:'a1',amountPaise:48000,
    recipientVpaSnapshot:'shop@okaxis',status:'awaiting_payment',
    createdAt:t0,expiresAt:new Date(t0.getTime()+10*60000),...over});
  const ev=(over:any={})=>({amountPaise:48000,receivingAccount:'Shop@OkAxis',
    observedAt:new Date(t0.getTime()+5*60000),...over});
  it('single exact amount+account+window candidate attaches pending, never paid',()=>{
    const r=matchObserverEvidence(ev({utr:'UTR999'}),[cand()]);
    expect(r).toMatchObject({outcome:'evidence_attach_pending',candidateId:'a1',
      verificationStatus:'verification_pending',markBookingPaid:false});
  });
  it('amount alone never matches: wrong account / outside window -> no_match',()=>{
    expect(matchObserverEvidence(ev({receivingAccount:'other@okaxis'}),[cand()]).outcome)
      .toBe('no_match');
    expect(matchObserverEvidence(ev({amountPaise:47900}),[cand()]).outcome).toBe('no_match');
    expect(matchObserverEvidence(
      ev({observedAt:new Date(t0.getTime()-60*60000)}),[cand()]).outcome).toBe('no_match');
    expect(matchObserverEvidence(ev(),[cand({recipientVpaSnapshot:null})]).outcome)
      .toBe('no_match');
  });
  it('ambiguous candidates -> reconciliation; exact UTR disambiguates',()=>{
    const two=[cand(),cand({id:'a2'})];
    expect(matchObserverEvidence(ev(),two).outcome).toBe('reconciliation_required');
    const withUtr=[cand({transactionReference:'UTR111'}),
      cand({id:'a2',transactionReference:'UTR222'})];
    const r=matchObserverEvidence(ev({utr:'utr222'}),withUtr);
    expect(r).toMatchObject({outcome:'evidence_attach_pending',candidateId:'a2',
      utrMatched:true});
    // Evidence UTR contradicting the only claim -> no attach.
    expect(matchObserverEvidence(ev({utr:'UTR333'}),
      [cand({transactionReference:'UTR111'})]).outcome).toBe('no_match');
  });
  it('expired/verified-only matches -> reconciliation, not attach',()=>{
    expect(matchObserverEvidence(ev(),[cand({status:'expired'})]).outcome)
      .toBe('reconciliation_required');
    expect(matchObserverEvidence(ev({utr:'UTR111'}),
      [cand({status:'verified',transactionReference:'UTR111'})]))
      .toMatchObject({outcome:'reconciliation_required',utrMatched:true});
    // Observed after expiry (bank delay) -> reconciliation.
    expect(matchObserverEvidence(
      ev({observedAt:new Date(t0.getTime()+20*60000)}),[cand()]).outcome)
      .toBe('reconciliation_required');
  });
});

describe('model indexes',()=>{
  it('unique sparse gateway/idempotency + verified-UTR partial + deliveryId',()=>{
    const idx=PaymentAttempt.schema.indexes();
    const has=(keys:any,pred:(o:any)=>boolean)=>idx.some(([k,o]:any)=>
      JSON.stringify(k)===JSON.stringify(keys)&&pred(o||{}));
    expect(has({gatewayPaymentId:1},o=>o.unique&&o.sparse)).toBe(true);
    expect(has({gatewayOrderId:1},o=>o.unique&&o.sparse)).toBe(true);
    expect(has({idempotencyKey:1},o=>o.unique&&o.sparse)).toBe(true);
    expect(has({recipientVpaSnapshot:1,transactionReference:1},
      o=>o.unique&&o.partialFilterExpression?.status==='verified')).toBe(true);
    const widx=WebhookEvent.schema.indexes();
    expect(widx.some(([k,o]:any)=>k.deliveryId===1&&o.unique)).toBe(true);
  });
});
