"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const gateway_service_1 = require("../src/services/gateway.service");
const err = (s, c, m) => Object.assign(new Error(m), { status: s, code: c });
(0, vitest_1.describe)('jadupe status decision (no webhook signature in docs)', () => {
    (0, vitest_1.it)('success + exact amount + txn match = confirm', () => {
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 123, status: 'success', amount: '1.00' }, 100, '123')).toBe(true);
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ status: 'completed', amount: '70.00', query_url: 'upi://pay?pa=x@y&tr=999' }, 7000, '999')).toBe(true);
    });
    (0, vitest_1.it)('ongoing/failed kabhi confirm nahi', () => {
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 123, status: 'ongoing', amount: '1.00' }, 100, '123')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 123, status: 'failed', amount: '1.00' }, 100, '123')).toBe(false);
    });
    (0, vitest_1.it)('amount mismatch ya txn mismatch = no confirm', () => {
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 123, status: 'success', amount: '2.00' }, 100, '123')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 124, status: 'success', amount: '1.00' }, 100, '123')).toBe(false);
    });
    (0, vitest_1.it)('config: jadupe secret-only ready, public me secret nahi', () => {
        const next = (0, gateway_service_1.mergeGatewayConfig)({}, { gatewayProvider: 'jadupe', gatewayMode: 'live', gatewaySecret: 'tok-test', gatewayEnabled: true }, err);
        (0, vitest_1.expect)((0, gateway_service_1.gatewayReady)(next)).toBe(true);
        const pub = (0, gateway_service_1.publicGateway)({ paymentConfig: next });
        (0, vitest_1.expect)(pub).toEqual({ enabled: true, provider: 'jadupe', mode: 'live', keyId: '' });
        (0, vitest_1.expect)(JSON.stringify(pub)).not.toContain('tok-test');
    });
});
const gateway_service_2 = require("../src/services/gateway.service");
(0, vitest_1.describe)('NOVYX PAY V3.0 state machine mapping', () => {
    (0, vitest_1.it)('attempt status -> spec state', () => {
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)(null)).toBe('CREATED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'awaiting_payment' })).toBe('AWAITING_PAYMENT');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'awaiting_payment', gatewayOrderId: 't1' })).toBe('PAYMENT_INITIATED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'verification_pending' })).toBe('VERIFICATION_PENDING');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'verified' })).toBe('VERIFIED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'rejected' })).toBe('FAILED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'expired' })).toBe('EXPIRED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'reconciliation_required' })).toBe('RECONCILIATION_REQUIRED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'refunded' })).toBe('REFUNDED');
    });
    (0, vitest_1.it)('booking paid = VERIFIED, specStatus terminal states jeet-te hain', () => {
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'awaiting_payment' }, { paymentStatus: 'paid' })).toBe('VERIFIED');
        (0, vitest_1.expect)((0, gateway_service_2.specStateOf)({ status: 'awaiting_payment', specStatus: 'RECONCILIATION_REQUIRED' }, { paymentStatus: 'failed' }))
            .toBe('RECONCILIATION_REQUIRED');
    });
    (0, vitest_1.it)('forged/unknown webhook kabhi confirm nahi: success shabd hi kaafi nahi', () => {
        // Webhook body me success likha ho tab bhi confirm sirf status API ke
        // response se hota hai — amount/txn match bina false.
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ status: 'success', amount: '11.00' }, 1100, '')).toBe(true); // ids na ho to amount hi gate
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 'attacker', status: 'success', amount: '11.00' }, 1100, 'real-txn')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)(null, 1100, 'real-txn')).toBe(false);
        (0, vitest_1.expect)((0, gateway_service_1.jadupePaymentConfirmed)({ id: 'real-txn', status: 'success', amount: '1.00' }, 1100, 'real-txn')).toBe(false);
    });
});
