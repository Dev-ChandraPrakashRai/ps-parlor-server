import {describe,it,expect} from 'vitest';
import {jadupePaymentConfirmed,mergeGatewayConfig,gatewayReady,encryptGatewaySecret,publicGateway} from '../src/services/gateway.service';
const err=(s:number,c:string,m:string)=>Object.assign(new Error(m),{status:s,code:c});
describe('jadupe status decision (no webhook signature in docs)',()=>{
  it('success + exact amount + txn match = confirm',()=>{
    expect(jadupePaymentConfirmed({id:123,status:'success',amount:'1.00'},100,'123')).toBe(true);
    expect(jadupePaymentConfirmed({status:'completed',amount:'70.00',query_url:'upi://pay?pa=x@y&tr=999'},7000,'999')).toBe(true);
  });
  it('ongoing/failed kabhi confirm nahi',()=>{
    expect(jadupePaymentConfirmed({id:123,status:'ongoing',amount:'1.00'},100,'123')).toBe(false);
    expect(jadupePaymentConfirmed({id:123,status:'failed',amount:'1.00'},100,'123')).toBe(false);
  });
  it('amount mismatch ya txn mismatch = no confirm',()=>{
    expect(jadupePaymentConfirmed({id:123,status:'success',amount:'2.00'},100,'123')).toBe(false);
    expect(jadupePaymentConfirmed({id:124,status:'success',amount:'1.00'},100,'123')).toBe(false);
  });
  it('config: jadupe secret-only ready, public me secret nahi',()=>{
    const next=mergeGatewayConfig({},{gatewayProvider:'jadupe',gatewayMode:'live',gatewaySecret:'tok-test',gatewayEnabled:true},err);
    expect(gatewayReady(next)).toBe(true);
    const pub=publicGateway({paymentConfig:next});
    expect(pub).toEqual({enabled:true,provider:'jadupe',mode:'live',keyId:''});
    expect(JSON.stringify(pub)).not.toContain('tok-test');
  });
});

import {specStateOf} from '../src/services/gateway.service';
describe('NOVYX PAY V3.0 state machine mapping',()=>{
  it('attempt status -> spec state',()=>{
    expect(specStateOf(null)).toBe('CREATED');
    expect(specStateOf({status:'awaiting_payment'})).toBe('AWAITING_PAYMENT');
    expect(specStateOf({status:'awaiting_payment',gatewayOrderId:'t1'})).toBe('PAYMENT_INITIATED');
    expect(specStateOf({status:'verification_pending'})).toBe('VERIFICATION_PENDING');
    expect(specStateOf({status:'verified'})).toBe('VERIFIED');
    expect(specStateOf({status:'rejected'})).toBe('FAILED');
    expect(specStateOf({status:'expired'})).toBe('EXPIRED');
    expect(specStateOf({status:'reconciliation_required'})).toBe('RECONCILIATION_REQUIRED');
    expect(specStateOf({status:'refunded'})).toBe('REFUNDED');
  });
  it('booking paid = VERIFIED, specStatus terminal states jeet-te hain',()=>{
    expect(specStateOf({status:'awaiting_payment'},{paymentStatus:'paid'})).toBe('VERIFIED');
    expect(specStateOf({status:'awaiting_payment',specStatus:'RECONCILIATION_REQUIRED'},{paymentStatus:'failed'}))
      .toBe('RECONCILIATION_REQUIRED');
  });
  it('forged/unknown webhook kabhi confirm nahi: success shabd hi kaafi nahi',()=>{
    // Webhook body me success likha ho tab bhi confirm sirf status API ke
    // response se hota hai — amount/txn match bina false.
    expect(jadupePaymentConfirmed({status:'success',amount:'11.00'},1100,'')).toBe(true); // ids na ho to amount hi gate
    expect(jadupePaymentConfirmed({id:'attacker',status:'success',amount:'11.00'},1100,'real-txn')).toBe(false);
    expect(jadupePaymentConfirmed(null,1100,'real-txn')).toBe(false);
    expect(jadupePaymentConfirmed({id:'real-txn',status:'success',amount:'1.00'},1100,'real-txn')).toBe(false);
  });
});
