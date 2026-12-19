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
