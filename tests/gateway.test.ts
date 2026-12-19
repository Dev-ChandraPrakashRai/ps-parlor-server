import {describe,it,expect} from 'vitest';
import crypto from 'crypto';
import {encryptGatewaySecret,decryptGatewaySecret,maskId,publicGatewayConfig,gatewayReady,
  mergeGatewayConfig,razorpayOrderPayload,paytmOrderPayload,
  verifyRazorpaySignature,paytmChecksum,verifyPaytmChecksum} from '../src/services/gateway.service';

const err=(s:number,c:string,m:string)=>Object.assign(new Error(m),{status:s,code:c});

describe('gateway config (optional, band default)',()=>{
  it('secret encrypt/decrypt roundtrip, plain kabhi store nahi',()=>{
    const enc=encryptGatewaySecret('sk_test_secret123');
    expect(enc).not.toContain('sk_test_secret123');
    expect(decryptGatewaySecret(enc)).toBe('sk_test_secret123');
  });
  it('public view masked, secret/enc leak nahi',()=>{
    const v=publicGatewayConfig({gatewayProvider:'razorpay',gatewayEnabled:true,gatewayMode:'live',
      gatewayMerchantId:'mid123',gatewayKeyId:'rzp_live_ABCD1234',gatewaySecretEnc:'v1.x.y.z'});
    expect(v.gatewayKeyIdMasked).toBe('••••1234');
    expect(v.gatewayHasSecret).toBe(true);
    expect(JSON.stringify(v)).not.toContain('v1.x.y.z');
    expect(maskId('ab')).toBe('••••');
  });
  it('enable sirf keys complete hone par',()=>{
    expect(()=>mergeGatewayConfig({},{gatewayEnabled:true},err)).toThrow(/teeno chahiye/);
    const next=mergeGatewayConfig({},{gatewayProvider:'paytm',gatewayMerchantId:'MID1',
      gatewaySecret:'merchantkey123456',gatewayEnabled:true},err);
    expect(gatewayReady(next)).toBe(true);
    expect(next.gatewaySecretEnc).not.toContain('merchantkey123456');
    // blank secret = purana rahega
    const again=mergeGatewayConfig(next,{gatewayMode:'live'},err);
    expect(again.gatewaySecretEnc).toBe(next.gatewaySecretEnc);
    // CLEAR = secret hatao + band
    const cleared=mergeGatewayConfig(next,{gatewaySecret:'CLEAR'},err);
    expect(cleared.gatewaySecretEnc).toBeUndefined();
    expect(cleared.gatewayEnabled).toBe(false);
  });
  it('order payloads amount paise authoritative',()=>{
    expect(razorpayOrderPayload({amountPaise:100,bookingCode:'PSB1',attemptId:'att1'}))
      .toMatchObject({amount:100,currency:'INR',receipt:'PSB1'});
    const p=paytmOrderPayload({merchantId:'MID1',amountPaise:150,bookingCode:'PSB1',attemptId:'abcdef123456',mode:'test'});
    expect(p.body.txnAmount).toEqual({value:'1.50',currency:'INR'});
    expect(p.body.websiteName).toBe('WEBSTAGING');
  });
});

describe('webhook signature verify (mock)',()=>{
  it('razorpay HMAC sahi/galat',()=>{
    const raw=Buffer.from(JSON.stringify({event:'payment.captured'}));
    const sig=crypto.createHmac('sha256','whsec').update(raw).digest('hex');
    expect(verifyRazorpaySignature(raw,sig,'whsec')).toBe(true);
    expect(verifyRazorpaySignature(raw,sig,'galat')).toBe(false);
    expect(verifyRazorpaySignature(raw,'','whsec')).toBe(false);
  });
  it('paytm checksum roundtrip + tamper reject',()=>{
    const params={ORDERID:'PSB1-abc',TXNAMOUNT:'1.00',STATUS:'TXN_SUCCESS',TXNID:'123'};
    const sum=paytmChecksum(params,'merchantkey123456','ab12');
    expect(verifyPaytmChecksum(params,sum,'merchantkey123456')).toBe(true);
    expect(verifyPaytmChecksum({...params,TXNAMOUNT:'100.00'},sum,'merchantkey123456')).toBe(false);
    expect(verifyPaytmChecksum(params,sum,'dusrikey12345678')).toBe(false);
  });
});

import {verifyRazorpayCheckout,publicRazorpay} from '../src/services/gateway.service';
describe('razorpay checkout',()=>{
  it('checkout signature order|payment HMAC',()=>{
    const sig=crypto.createHmac('sha256','sec').update('order_1|pay_1').digest('hex');
    expect(verifyRazorpayCheckout('order_1','pay_1',sig,'sec')).toBe(true);
    expect(verifyRazorpayCheckout('order_1','pay_2',sig,'sec')).toBe(false);
  });
  it('webhook secret encrypted merge, public me sirf flag',()=>{
    const next=mergeGatewayConfig({},{gatewayProvider:'razorpay',gatewayKeyId:'rzp_test_x',gatewaySecret:'s3cret',gatewayWebhookSecret:'whsec123',gatewayEnabled:true},err);
    expect(next.gatewayWebhookSecretEnc).not.toContain('whsec123');
    const v=publicGatewayConfig(next); expect(v.gatewayHasWebhookSecret).toBe(true);
    expect(JSON.stringify(v)).not.toContain('whsec123');
    // 2026-12-19 policy: test mode customer ko enabled nahi dikhta.
    expect(publicRazorpay({paymentConfig:next})).toMatchObject({enabled:false,mode:'test'});
  });
});
