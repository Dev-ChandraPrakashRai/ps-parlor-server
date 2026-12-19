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
