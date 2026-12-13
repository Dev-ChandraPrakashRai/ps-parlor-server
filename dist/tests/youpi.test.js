"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const crypto_1 = __importDefault(require("crypto"));
const env_1 = require("../src/config/env");
const payment_provider_interface_1 = require("../src/services/providers/payment-provider.interface");
const manual_upi_adapter_1 = require("../src/services/providers/manual-upi.adapter");
const youpi_adapter_1 = require("../src/services/providers/youpi.adapter");
const payment_lifecycle_1 = require("../src/services/providers/payment-lifecycle");
const payment_matching_1 = require("../src/services/payment-matching");
const youpi_webhook_service_1 = require("../src/services/youpi-webhook.service");
const payment_service_1 = require("../src/services/payment.service");
const models_1 = require("../src/models");
const input = { attemptId: 'attempt-123', bookingId: 'booking-9', bookingCode: 'PSB9',
    amountPaise: 48000, currency: 'INR', method: 'MANUAL_UPI' };
const okResponse = (over = {}) => ({ ok: true, status: 201, json: async () => ({
        paymentId: 'pay_1', orderId: 'attempt-123', amount: '480.00', amountPaise: '48000',
        currency: 'INR', status: 'INITIATED',
        checkoutUrl: 'https://pay.example.com/checkout/pay_1', ...over
    }) });
