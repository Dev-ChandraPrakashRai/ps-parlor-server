"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WEBHOOK_FUTURE_SKEW_MS = exports.WEBHOOK_TIMESTAMP_TOLERANCE_MS = void 0;
exports.verifyYouPiSignature = verifyYouPiSignature;
exports.processYouPiWebhook = processYouPiWebhook;
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = require("mongoose");
const env_1 = require("../config/env");
const models_1 = require("../models");
const payment_provider_interface_1 = require("./providers/payment-provider.interface");
const payment_lifecycle_1 = require("./providers/payment-lifecycle");
// YouPI inbound webhook handling: POST /api/webhooks/youpi (raw body, mounted
// before the JSON parser in app.ts).
//
// Signing contract (YouPI webhook-engine): every delivery carries
//   X-Gateway-Event, X-Gateway-Delivery-Id, X-Gateway-Timestamp (epoch ms),
//   X-Gateway-Signature:    sha256=HMAC_SHA256(rawBody, webhookSecret)
//   X-Gateway-Signature-V2: sha256=HMAC_SHA256("<timestamp>.<rawBody>", secret)
// V2 (timestamp-bound) is preferred: when a V2 header is present it MUST
// verify — there is no downgrade to V1 on failure. V1 is accepted only when
// no V2 header was sent. Comparisons are constant-time.
//
// Timestamp tolerance: YouPI retries resend the ORIGINAL body/timestamp with
// backoffs up to ~1h, so the past tolerance is 2h (future skew 5m). Replay
// inside that window is neutralised by deliveryId dedupe + payload hash.
//
// A webhook NEVER marks a booking paid and never touches the Booking
// document: it records gateway state/evidence on the PaymentAttempt and
// moves it to verification_pending / reconciliation_required for an admin.
exports.WEBHOOK_TIMESTAMP_TOLERANCE_MS = 2 * 60 * 60 * 1000;
exports.WEBHOOK_FUTURE_SKEW_MS = 5 * 60 * 1000;
const header = (headers, name) => {
    const v = headers?.[name] ?? headers?.[name.toLowerCase()];
    return Array.isArray(v) ? String(v[0] || '') : String(v || '').trim();
};
const hmacHex = (data, secret) => crypto_1.default.createHmac('sha256', secret).update(data, 'utf8').digest('hex');
// Constant-time compare of "sha256=<hex>" header values against expected hex.
function signatureMatches(headerValue, expectedHex) {
    const m = /^sha256=([0-9a-fA-F]{64})$/.exec(headerValue.trim());
    if (!m)
        return false;
    const given = Buffer.from(m[1].toLowerCase(), 'hex');
    const expected = Buffer.from(expectedHex, 'hex');
    return given.length === expected.length && crypto_1.default.timingSafeEqual(given, expected);
}
function verifyYouPiSignature(rawBody, headers, secret, nowMs = Date.now()) {
    if (!secret)
        return { ok: false, version: null, reason: 'webhook secret not configured' };
    const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
    const v2 = header(headers, 'x-gateway-signature-v2');
    const v1 = header(headers, 'x-gateway-signature');
    const tsRaw = header(headers, 'x-gateway-timestamp');
    const ts = Number(tsRaw);
    const checkTimestamp = () => {
        if (!tsRaw || !Number.isFinite(ts) || ts <= 0)
            return 'missing/invalid X-Gateway-Timestamp';
        if (ts - nowMs > exports.WEBHOOK_FUTURE_SKEW_MS)
            return 'webhook timestamp is in the future';
        if (nowMs - ts > exports.WEBHOOK_TIMESTAMP_TOLERANCE_MS)
            return 'webhook timestamp outside tolerance';
        return null;
    };
    if (v2) {
        const tsErr = checkTimestamp();
        if (tsErr)
            return { ok: false, version: 'v2', reason: tsErr };
        // V2 signs "<timestamp>.<rawBody>" with the header timestamp verbatim.
        const expected = hmacHex(`${tsRaw}.${body}`, secret);
        return signatureMatches(v2, expected)
            ? { ok: true, version: 'v2' }
            : { ok: false, version: 'v2', reason: 'V2 signature mismatch' };
    }
    if (v1) {
        if (tsRaw) {
            const tsErr = checkTimestamp();
            if (tsErr)
                return { ok: false, version: 'v1', reason: tsErr };
        }
        const expected = hmacHex(body, secret);
        return signatureMatches(v1, expected)
            ? { ok: true, version: 'v1' }
            : { ok: false, version: 'v1', reason: 'V1 signature mismatch' };
    }
    return { ok: false, version: null, reason: 'missing X-Gateway-Signature(-V2) header' };
}
function defaultDeps(deps) {
    return {
        findEvent: deps.findEvent || ((deliveryId) => models_1.WebhookEvent.findOne({ deliveryId })),
        createEvent: deps.createEvent || ((doc) => models_1.WebhookEvent.create(doc)),
        saveEvent: deps.saveEvent || (async (e) => { await e.save(); }),
        findAttempt: deps.findAttempt || (async (payload) => {
            const or = [{ gatewayPaymentId: payload.paymentId },
                { gatewayOrderId: payload.orderId }];
            if (mongoose_1.Types.ObjectId.isValid(payload.orderId))
                or.push({ _id: payload.orderId });
            return models_1.PaymentAttempt.findOne({ $or: or });
        }),
        saveAttempt: deps.saveAttempt || (async (a) => { await a.save(); }),
    };
}
async function processYouPiWebhook(rawBody, headers, deps = {}) {
    const config = deps.config || { enabled: env_1.env.youpiEnabled,
        merchantId: env_1.env.youpiMerchantId, webhookSecret: env_1.env.youpiWebhookSecret };
    const nowMs = (deps.now || Date.now)();
    if (!config.enabled || !config.webhookSecret || !config.merchantId)
        return { statusCode: 503, body: { error: 'YOUPI_DISABLED',
                message: 'YouPI webhooks are not enabled on this server' } };
    const sig = verifyYouPiSignature(rawBody, headers, config.webhookSecret, nowMs);
    if (!sig.ok)
        return { statusCode: 401, body: { error: 'WEBHOOK_SIGNATURE_INVALID', message: sig.reason } };
    const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
    let payload;
    try {
        payload = JSON.parse(bodyText);
    }
    catch {
        return { statusCode: 400, body: { error: 'WEBHOOK_BODY_INVALID', message: 'body is not JSON' } };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return { statusCode: 400, body: { error: 'WEBHOOK_BODY_INVALID', message: 'body must be a JSON object' } };
    const d = defaultDeps(deps);
    const event = (0, payment_lifecycle_1.normalizeGatewayStatus)(payload.event);
    const deliveryId = String(payload.deliveryId || '').trim();
    const headerDeliveryId = header(headers, 'x-gateway-delivery-id');
    const headerEvent = (0, payment_lifecycle_1.normalizeGatewayStatus)(header(headers, 'x-gateway-event'));
    const payloadHash = crypto_1.default.createHash('sha256').update(bodyText, 'utf8').digest('hex');
    const reject = async (statusCode, error, message, existing) => {
        // Persist signed-but-rejected deliveries for audit (unprocessed, so a
        // gateway retry re-evaluates instead of being acked as a duplicate).
        try {
            if (deliveryId && !existing)
                await d.createEvent({ provider: 'youpi', deliveryId, event: event || 'UNKNOWN',
                    payloadHash, merchantId: config.merchantId,
                    gatewayPaymentId: payload.paymentId ? String(payload.paymentId) : undefined,
                    gatewayOrderId: payload.orderId ? String(payload.orderId) : undefined,
                    amountPaise: Number.isInteger(payload.amountPaise) ? payload.amountPaise : undefined,
                    currency: payload.currency ? String(payload.currency) : undefined,
                    status: 'rejected', reason: `${error}: ${message}` });
            else if (existing && !existing.processedAt) {
                existing.status = 'rejected';
                existing.reason = `${error}: ${message}`;
                await d.saveEvent(existing);
            }
        }
        catch { /* audit persistence must not mask the honest status code */ }
        return { statusCode, body: { error, message } };
    };
    if (!deliveryId)
        return { statusCode: 400, body: { error: 'WEBHOOK_DELIVERY_ID_MISSING' } };
    if (headerDeliveryId && headerDeliveryId !== deliveryId)
        return reject(400, 'WEBHOOK_DELIVERY_MISMATCH', 'delivery id header/body mismatch');
    if (headerEvent && headerEvent !== event)
        return reject(400, 'WEBHOOK_EVENT_MISMATCH', 'event header/body mismatch');
    if (!(0, payment_lifecycle_1.isGatewayWebhookEvent)(event))
        return reject(400, 'WEBHOOK_EVENT_NOT_ALLOWED', `event '${event || '(empty)'}' is not allowlisted`);
    const tsHeader = header(headers, 'x-gateway-timestamp');
    if (tsHeader && payload.timestamp !== undefined &&
        String(payload.timestamp) !== tsHeader)
        return reject(400, 'WEBHOOK_TIMESTAMP_MISMATCH', 'timestamp header/body mismatch');
    if (payload.merchantId !== undefined && String(payload.merchantId) !== config.merchantId)
        return reject(422, 'WEBHOOK_MERCHANT_MISMATCH', 'merchant does not match this server');
    const paymentId = String(payload.paymentId || '').trim();
    const orderId = String(payload.orderId || '').trim();
    if (!paymentId || !orderId)
        return reject(400, 'WEBHOOK_IDS_MISSING', 'paymentId and orderId are required');
    if (!Number.isInteger(payload.amountPaise) || payload.amountPaise <= 0)
        return reject(400, 'WEBHOOK_AMOUNT_INVALID', 'amountPaise must be a positive integer');
    if (payload.amount !== undefined && payload.amount !== (0, payment_provider_interface_1.paiseToAmountString)(payload.amountPaise))
        return reject(422, 'WEBHOOK_AMOUNT_MISMATCH', 'amount and amountPaise disagree');
    if (String(payload.currency || '').toUpperCase() !== 'INR')
        return reject(422, 'WEBHOOK_CURRENCY_MISMATCH', 'currency must be INR');
    if (payload.method !== undefined && String(payload.method).toUpperCase() !== 'MANUAL_UPI')
        return reject(422, 'WEBHOOK_METHOD_MISMATCH', 'only MANUAL_UPI sessions are created by this server');
    // Dedupe: same deliveryId + same body + already processed = duplicate ack.
    // Same deliveryId + different body = replay/tamper, conflict.
    let webhookEvent = await d.findEvent(deliveryId);
    if (webhookEvent) {
        if (webhookEvent.payloadHash !== payloadHash)
            return { statusCode: 409, body: { error: 'WEBHOOK_DELIVERY_CONFLICT',
                    message: 'deliveryId already seen with a different payload' } };
        if (webhookEvent.processedAt)
            return { statusCode: 200, body: { received: true, duplicate: true, event } };
        // Seen but unprocessed (earlier failure): fall through and reprocess.
    }
    else {
        try {
            webhookEvent = await d.createEvent({ provider: 'youpi', deliveryId, event,
                payloadHash, merchantId: config.merchantId, gatewayPaymentId: paymentId,
                gatewayOrderId: orderId, amountPaise: payload.amountPaise,
                currency: 'INR', status: 'received' });
        }
        catch (e) {
            if (e?.code === 11000) { // concurrent duplicate delivery won the insert race
                const raced = await d.findEvent(deliveryId);
                if (raced && raced.payloadHash === payloadHash && raced.processedAt)
                    return { statusCode: 200, body: { received: true, duplicate: true, event } };
                if (raced && raced.payloadHash !== payloadHash)
                    return { statusCode: 409, body: { error: 'WEBHOOK_DELIVERY_CONFLICT',
                            message: 'deliveryId already seen with a different payload' } };
                webhookEvent = raced;
            }
            else
                throw e;
        }
    }
    const attempt = await d.findAttempt(payload);
    if (!attempt) {
        webhookEvent.status = 'ignored';
        webhookEvent.reason = 'no payment attempt for gateway payment/order id';
        await d.saveEvent(webhookEvent);
        return { statusCode: 404, body: { error: 'ATTEMPT_NOT_FOUND',
                message: 'no payment attempt matches this gateway payment' } };
    }
    const mismatch = async (message) => {
        webhookEvent.status = 'rejected';
        webhookEvent.reason = message;
        webhookEvent.attemptId = attempt._id;
        await d.saveEvent(webhookEvent);
        return { statusCode: 422, body: { error: 'WEBHOOK_ATTEMPT_MISMATCH', message } };
    };
    if (attempt.merchantId && attempt.merchantId !== config.merchantId)
        return mismatch('attempt belongs to a different merchant');
    if (attempt.gatewayPaymentId && attempt.gatewayPaymentId !== paymentId)
        return mismatch('gateway paymentId does not match the attempt');
    if (attempt.amountPaise !== payload.amountPaise)
        return mismatch('gateway amount does not match the attempt amount');
    if (attempt.currency && String(attempt.currency).toUpperCase() !== 'INR')
        return mismatch('attempt currency is not INR');
    const meta = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
    if (meta.attemptId && String(meta.attemptId) !== String(attempt._id))
        return mismatch('metadata attemptId does not match the attempt');
    if (meta.bookingId && String(meta.bookingId) !== String(attempt.bookingId))
        return mismatch('metadata bookingId does not match the attempt');
    // Apply conservatively (lifecycle mapping). Booking is never touched.
    const mapping = (0, payment_lifecycle_1.mapGatewayStatus)(event, attempt.status);
    const utr = String(payload.utr || '').trim().toUpperCase().replace(/\s+/g, '');
    attempt.paymentProvider = 'youpi';
    attempt.merchantId = attempt.merchantId || config.merchantId;
    attempt.gatewayPaymentId = attempt.gatewayPaymentId || paymentId;
    attempt.gatewayOrderId = attempt.gatewayOrderId || orderId;
    attempt.currency = 'INR';
    attempt.paymentMethod = 'MANUAL_UPI';
    attempt.gatewayStatus = event;
    attempt.gatewayUpdatedAt = new Date(nowMs);
    attempt.gatewayEvidence = { event, utr: utr || undefined,
        verificationTag: payload.verificationTag ? String(payload.verificationTag) : undefined,
        verificationLevel: Number.isFinite(payload.verificationLevel) ? payload.verificationLevel : undefined,
        settlementState: payload.settlementState ? String(payload.settlementState) : undefined,
        observedAt: new Date(nowMs) };
    if (mapping.attemptStatus)
        attempt.status = mapping.attemptStatus;
    if (mapping.verificationStatus)
        attempt.verificationStatus = mapping.verificationStatus;
    if (mapping.reconciliationStatus)
        attempt.reconciliationStatus = mapping.reconciliationStatus;
    if (event === 'FAILED' || event === 'CANCELLED' || event === 'EXPIRED')
        attempt.failureReason = `gateway ${event}`;
    else if (mapping.evidence !== 'none')
        attempt.failureReason = undefined;
    if (utr) {
        if (!attempt.transactionReference) {
            attempt.transactionReference = utr;
            if (!attempt.claimedAt)
                attempt.claimedAt = new Date(nowMs);
        }
        else if (attempt.transactionReference !== utr) {
            // Gateway UTR contradicts the claimed UTR: human reconciliation,
            // never overwrite the claim.
            attempt.reconciliationStatus = 'required';
            if (attempt.status === 'verification_pending')
                attempt.status = 'reconciliation_required';
            attempt.failureReason = 'gateway UTR does not match claimed UTR';
        }
    }
    await d.saveAttempt(attempt);
    webhookEvent.status = 'processed';
    webhookEvent.attemptId = attempt._id;
    webhookEvent.processedAt = new Date(nowMs);
    webhookEvent.reason = mapping.reason;
    await d.saveEvent(webhookEvent);
    return { statusCode: 200, body: { received: true, duplicate: false, event,
            attemptId: String(attempt._id), gatewayStatus: event,
            attemptStatus: attempt.status, verificationStatus: attempt.verificationStatus,
            reconciliationStatus: attempt.reconciliationStatus, bookingPaid: false } };
}
