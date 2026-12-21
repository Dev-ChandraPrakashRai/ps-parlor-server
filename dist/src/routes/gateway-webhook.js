"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.gatewayWebhook = void 0;
const express_1 = __importStar(require("express"));
const crypto_1 = __importDefault(require("crypto"));
const models_1 = require("../models");
const gateway_service_1 = require("../services/gateway.service");
const payment_service_1 = require("../services/payment.service");
// Authorized gateway webhook (Paytm PG / Razorpay) — OPTIONAL, band default.
// Gateway enabled + keys complete na ho to 503, kuch confirm nahi hota.
// Signature verify + amount match + delivery dedupe ke baad hi auto-confirm;
// duplicate delivery idempotent ack. Raw body (app.ts me JSON parser se pehle).
exports.gatewayWebhook = (0, express_1.Router)();
async function loadGateway(provider) {
    const p = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc +paymentConfig.gatewayWebhookSecretEnc');
    const cfg = p?.paymentConfig?.toObject ? p.paymentConfig.toObject() : (p?.paymentConfig || {});
    if (cfg.gatewayProvider !== provider || !(0, gateway_service_1.gatewayReady)(cfg))
        return null;
    try {
        return { cfg, secret: (0, gateway_service_1.decryptGatewaySecret)(cfg.gatewaySecretEnc), webhookSecret: cfg.gatewayWebhookSecretEnc ? (0, gateway_service_1.decryptGatewaySecret)(cfg.gatewayWebhookSecretEnc) : '' };
    }
    catch {
        return null;
    }
}
async function confirmByOrder(orderId, amountPaise, deliveryId, provider, event, raw, paymentId = '') {
    const payloadHash = crypto_1.default.createHash('sha256').update(raw).digest('hex');
    const existing = await models_1.WebhookEvent.findOne({ deliveryId });
    if (existing) {
        if (existing.payloadHash !== payloadHash)
            return { statusCode: 409, body: { error: 'DELIVERY_CONFLICT' } };
        return { statusCode: 200, body: { ok: true, duplicate: true } };
    }
    const attempt = await models_1.PaymentAttempt.findOne({ gatewayOrderId: orderId }).sort({ createdAt: -1 });
    const ev = await models_1.WebhookEvent.create({ provider, deliveryId, event, payloadHash,
        gatewayOrderId: orderId, attemptId: attempt?._id, amountPaise, currency: 'INR', status: 'received' });
    if (!attempt) {
        ev.status = 'ignored';
        ev.reason = 'attempt not found';
        ev.processedAt = new Date();
        await ev.save();
        return { statusCode: 200, body: { ok: true, ignored: true } };
    }
    if (Math.round(attempt.amountPaise) !== Math.round(amountPaise)) {
        ev.status = 'rejected';
        ev.reason = 'amount mismatch';
        ev.processedAt = new Date();
        await ev.save();
        return { statusCode: 422, body: { error: 'AMOUNT_MISMATCH' } };
    }
    const booking = await models_1.Booking.findById(attempt.bookingId);
    if (!booking) {
        ev.status = 'ignored';
        ev.reason = 'booking not found';
        ev.processedAt = new Date();
        await ev.save();
        return { statusCode: 200, body: { ok: true, ignored: true } };
    }
    attempt.gatewayStatus = 'PAID';
    attempt.gatewayUpdatedAt = new Date();
    attempt.receivedAmountPaise = amountPaise;
    attempt.providerOrderId = orderId;
    if (paymentId) {
        attempt.gatewayPaymentId = paymentId;
        attempt.providerPaymentId = paymentId;
        attempt.transactionReference = paymentId;
    }
    if (provider === 'razorpay') {
        attempt.paymentProvider = 'razorpay';
        attempt.paymentMethod = 'RAZORPAY';
    }
    if (provider === 'jadupe') {
        attempt.paymentProvider = 'jadupe';
        attempt.paymentMethod = 'JADUPE';
    }
    await attempt.save();
    await (0, payment_service_1.verifyPayment)(booking, attempt, { verifiedBy: `gateway:${provider}` });
    ev.status = 'processed';
    ev.processedAt = new Date();
    await ev.save();
    return { statusCode: 200, body: { ok: true, bookingCode: booking.code } };
}
const webhookHandler = async (req, res) => {
    try {
        const provider = String(req.params.provider || req.webhookProvider || '').toLowerCase();
        if (!['paytm', 'razorpay', 'jadupe'].includes(provider))
            return res.status(404).json({ error: 'UNKNOWN_PROVIDER' });
        const gw = await loadGateway(provider);
        if (!gw)
            return res.status(503).json({ error: 'GATEWAY_DISABLED', message: 'Gateway band hai — QR + manual verify chal raha hai' });
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
        if (provider === 'razorpay') {
            const sig = String(req.headers['x-razorpay-signature'] || '');
            if (!gw.webhookSecret || !(0, gateway_service_1.verifyRazorpaySignature)(raw, sig, gw.webhookSecret))
                return res.status(401).json({ error: 'INVALID_SIGNATURE' });
            const body = JSON.parse(raw.toString('utf8') || '{}');
            const entity = body?.payload?.payment?.entity || {};
            const event = String(body?.event || '');
            if (!['payment.captured', 'order.paid'].includes(event))
                return res.json({ ok: true, ignored: true, event });
            const deliveryId = String(req.headers['x-razorpay-event-id'] || entity.id || crypto_1.default.createHash('sha256').update(raw).digest('hex'));
            const r = await confirmByOrder(String(entity.order_id || ''), Number(entity.amount || 0), deliveryId, provider, event, raw, String(entity.id || ''));
            return res.status(r.statusCode).json(r.body);
        }
        if (provider === 'jadupe') {
            // Docs me signature nahi: webhook sirf trigger hai. Confirm tabhi jab
            // server-to-server status API success + exact amount bole.
            let body = {};
            try {
                body = JSON.parse(raw.toString('utf8') || '{}');
            }
            catch {
                body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
            }
            const txnId = String(body.txn_id || body.txnId || body.id || body.data?.txn_id || body.data?.id || body.transaction?.id || '');
            const payloadHash = crypto_1.default.createHash('sha256').update(raw).digest('hex');
            const deliveryId = `jadupe-trigger:${payloadHash}`;
            let duplicate = false;
            let attempt = txnId ? await models_1.PaymentAttempt.findOne({ gatewayOrderId: txnId, paymentProvider: 'jadupe' }).sort({ createdAt: -1 }) : null;
            try {
                await models_1.WebhookEvent.create({ provider: 'jadupe', deliveryId, event: 'trigger', payloadHash,
                    gatewayOrderId: txnId || undefined, attemptId: attempt?._id,
                    amountPaise: attempt?.amountPaise, currency: 'INR',
                    status: attempt ? 'received' : 'ignored', reason: attempt ? undefined : (txnId ? 'attempt not found' : 'no txn id'),
                    processedAt: new Date() });
            }
            catch (e) {
                if (e?.code === 11000)
                    duplicate = true;
                else
                    throw e;
            }
            if (!txnId)
                return res.json({ ok: true, ignored: true, reason: 'no txn id', duplicate });
            let txn;
            try {
                txn = await (0, gateway_service_1.checkJadupeStatus)(gw.secret, txnId);
            }
            catch {
                return res.json({ ok: true, ignored: true, reason: 'status check failed', duplicate });
            }
            if (!attempt) {
                // SDK checkout transaction browser se banta hai, isliye attempt par
                // txn id pehle se nahi hota. Status API success + exact amount +
                // window me EK hi awaiting jadupe attempt ho tabhi attach+confirm;
                // ambiguity par kuch confirm nahi, admin review.
                const amtPaise = Math.round(parseFloat(String(txn.amount)) * 100);
                const candidates = Number.isFinite(amtPaise) ? await models_1.PaymentAttempt.find({
                    paymentProvider: 'jadupe', status: 'awaiting_payment', amountPaise: amtPaise,
                    expiresAt: { $gte: new Date(Date.now() - 30 * 60000) }
                }).sort({ createdAt: -1 }).limit(2) : [];
                if (candidates.length !== 1 || !(0, gateway_service_1.jadupePaymentConfirmed)(txn, amtPaise, txnId))
                    return res.json({ ok: true, ignored: true, reason: 'attempt not found or ambiguous', duplicate });
                attempt = candidates[0];
                attempt.gatewayOrderId = txnId;
                attempt.providerOrderId = txnId;
                await attempt.save();
            }
            attempt.providerStatus = String(txn.status || '');
            attempt.gatewayUpdatedAt = new Date();
            if (attempt.status === 'awaiting_payment')
                attempt.specStatus = 'VERIFICATION_PENDING';
            await attempt.save();
            if (!(0, gateway_service_1.jadupePaymentConfirmed)(txn, attempt.amountPaise, txnId))
                return res.json({ ok: true, ignored: true, status: txn.status || 'ongoing', duplicate });
            const r = await confirmByOrder(txnId, attempt.amountPaise, `jadupe:${txnId}:paid`, provider, 'payment.captured', raw, txnId);
            return res.status(r.statusCode).json(r.body);
        }
        // Paytm: form-encoded ya JSON params + CHECKSUMHASH (merchant key se verify)
        const text = raw.toString('utf8');
        let params = {};
        try {
            const j = JSON.parse(text);
            params = Object.fromEntries(Object.entries(j).map(([k, v]) => [k, String(v)]));
        }
        catch {
            params = Object.fromEntries(new URLSearchParams(text));
        }
        const checksum = params.CHECKSUMHASH || '';
        const { CHECKSUMHASH: _drop, ...signed } = params;
        if (!(0, gateway_service_1.verifyPaytmChecksum)(signed, checksum, gw.secret))
            return res.status(401).json({ error: 'INVALID_SIGNATURE' });
        if (params.STATUS !== 'TXN_SUCCESS')
            return res.json({ ok: true, ignored: true, status: params.STATUS || '' });
        const amountPaise = Math.round(parseFloat(params.TXNAMOUNT || '0') * 100);
        const deliveryId = params.TXNID || crypto_1.default.createHash('sha256').update(raw).digest('hex');
        const r = await confirmByOrder(params.ORDERID || '', amountPaise, deliveryId, provider, 'payment.captured', raw);
        return res.status(r.statusCode).json(r.body);
    }
    catch (e) {
        console.error('gateway webhook failed', e?.message || e);
        return res.status(500).json({ error: 'WEBHOOK_PROCESSING_FAILED' });
    }
};
exports.gatewayWebhook.post('/gateway/:provider', express_1.default.raw({ type: '*/*', limit: '256kb' }), webhookHandler);
// NOVYX PAY V3.0 spec path — JaduPe dashboard me yahi URL dalna hai:
// POST https://novyx.novyx-gaming.workers.dev/api/webhooks/jadupe
exports.gatewayWebhook.post('/jadupe', express_1.default.raw({ type: '*/*', limit: '256kb' }), (req, res) => { req.webhookProvider = 'jadupe'; return webhookHandler(req, res); });