const adapterWith = (fetchFn, over = {}) => new youpi_adapter_1.YouPiAdapter({
    enabled: true, apiUrl: 'https://gateway.example.com', merchantId: 'merch-1',
    apiKey: 'api-key-xyz', returnOrigin: 'https://novyx.example.com',
    fetchFn, ...over
});
(0, vitest_1.describe)('parsePaymentEnv (defaults manual/off)', () => {
    (0, vitest_1.it)('defaults: manual, observer off, YouPI disabled, return origin = SITE_URL', () => {
        const e = (0, env_1.parsePaymentEnv)({ SITE_URL: 'https://site.example.com' });
        (0, vitest_1.expect)(e).toMatchObject({ paymentMode: 'manual', paymentObserverEnabled: false,
            youpiEnabled: false, youpiEnabledFlag: false, youpiConfigured: false,
            paymentReturnOrigin: 'https://site.example.com' });
    });
    (0, vitest_1.it)('YouPI enabled only with flag + all four settings', () => {
        const full = { YOUPI_ENABLED: 'true', YOUPI_API_URL: 'https://gw.example.com/',
            YOUPI_MERCHANT_ID: 'm1', YOUPI_API_KEY: 'k', YOUPI_WEBHOOK_SECRET: 's' };
        (0, vitest_1.expect)((0, env_1.parsePaymentEnv)(full).youpiEnabled).toBe(true);
        (0, vitest_1.expect)((0, env_1.parsePaymentEnv)(full).youpiApiUrl).toBe('https://gw.example.com');
        for (const k of Object.keys(full)) {
            const partial = { ...full };
            delete partial[k];
            (0, vitest_1.expect)((0, env_1.parsePaymentEnv)(partial).youpiEnabled).toBe(false);
        }
        (0, vitest_1.expect)((0, env_1.parsePaymentEnv)({ ...full, YOUPI_ENABLED: 'false' }).youpiEnabled).toBe(false);
        (0, vitest_1.expect)((0, env_1.parsePaymentEnv)({ ...full, PAYMENT_MODE: 'youpi' }).paymentMode).toBe('youpi');
    });
});
(0, vitest_1.describe)('YouPiAdapter.createPayment (mock fetch)', () => {
    (0, vitest_1.it)('forwards MANUAL_UPI, headers, amount string, env returnUrl, metadata', async () => {
        const fetchFn = vitest_1.vi.fn(async () => okResponse());
        const r = await adapterWith(fetchFn).createPayment(input);
        (0, vitest_1.expect)(r).toMatchObject({ provider: 'youpi', gatewayPaymentId: 'pay_1',
            gatewayOrderId: 'attempt-123', gatewayStatus: 'INITIATED', amountPaise: 48000 });
        const [url, init] = fetchFn.mock.calls[0];
        (0, vitest_1.expect)(url).toBe('https://gateway.example.com/api/v1/payments');
        (0, vitest_1.expect)(init.method).toBe('POST');
        (0, vitest_1.expect)(init.headers).toMatchObject({ 'X-Merchant-Id': 'merch-1',
            'X-Merchant-Key': 'api-key-xyz', 'Idempotency-Key': 'attempt-123' });
        const body = JSON.parse(init.body);
        (0, vitest_1.expect)(body).toEqual({ orderId: 'attempt-123', amount: '480.00', currency: 'INR',
            method: 'MANUAL_UPI', returnUrl: 'https://novyx.example.com/',
            metadata: { bookingId: 'booking-9', attemptId: 'attempt-123', bookingCode: 'PSB9' } });
        // Webhook secret is never a credential: no such header/value anywhere.
        (0, vitest_1.expect)(JSON.stringify(init)).not.toContain('webhook');
    });
    (0, vitest_1.it)('disabled adapter throws DISABLED and makes no network call', async () => {
        const fetchFn = vitest_1.vi.fn(async () => okResponse());
        const a = adapterWith(fetchFn, { enabled: false });
        (0, vitest_1.expect)(a.isEnabled()).toBe(false);
        await (0, vitest_1.expect)(a.createPayment(input)).rejects.toMatchObject({ code: 'DISABLED' });
        (0, vitest_1.expect)(fetchFn).not.toHaveBeenCalled();
        const noKey = adapterWith(fetchFn, { apiKey: '' });
        await (0, vitest_1.expect)(noKey.createPayment(input)).rejects.toMatchObject({ code: 'DISABLED' });
    });
    (0, vitest_1.it)('rejects response mismatches: order/amount/currency/status/checkoutUrl', async () => {
        const cases = [
            [{ orderId: 'other' }, 'MISMATCH'], [{ amount: '479.00' }, 'MISMATCH'],
            [{ amount: 480 }, 'MISMATCH'], [{ amountPaise: '47900' }, 'MISMATCH'],
            [{ currency: 'USD' }, 'MISMATCH'], [{ status: 'PAID_LOL' }, 'INVALID_RESPONSE'],
            [{ paymentId: '' }, 'INVALID_RESPONSE'],
            [{ checkoutUrl: 'http://evil.example.com/x' }, 'MISMATCH'],
            [{ checkoutUrl: 'javascript:alert(1)' }, 'MISMATCH'],
            [{ checkoutUrl: 'https://user:pass@pay.example.com/x' }, 'MISMATCH'],
        ];
        for (const [over, code] of cases)
            await (0, vitest_1.expect)(adapterWith(vitest_1.vi.fn(async () => okResponse(over))).createPayment(input))
                .rejects.toMatchObject({ code });
        // https checkout on any host + http on the configured gateway origin pass.
        await (0, vitest_1.expect)(adapterWith(vitest_1.vi.fn(async () => okResponse({ checkoutUrl: 'https://gateway.example.com/checkout/pay_1' }))).createPayment(input))
            .resolves.toMatchObject({ gatewayPaymentId: 'pay_1' });
    });
    (0, vitest_1.it)('typed errors: HTTP, timeout, network, bad amount', async () => {
        const http = adapterWith(vitest_1.vi.fn(async () => ({ ok: false, status: 503,
            json: async () => ({ code: 'OBSERVERS_UNHEALTHY' }) })));
        await (0, vitest_1.expect)(http.createPayment(input)).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 503, retryable: true });
        const slow = adapterWith(vitest_1.vi.fn((_u, init) => new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () => {
                const e = new Error('aborted');
                e.name = 'AbortError';
                rej(e);
            });
        })), { timeoutMs: 10 });
        await (0, vitest_1.expect)(slow.createPayment(input)).rejects.toMatchObject({ code: 'TIMEOUT' });
        const down = adapterWith(vitest_1.vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
        await (0, vitest_1.expect)(down.createPayment(input)).rejects.toMatchObject({ code: 'NETWORK' });
        await (0, vitest_1.expect)(adapterWith(vitest_1.vi.fn(async () => okResponse()))
            .createPayment({ ...input, amountPaise: 10.5 }))
            .rejects.toBeInstanceOf(payment_provider_interface_1.PaymentProviderError);
    });
    (0, vitest_1.it)('manual adapter: enabled, no gateway ids, validates input', async () => {
        const m = new manual_upi_adapter_1.ManualUpiAdapter();
        (0, vitest_1.expect)(m.isEnabled()).toBe(true);
        await (0, vitest_1.expect)(m.createPayment(input)).resolves.toMatchObject({ provider: 'manual_upi', gatewayStatus: 'MANUAL', amountPaise: 48000 });
        await (0, vitest_1.expect)(m.createPayment({ ...input, amountPaise: 0 }))
            .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });
});
(0, vitest_1.describe)('attachGatewayToAttempt (creation hook)', () => {
    const booking = { _id: 'booking-9', code: 'PSB9' };
    const fakeAttempt = () => ({ _id: 'attempt-123', amountPaise: 48000,
        paymentProvider: 'manual_upi', save: vitest_1.vi.fn(async () => { }) });
    (0, vitest_1.it)('stores gateway ids on success', async () => {
        const a = fakeAttempt();
        const r = await (0, payment_service_1.attachGatewayToAttempt)(a, booking, adapterWith(vitest_1.vi.fn(async () => okResponse())));
        (0, vitest_1.expect)(r.attached).toBe(true);
        (0, vitest_1.expect)(a).toMatchObject({ paymentProvider: 'youpi', merchantId: 'merch-1',
            gatewayPaymentId: 'pay_1', gatewayOrderId: 'attempt-123',
            gatewayStatus: 'INITIATED', currency: 'INR', paymentMethod: 'MANUAL_UPI',
            idempotencyKey: 'attempt-123' });
        (0, vitest_1.expect)(a.gatewayCheckoutUrl).toContain('https://pay.example.com/');
    });
    (0, vitest_1.it)('gateway failure keeps attempt manual + records failureReason', async () => {
        const a = fakeAttempt();
        const r = await (0, payment_service_1.attachGatewayToAttempt)(a, booking, adapterWith(vitest_1.vi.fn(async () => { throw new Error('down'); })));
        (0, vitest_1.expect)(r.attached).toBe(false);
        (0, vitest_1.expect)(a.paymentProvider).toBe('manual_upi');
        (0, vitest_1.expect)(a.gatewayPaymentId).toBeUndefined();
        (0, vitest_1.expect)(a.failureReason).toContain('YOUPI_NETWORK');
    });
    (0, vitest_1.it)('disabled/manual provider is a no-op', async () => {
        const a = fakeAttempt();
        const r = await (0, payment_service_1.attachGatewayToAttempt)(a, booking, new manual_upi_adapter_1.ManualUpiAdapter());
        (0, vitest_1.expect)(r).toMatchObject({ attached: false, provider: 'manual_upi' });
        (0, vitest_1.expect)(a.save).not.toHaveBeenCalled();
    });
});
// ── webhook ─────────────────────────────────────────────────────────────────
const SECRET = 'whsec-test';
const NOW = 1_800_000_000_000;
function signed(payload, opts = {}) {
    const body = JSON.stringify(payload);
    const ts = String(opts.ts ?? NOW);
    const secret = opts.secret ?? SECRET;
    const h = (data) => 'sha256=' + crypto_1.default.createHmac('sha256', secret)
        .update(data, 'utf8').digest('hex');
    const headers = { 'x-gateway-event': payload.event,
        'x-gateway-delivery-id': payload.deliveryId, 'x-gateway-timestamp': ts,
        ...(opts.headers || {}) };
    if (opts.v2 !== false)
        headers['x-gateway-signature-v2'] = h(`${ts}.${body}`);
    if (opts.v1)
        headers['x-gateway-signature'] = h(body);
    return { body, headers };
}
const whPayload = (over = {}) => ({ event: 'OBSERVED_SUCCESS', deliveryId: 'del-1',
    timestamp: NOW, paymentId: 'pay_1', orderId: 'attempt-123', attemptId: 'attempt-123',
    amount: '480.00', amountPaise: 48000, currency: 'INR', method: 'MANUAL_UPI',
    utr: 'UTR123456', verificationTag: 'OBSERVED', verificationLevel: 1,
    metadata: { bookingId: 'booking-9', attemptId: 'attempt-123' },
    settlementState: 'NOT_RECONCILED', ...over });
