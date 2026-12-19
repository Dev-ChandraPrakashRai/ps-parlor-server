"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const crypto_1 = __importDefault(require("crypto"));
const gateway_service_1 = require("../src/services/gateway.service");
const err = (s, c, m) => Object.assign(new Error(m), { status: s, code: c });
(0, vitest_1.describe)('gateway config (optional, band default)', () => {
    (0, vitest_1.it)('secret encrypt/decrypt roundtrip, plain kabhi store nahi', () => {
        const enc = (0, gateway_service_1.encryptGatewaySecret)('sk_test_secret123');
        (0, vitest_1.expect)(enc).not.toContain('sk_test_secret123');
        (0, vitest_1.expect)((0, gateway_service_1.decryptGatewaySecret)(enc)).toBe('sk_test_secret123');
    });
    (0, vitest_1.it)('public view masked, secret/enc leak nahi', () => {
        const v = (0, gateway_service_1.publicGatewayConfig)({ gatewayProvider: 'razorpay', gatewayEnabled: true, gatewayMode: 'live',
            gatewayMerchantId: 'mid123', gatewayKeyId: 'rzp_live_ABCD1234', gatewaySecretEnc: 'v1.x.y.z' });
        (0, vitest_1.expect)(v.gatewayKeyIdMasked).toBe('••••1234');
        (0, vitest_1.expect)(v.gatewayHasSecret).toBe(true);
        (0, vitest_1.expect)(JSON.stringify(v)).not.toContain('v1.x.y.z');
        (0, vitest_1.expect)((0, gateway_service_1.maskId)('ab')).toBe('••••');
    });
    (0, vitest_1.it)('enable sirf keys complete hone par', () => {
        (0, vitest_1.expect)(() => (0, gateway_service_1.mergeGatewayConfig)({}, { gatewayEnabled: true }, err)).toThrow(/teeno chahiye/);
        const next = (0, gateway_service_1.mergeGatewayConfig)({}, { gatewayProvider: 'paytm', gatewayMerchantId: 'MID1',
            gatewaySecret: 'merchantkey123456', gatewayEnabled: true }, err);
        (0, vitest_1.expect)((0, gateway_service_1.gatewayReady)(next)).toBe(true);
        (0, vitest_1.expect)(next.gatewaySecretEnc).not.toContain('merchantkey123456');
        // blank secret = purana rahega
        const again = (0, gateway_service_1.mergeGatewayConfig)(next, { gatewayMode: 'live' }, err);
        (0, vitest_1.expect)(again.gatewaySecretEnc).toBe(next.gatewaySecretEnc);
        // CLEAR = secret hatao + band
        const cleared = (0, gateway_service_1.mergeGatewayConfig)(next, { gatewaySecret: 'CLEAR' }, err);
        (0, vitest_1.expect)(cleared.gatewaySecretEnc).toBeUndefined();
        (0, vitest_1.expect)(cleared.gatewayEnabled).toBe(false);
    });
    (0, vitest_1.it)('order payloads amount paise authoritative', () => {
        (0, vitest_1.expect)((0, gateway_service_1.razorpayOrderPayload)({ amountPaise: 100, bookingCode: 'PSB1', attemptId: 'att1' }))
            .toMatchObject({ amount: 100, currency: 'INR', receipt: 'PSB1' });
        const p = (0, gateway_service_1.paytmOrderPayload)({ merchantId: 'MID1', amountPaise: 150, bookingCode: 'PSB1', attemptId: 'abcdef123456', mode: 'test' });
        (0, vitest_1.expect)(p.body.txnAmount).toEqual({ value: '1.50', currency: 'INR' });
        (0, vitest_1.expect)(p.body.websiteName).toBe('WEBSTAGING');
    });
});
(0, vitest_1.describe)('webhook signature verify (mock)', () => {
    (0, vitest_1.it)('razorpay HMAC sahi/galat', () => {
        const raw = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
        const sig = crypto_1.default.createHmac('sha256', 'whsec').update(raw).digest('hex');
        (0, vitest_1.expect)((0, gateway_service_1.verifyRazorpaySignature)(raw, sig, 'whsec')).toBe(true);
        (0, vitest_1.expect)((0, gateway_service_1.verifyRazorpaySignature)(raw, sig, 'galat')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.verifyRazorpaySignature)(raw, '', 'whsec')).toBe(false);
    });
    (0, vitest_1.it)('paytm checksum roundtrip + tamper reject', () => {
        const params = { ORDERID: 'PSB1-abc', TXNAMOUNT: '1.00', STATUS: 'TXN_SUCCESS', TXNID: '123' };
        const sum = (0, gateway_service_1.paytmChecksum)(params, 'merchantkey123456', 'ab12');
        (0, vitest_1.expect)((0, gateway_service_1.verifyPaytmChecksum)(params, sum, 'merchantkey123456')).toBe(true);
        (0, vitest_1.expect)((0, gateway_service_1.verifyPaytmChecksum)({ ...params, TXNAMOUNT: '100.00' }, sum, 'merchantkey123456')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.verifyPaytmChecksum)(params, sum, 'dusrikey12345678')).toBe(false);
    });
});
const gateway_service_2 = require("../src/services/gateway.service");
(0, vitest_1.describe)('razorpay checkout', () => {
    (0, vitest_1.it)('checkout signature order|payment HMAC', () => {
        const sig = crypto_1.default.createHmac('sha256', 'sec').update('order_1|pay_1').digest('hex');
        (0, vitest_1.expect)((0, gateway_service_2.verifyRazorpayCheckout)('order_1', 'pay_1', sig, 'sec')).toBe(true);
        (0, vitest_1.expect)((0, gateway_service_2.verifyRazorpayCheckout)('order_1', 'pay_2', sig, 'sec')).toBe(false);
    });
    (0, vitest_1.it)('webhook secret encrypted merge, public me sirf flag', () => {
        const next = (0, gateway_service_1.mergeGatewayConfig)({}, { gatewayProvider: 'razorpay', gatewayKeyId: 'rzp_test_x', gatewaySecret: 's3cret', gatewayWebhookSecret: 'whsec123', gatewayEnabled: true }, err);
        (0, vitest_1.expect)(next.gatewayWebhookSecretEnc).not.toContain('whsec123');
        const v = (0, gateway_service_1.publicGatewayConfig)(next);
        (0, vitest_1.expect)(v.gatewayHasWebhookSecret).toBe(true);
        (0, vitest_1.expect)(JSON.stringify(v)).not.toContain('whsec123');
        // 2026-12-19 policy: test mode customer ko enabled nahi dikhta.
        (0, vitest_1.expect)((0, gateway_service_2.publicRazorpay)({ paymentConfig: next })).toMatchObject({ enabled: false, mode: 'test' });
    });
});
