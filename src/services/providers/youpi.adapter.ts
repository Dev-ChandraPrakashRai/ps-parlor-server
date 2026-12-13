import {env} from '../../config/env';
import {
  CreatePaymentInput,CreatePaymentResult,PaymentProvider,
  PaymentProviderError,paiseToAmountString,
} from './payment-provider.interface';
import {isGatewayStatus,normalizeGatewayStatus} from './payment-lifecycle';

// YouPI gateway adapter (server-side only).
//
// Contract (YouPI payment-api, POST /api/v1/payments):
//   headers: X-Merchant-Id, X-Merchant-Key (merchant API key),
//            Idempotency-Key
//   body:    {orderId, amount:"123.45", currency:"INR", method:"MANUAL_UPI",
//             returnUrl, metadata:{bookingId, attemptId, bookingCode}}
//   201/200: {paymentId, orderId, amount, amountPaise, currency, status,
//             checkoutUrl}
//
// Security invariants:
//  - The API key is the ONLY credential sent. The webhook secret is never
//    accepted by this adapter (not even as a fallback) — it only verifies
//    inbound webhooks. There is deliberately no config field for it here.
//  - returnUrl is derived only from server env (PAYMENT_RETURN_ORIGIN,
//    falling back to SITE_URL); clients cannot influence it.
//  - orderId == attemptId: unique per attempt and stable across retries, so
//    Idempotency-Key + orderId both dedupe to the same gateway session.
//  - The response is validated field-by-field against the request; any
//    mismatch rejects the result (the attempt stays on the manual flow).
//  - Disabled unless YOUPI_ENABLED=true and url/merchant/key/secret are all
//    configured (env.youpiEnabled); a disabled adapter makes no network call.

export interface YouPiAdapterConfig{
  enabled:boolean;        // effective gate (flag + full config), from env
  apiUrl:string;          // YOUPI_API_URL, no trailing slash
  merchantId:string;      // YOUPI_MERCHANT_ID
  apiKey:string;          // YOUPI_API_KEY — never the webhook secret
  returnOrigin:string;    // PAYMENT_RETURN_ORIGIN or SITE_URL
  timeoutMs?:number;
  fetchFn?:typeof fetch;  // injectable for tests
}

export function youPiConfigFromEnv():YouPiAdapterConfig{
  return{
    enabled:env.youpiEnabled,
    apiUrl:env.youpiApiUrl,
    merchantId:env.youpiMerchantId,
    apiKey:env.youpiApiKey,
    returnOrigin:env.paymentReturnOrigin,
  };
}

const DEFAULT_TIMEOUT_MS=8000;

function parseHttpUrl(raw:string,what:string):URL{
  let u:URL;
  try{ u=new URL(raw); }
  catch{ throw new PaymentProviderError('CONFIG_MISSING',`${what} is not a valid URL`); }
  if(u.protocol!=='https:'&&u.protocol!=='http:')
    throw new PaymentProviderError('CONFIG_MISSING',`${what} must be http(s)`);
  if(u.username||u.password)
    throw new PaymentProviderError('CONFIG_MISSING',`${what} must not contain credentials`);
  return u;
}
const isLocalHost=(h:string)=>h==='localhost'||h==='127.0.0.1'||h==='::1';

export class YouPiAdapter implements PaymentProvider{
  readonly name='youpi' as const;
  private cfg:YouPiAdapterConfig;
  constructor(cfg:YouPiAdapterConfig=youPiConfigFromEnv()){
    this.cfg={...cfg,apiUrl:String(cfg.apiUrl||'').trim().replace(/\/+$/,'')};
  }
  isEnabled():boolean{
    return !!(this.cfg.enabled&&this.cfg.apiUrl&&this.cfg.merchantId&&this.cfg.apiKey);
  }
  // Return URL from server config only: origin root of PAYMENT_RETURN_ORIGIN
  // (or SITE_URL). Any path in the configured value is dropped so a stray
  // deep link can never become an open redirect target.
  private returnUrl():string{
    const u=parseHttpUrl(this.cfg.returnOrigin,'PAYMENT_RETURN_ORIGIN/SITE_URL');
    if(u.protocol!=='https:'&&!isLocalHost(u.hostname))
      throw new PaymentProviderError('CONFIG_MISSING',
        'PAYMENT_RETURN_ORIGIN/SITE_URL must be https (http only for localhost)');
    return u.origin+'/';
  }
  private validateCheckoutUrl(raw:any,apiOrigin:string,returnOrigin:string):string{
    if(typeof raw!=='string'||!raw.trim())
      throw new PaymentProviderError('INVALID_RESPONSE','checkoutUrl missing in gateway response');
    let u:URL;
    try{ u=new URL(raw.trim()); }
    catch{ throw new PaymentProviderError('INVALID_RESPONSE','checkoutUrl is not a valid URL'); }
    if(u.username||u.password)
      throw new PaymentProviderError('MISMATCH','checkoutUrl must not contain credentials');
    // https anywhere, or exactly a configured origin (gateway / return) —
    // the latter only matters for local http development gateways.
    if(u.protocol==='https:'||u.origin===apiOrigin||u.origin===returnOrigin)
      return u.href;
    throw new PaymentProviderError('MISMATCH',
      `checkoutUrl origin ${u.origin} is not https or a configured origin`);
  }