function fakeDeps(attemptOver = {}) {
    const events = new Map();
    const attempt = { _id: 'attempt-123', bookingId: 'booking-9', amountPaise: 48000,
        currency: 'INR', status: 'awaiting_payment', merchantId: 'merch-1',
        gatewayPaymentId: 'pay_1', gatewayOrderId: 'attempt-123',
        paymentProvider: 'youpi', save: vitest_1.vi.fn(async () => { }), ...attemptOver };
    const deps = {
        config: { enabled: true, merchantId: 'merch-1', webhookSecret: SECRET },
        now: () => NOW,
        findEvent: async (id) => events.get(id) || null,
        createEvent: async (doc) => {
            const e = { ...doc, save: vitest_1.vi.fn(async () => { }) };
            events.set(doc.deliveryId, e);
            return e;
        },
        saveEvent: async () => { },
        findAttempt: async () => attempt,
        saveAttempt: async () => { },
    };
    return { deps, events, attempt };
}
(0, vitest_1.describe)('verifyYouPiSignature', () => {
    (0, vitest_1.it)('V2 timestamp-bound preferred; V1 fallback only without V2', () => {
        const p = whPayload();
        const v2 = signed(p);
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(v2.body, v2.headers, SECRET, NOW))
            .toMatchObject({ ok: true, version: 'v2' });
        const v1 = signed(p, { v2: false, v1: true });
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(v1.body, v1.headers, SECRET, NOW))
            .toMatchObject({ ok: true, version: 'v1' });
        // Bad V2 must NOT downgrade to a valid V1.
        const both = signed(p, { v1: true });
        both.headers['x-gateway-signature-v2'] = 'sha256=' + '0'.repeat(64);
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(both.body, both.headers, SECRET, NOW).ok).toBe(false);
        // Wrong secret / tampered body / stale + future timestamps.
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(v2.body, v2.headers, 'wrong', NOW).ok).toBe(false);
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(v2.body + ' ', v2.headers, SECRET, NOW).ok).toBe(false);
        const stale = signed({ ...p, timestamp: NOW - 3 * 3600 * 1000 }, { ts: NOW - 3 * 3600 * 1000 });
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(stale.body, stale.headers, SECRET, NOW).ok).toBe(false);
        const future = signed({ ...p, timestamp: NOW + 3600 * 1000 }, { ts: NOW + 3600 * 1000 });
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(future.body, future.headers, SECRET, NOW).ok).toBe(false);
        // Retry inside tolerance (original timestamp ~1h old) still verifies.
        const retry = signed({ ...p, timestamp: NOW - 3600 * 1000 }, { ts: NOW - 3600 * 1000 });
        (0, vitest_1.expect)((0, youpi_webhook_service_1.verifyYouPiSignature)(retry.body, retry.headers, SECRET, NOW).ok).toBe(true);
    });
});
(0, vitest_1.describe)('processYouPiWebhook', () => {
    (0, vitest_1.it)('503 when disabled, 401 on bad signature', async () => {
        const { deps } = fakeDeps();
        const { body, headers } = signed(whPayload());
        const off = await (0, youpi_webhook_service_1.processYouPiWebhook)(body, headers, { ...deps, config: { enabled: false, merchantId: 'merch-1', webhookSecret: SECRET } });
        (0, vitest_1.expect)(off.statusCode).toBe(503);
        const bad = await (0, youpi_webhook_service_1.processYouPiWebhook)(body, { ...headers, 'x-gateway-signature-v2': 'sha256=' + 'f'.repeat(64) }, deps);
        (0, vitest_1.expect)(bad.statusCode).toBe(401);
    });
    (0, vitest_1.it)('OBSERVED_SUCCESS attaches evidence, verification_pending, never paid', async () => {
        const { deps, attempt, events } = fakeDeps();
        const { body, headers } = signed(whPayload());
        const r = await (0, youpi_webhook_service_1.processYouPiWebhook)(body, headers, deps);
        (0, vitest_1.expect)(r.statusCode).toBe(200);
        (0, vitest_1.expect)(r.body).toMatchObject({ received: true, duplicate: false,
            attemptStatus: 'verification_pending', verificationStatus: 'evidence_observed',
            bookingPaid: false });
        (0, vitest_1.expect)(attempt.gatewayStatus).toBe('OBSERVED_SUCCESS');
        (0, vitest_1.expect)(attempt.transactionReference).toBe('UTR123456');
        (0, vitest_1.expect)(attempt.gatewayEvidence.utr).toBe('UTR123456');
        (0, vitest_1.expect)(events.get('del-1')).toMatchObject({ status: 'processed' });
        (0, vitest_1.expect)(events.get('del-1').processedAt).toBeInstanceOf(Date);
    });
    (0, vitest_1.it)('duplicate delivery acked without reprocessing; hash conflict 409', async () => {
        const { deps, attempt } = fakeDeps();
        const first = signed(whPayload());
        await (0, youpi_webhook_service_1.processYouPiWebhook)(first.body, first.headers, deps);
        attempt.status = 'verified'; // prove duplicate does not touch attempt again
        const dup = await (0, youpi_webhook_service_1.processYouPiWebhook)(first.body, first.headers, deps);
        (0, vitest_1.expect)(dup).toMatchObject({ statusCode: 200, body: { duplicate: true } });
        (0, vitest_1.expect)(attempt.status).toBe('verified');
        const tampered = signed(whPayload({ amount: '1.00', amountPaise: 100 }));
        const conflict = await (0, youpi_webhook_service_1.processYouPiWebhook)(tampered.body, tampered.headers, deps);
        (0, vitest_1.expect)(conflict.statusCode).toBe(409);
    });
    (0, vitest_1.it)('MANUAL_REVIEW -> verification_pending + reconciliation; SUCCESS != paid', async () => {
        const a = fakeDeps();
        const mr = signed(whPayload({ event: 'MANUAL_REVIEW', deliveryId: 'del-mr' }));
        const r1 = await (0, youpi_webhook_service_1.processYouPiWebhook)(mr.body, mr.headers, a.deps);
        (0, vitest_1.expect)(r1.body).toMatchObject({ attemptStatus: 'verification_pending',
            verificationStatus: 'verification_pending',
            reconciliationStatus: 'required', bookingPaid: false });
        const b = fakeDeps();
        const su = signed(whPayload({ event: 'SUCCESS', deliveryId: 'del-su' }));
        const r2 = await (0, youpi_webhook_service_1.processYouPiWebhook)(su.body, su.headers, b.deps);
        (0, vitest_1.expect)(r2.body).toMatchObject({ attemptStatus: 'verification_pending',
            bookingPaid: false });
        (0, vitest_1.expect)(b.attempt.status).not.toBe('verified');
    });
    (0, vitest_1.it)('rejects unknown event, merchant/amount/method mismatch, unknown attempt', async () => {
        const { deps } = fakeDeps();
        const unknown = signed(whPayload({ event: 'PAID', deliveryId: 'del-u' }));
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(unknown.body, unknown.headers, deps)).statusCode).toBe(400);
        const merch = signed(whPayload({ deliveryId: 'del-m', merchantId: 'other' }));
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(merch.body, merch.headers, deps)).statusCode).toBe(422);
        const amt = signed(whPayload({ deliveryId: 'del-a', amount: '1.00', amountPaise: 100 }));
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(amt.body, amt.headers, deps)).statusCode).toBe(422);
        const meth = signed(whPayload({ deliveryId: 'del-me', method: 'COD' }));
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(meth.body, meth.headers, deps)).statusCode).toBe(422);
        const noAttempt = fakeDeps();
        noAttempt.deps.findAttempt = async () => null;
        const nf = signed(whPayload({ deliveryId: 'del-nf' }));
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(nf.body, nf.headers, noAttempt.deps)).statusCode).toBe(404);
        // Unprocessed (404) delivery reprocesses on retry once attempt exists.
        noAttempt.deps.findAttempt = async () => noAttempt.attempt;
        (0, vitest_1.expect)((await (0, youpi_webhook_service_1.processYouPiWebhook)(nf.body, nf.headers, noAttempt.deps)).statusCode).toBe(200);
    });
    (0, vitest_1.it)('out-of-order FAILED after evidence does not downgrade the claim', async () => {
        const { deps, attempt } = fakeDeps({ status: 'verification_pending',
            transactionReference: 'UTR123456' });
        const f = signed(whPayload({ event: 'FAILED', deliveryId: 'del-f', utr: '' }));
        const r = await (0, youpi_webhook_service_1.processYouPiWebhook)(f.body, f.headers, deps);
        (0, vitest_1.expect)(r.statusCode).toBe(200);
        (0, vitest_1.expect)(attempt.status).toBe('verification_pending');
        (0, vitest_1.expect)(attempt.gatewayStatus).toBe('FAILED');
        (0, vitest_1.expect)(attempt.failureReason).toBe('gateway FAILED');
    });
    (0, vitest_1.it)('gateway UTR contradicting claimed UTR -> reconciliation, claim kept', async () => {
        const { deps, attempt } = fakeDeps({ status: 'verification_pending',
            transactionReference: 'CLAIMED111' });
        const s = signed(whPayload({ deliveryId: 'del-utr' }));
        await (0, youpi_webhook_service_1.processYouPiWebhook)(s.body, s.headers, deps);
        (0, vitest_1.expect)(attempt.transactionReference).toBe('CLAIMED111');
        (0, vitest_1.expect)(attempt.status).toBe('reconciliation_required');
    });
});
(0, vitest_1.describe)('mapGatewayStatus (conservative lifecycle)', () => {
    (0, vitest_1.it)('money evidence never marks paid; observed/manual-review mapping', () => {
        for (const s of ['OBSERVED_SUCCESS', 'SUCCESS', 'RECONCILED', 'MANUAL_REVIEW']) {
            const m = (0, payment_lifecycle_1.mapGatewayStatus)(s, 'awaiting_payment');
            (0, vitest_1.expect)(m.markBookingPaid).toBe(false);
            (0, vitest_1.expect)(m.attemptStatus).toBe('verification_pending');
        }
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('OBSERVED_SUCCESS', 'awaiting_payment'))
            .toMatchObject({ verificationStatus: 'evidence_observed', evidence: 'observed' });
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('MANUAL_REVIEW', 'awaiting_payment'))
            .toMatchObject({ verificationStatus: 'verification_pending',
            reconciliationStatus: 'required' });
    });
    (0, vitest_1.it)('late evidence after expiry/rejection -> reconciliation; verified never downgraded', () => {
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('SUCCESS', 'expired').attemptStatus)
            .toBe('reconciliation_required');
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('OBSERVED_SUCCESS', 'rejected').attemptStatus)
            .toBe('reconciliation_required');
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('FAILED', 'verified').attemptStatus).toBeNull();
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('EXPIRED', 'verification_pending').attemptStatus).toBeNull();
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('EXPIRED', 'awaiting_payment').attemptStatus).toBe('expired');
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('FAILED', 'awaiting_payment').attemptStatus).toBeNull();
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('INITIATED', 'awaiting_payment').attemptStatus).toBeNull();
        (0, vitest_1.expect)((0, payment_lifecycle_1.mapGatewayStatus)('WHATEVER', 'awaiting_payment'))
            .toMatchObject({ known: false, attemptStatus: null });
    });
});
(0, vitest_1.describe)('matchObserverEvidence', () => {
    const t0 = new Date('2026-12-13T10:00:00Z');
    const cand = (over = {}) => ({ id: 'a1', amountPaise: 48000,
        recipientVpaSnapshot: 'shop@okaxis', status: 'awaiting_payment',
        createdAt: t0, expiresAt: new Date(t0.getTime() + 10 * 60000), ...over });
    const ev = (over = {}) => ({ amountPaise: 48000, receivingAccount: 'Shop@OkAxis',
        observedAt: new Date(t0.getTime() + 5 * 60000), ...over });
    (0, vitest_1.it)('single exact amount+account+window candidate attaches pending, never paid', () => {
        const r = (0, payment_matching_1.matchObserverEvidence)(ev({ utr: 'UTR999' }), [cand()]);
        (0, vitest_1.expect)(r).toMatchObject({ outcome: 'evidence_attach_pending', candidateId: 'a1',
            verificationStatus: 'verification_pending', markBookingPaid: false });
    });
    (0, vitest_1.it)('amount alone never matches: wrong account / outside window -> no_match', () => {
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ receivingAccount: 'other@okaxis' }), [cand()]).outcome)
            .toBe('no_match');
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ amountPaise: 47900 }), [cand()]).outcome).toBe('no_match');
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ observedAt: new Date(t0.getTime() - 60 * 60000) }), [cand()]).outcome).toBe('no_match');
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev(), [cand({ recipientVpaSnapshot: null })]).outcome)
            .toBe('no_match');
    });
    (0, vitest_1.it)('ambiguous candidates -> reconciliation; exact UTR disambiguates', () => {
        const two = [cand(), cand({ id: 'a2' })];
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev(), two).outcome).toBe('reconciliation_required');
        const withUtr = [cand({ transactionReference: 'UTR111' }),
            cand({ id: 'a2', transactionReference: 'UTR222' })];
        const r = (0, payment_matching_1.matchObserverEvidence)(ev({ utr: 'utr222' }), withUtr);
        (0, vitest_1.expect)(r).toMatchObject({ outcome: 'evidence_attach_pending', candidateId: 'a2',
            utrMatched: true });
        // Evidence UTR contradicting the only claim -> no attach.
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ utr: 'UTR333' }), [cand({ transactionReference: 'UTR111' })]).outcome).toBe('no_match');
    });
    (0, vitest_1.it)('expired/verified-only matches -> reconciliation, not attach', () => {
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev(), [cand({ status: 'expired' })]).outcome)
            .toBe('reconciliation_required');
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ utr: 'UTR111' }), [cand({ status: 'verified', transactionReference: 'UTR111' })]))
            .toMatchObject({ outcome: 'reconciliation_required', utrMatched: true });
        // Observed after expiry (bank delay) -> reconciliation.
        (0, vitest_1.expect)((0, payment_matching_1.matchObserverEvidence)(ev({ observedAt: new Date(t0.getTime() + 20 * 60000) }), [cand()]).outcome)
            .toBe('reconciliation_required');
    });
});
(0, vitest_1.describe)('model indexes', () => {
    (0, vitest_1.it)('unique sparse gateway/idempotency + verified-UTR partial + deliveryId', () => {
        const idx = models_1.PaymentAttempt.schema.indexes();
        const has = (keys, pred) => idx.some(([k, o]) => JSON.stringify(k) === JSON.stringify(keys) && pred(o || {}));
        (0, vitest_1.expect)(has({ gatewayPaymentId: 1 }, o => o.unique && o.sparse)).toBe(true);
        (0, vitest_1.expect)(has({ gatewayOrderId: 1 }, o => o.unique && o.sparse)).toBe(true);
        (0, vitest_1.expect)(has({ idempotencyKey: 1 }, o => o.unique && o.sparse)).toBe(true);
        (0, vitest_1.expect)(has({ recipientVpaSnapshot: 1, transactionReference: 1 }, o => o.unique && o.partialFilterExpression?.status === 'verified')).toBe(true);
        const widx = models_1.WebhookEvent.schema.indexes();
        (0, vitest_1.expect)(widx.some(([k, o]) => k.deliveryId === 1 && o.unique)).toBe(true);
    });
});
