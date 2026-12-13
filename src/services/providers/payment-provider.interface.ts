// Payment provider abstraction for NOVYX.
//
// Two providers exist:
//  - manual_upi: the current, supported flow (QR scan + UTR claim + admin
//    verification). No network, no gateway ids.
//  - youpi:      optional YouPI gateway session (MANUAL_UPI) created
//    server-side when explicitly enabled+configured. Gateway state is
//    evidence only — it never marks a booking paid by itself; admin
//    verification (payment.service verifyPayment) remains the only path.
//
// Money is integer paise everywhere; providers format the wire amount from
// paise with exactly 2 decimals.

export type PaymentProviderName='manual_upi'|'youpi';

export interface CreatePaymentInput{
  attemptId:string;        // PaymentAttempt id; also the idempotency key
  bookingId:string;
  bookingCode?:string;
  amountPaise:number;      // positive integer paise, authoritative snapshot
  currency:'INR';
  // Explicitly forwarded to the gateway. MANUAL_UPI is the only method this
  // layer creates: the customer pays by QR/UPI and evidence is reviewed,
  // exactly like the manual flow.
  method:'MANUAL_UPI';
  // NOTE: no returnUrl here on purpose. The return origin comes only from
  // server env (PAYMENT_RETURN_ORIGIN / SITE_URL), never from a client.
}

export interface CreatePaymentResult{
  provider:PaymentProviderName;
  merchantId?:string;
  gatewayPaymentId?:string;
  gatewayOrderId?:string;
  gatewayStatus:string;
  checkoutUrl?:string;
  amountPaise:number;
  currency:'INR';
  paymentMethod:'MANUAL_UPI';
}

export type PaymentProviderErrorCode=
  |'DISABLED'          // provider not enabled/configured; no call was made
  |'CONFIG_MISSING'    // enabled flag on but config incomplete/invalid
  |'INVALID_INPUT'
  |'TIMEOUT'
  |'NETWORK'
  |'HTTP_ERROR'        // gateway answered non-2xx
  |'INVALID_RESPONSE'  // unparseable / missing fields
  |'MISMATCH';         // response does not match the request (amount/order/...)

export class PaymentProviderError extends Error{
  code:PaymentProviderErrorCode;
  status?:number;      // gateway HTTP status when known
  retryable:boolean;
  constructor(code:PaymentProviderErrorCode,message:string,
    opts:{status?:number;retryable?:boolean}={}){
    super(message);
    this.name='PaymentProviderError';
    this.code=code;
    this.status=opts.status;
    this.retryable=opts.retryable??(code==='TIMEOUT'||code==='NETWORK'||
      (code==='HTTP_ERROR'&&(opts.status??0)>=500));
  }
}

export interface PaymentProvider{
  readonly name:PaymentProviderName;
  isEnabled():boolean;
  createPayment(input:CreatePaymentInput):Promise<CreatePaymentResult>;
}

// Integer paise -> "123.45" wire string. Throws on non-integer/non-positive.
export function paiseToAmountString(amountPaise:number):string{
  if(!Number.isInteger(amountPaise)||amountPaise<=0)
    throw new PaymentProviderError('INVALID_INPUT',
      'amountPaise must be a positive integer');
  return (amountPaise/100).toFixed(2);
}