  async createPayment(input:CreatePaymentInput):Promise<CreatePaymentResult>{
    if(!this.isEnabled())
      throw new PaymentProviderError('DISABLED',
        'YouPI is disabled (needs YOUPI_ENABLED=true plus YOUPI_API_URL, YOUPI_MERCHANT_ID, YOUPI_API_KEY, YOUPI_WEBHOOK_SECRET)');
    if(!input.attemptId||!input.bookingId)
      throw new PaymentProviderError('INVALID_INPUT','attemptId and bookingId are required');
    if(input.currency!=='INR'||input.method!=='MANUAL_UPI')
      throw new PaymentProviderError('INVALID_INPUT','only INR / MANUAL_UPI is supported');
    const amount=paiseToAmountString(input.amountPaise);
    const api=parseHttpUrl(this.cfg.apiUrl,'YOUPI_API_URL');
    if(api.protocol!=='https:'&&!isLocalHost(api.hostname))
      throw new PaymentProviderError('CONFIG_MISSING',
        'YOUPI_API_URL must be https (http only for localhost)');
    const returnUrl=this.returnUrl();

    const fetchFn=this.cfg.fetchFn||fetch;
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),this.cfg.timeoutMs||DEFAULT_TIMEOUT_MS);
    let res:any;
    try{
      res=await fetchFn(`${this.cfg.apiUrl}/api/v1/payments`,{
        method:'POST',
        headers:{
          'Content-Type':'application/json',
          'X-Merchant-Id':this.cfg.merchantId,
          'X-Merchant-Key':this.cfg.apiKey,
          'Idempotency-Key':input.attemptId,
        },
        body:JSON.stringify({
          orderId:input.attemptId,
          amount,
          currency:'INR',
          method:'MANUAL_UPI',
          returnUrl,
          metadata:{
            bookingId:input.bookingId,
            attemptId:input.attemptId,
            ...(input.bookingCode?{bookingCode:input.bookingCode}:{}),
          },
        }),
        signal:controller.signal,
      });
    }catch(e:any){
      if(e?.name==='AbortError')
        throw new PaymentProviderError('TIMEOUT',
          `YouPI create payment timed out after ${this.cfg.timeoutMs||DEFAULT_TIMEOUT_MS}ms`);
      throw new PaymentProviderError('NETWORK',
        `YouPI create payment network error: ${e?.message||'unknown'}`);
    }finally{ clearTimeout(timer); }

    let data:any=null;
    try{ data=await res.json(); }catch{ /* handled below */ }
    if(!res.ok){
      const gwCode=data?.code||data?.error;
      throw new PaymentProviderError('HTTP_ERROR',
        `YouPI create payment failed with HTTP ${res.status}${gwCode?` (${String(gwCode).slice(0,80)})`:''}`,
        {status:res.status});
    }
    if(!data||typeof data!=='object')
      throw new PaymentProviderError('INVALID_RESPONSE','gateway response is not JSON');

    // Validate the response against the request — never trust it blindly.
    const paymentId=typeof data.paymentId==='string'?data.paymentId.trim():'';
    if(!paymentId)
      throw new PaymentProviderError('INVALID_RESPONSE','paymentId missing in gateway response');
    if(String(data.orderId||'')!==input.attemptId)
      throw new PaymentProviderError('MISMATCH',
        `gateway orderId '${data.orderId}' does not match attempt ${input.attemptId}`);
    if(data.amount!==amount)
      throw new PaymentProviderError('MISMATCH',
        `gateway amount '${data.amount}' does not match requested '${amount}'`);
    if(data.amountPaise!==undefined&&Number(data.amountPaise)!==input.amountPaise)
      throw new PaymentProviderError('MISMATCH',
        `gateway amountPaise '${data.amountPaise}' does not match ${input.amountPaise}`);
    if(String(data.currency||'').toUpperCase()!=='INR')
      throw new PaymentProviderError('MISMATCH',
        `gateway currency '${data.currency}' is not INR`);
    const gatewayStatus=normalizeGatewayStatus(data.status);
    if(!isGatewayStatus(gatewayStatus))
      throw new PaymentProviderError('INVALID_RESPONSE',
        `gateway status '${data.status}' is not a known payment status`);
    const checkoutUrl=this.validateCheckoutUrl(data.checkoutUrl,api.origin,
      new URL(returnUrl).origin);

    return{
      provider:'youpi',
      merchantId:this.cfg.merchantId,
      gatewayPaymentId:paymentId,
      gatewayOrderId:input.attemptId,
      gatewayStatus,
      checkoutUrl,
      amountPaise:input.amountPaise,
      currency:'INR',
      paymentMethod:'MANUAL_UPI',
    };
  }
}
