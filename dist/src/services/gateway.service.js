"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.maskId = void 0;
exports.encryptGatewaySecret = encryptGatewaySecret;
exports.decryptGatewaySecret = decryptGatewaySecret;
exports.publicGatewayConfig = publicGatewayConfig;
exports.gatewayReady = gatewayReady;
exports.mergeGatewayConfig = mergeGatewayConfig;
exports.razorpayOrderPayload = razorpayOrderPayload;
exports.paytmOrderPayload = paytmOrderPayload;
exports.verifyRazorpaySignature = verifyRazorpaySignature;
exports.paytmChecksum = paytmChecksum;
exports.verifyPaytmChecksum = verifyPaytmChecksum;
exports.razorpayConfig = razorpayConfig;
exports.publicRazorpay = publicRazorpay;
exports.createRazorpayOrder = createRazorpayOrder;
exports.fetchRazorpayPayment = fetchRazorpayPayment;
exports.verifyRazorpayCheckout = verifyRazorpayCheckout;
const crypto_1 = __importDefault(require("crypto"));
const env_1 = require("../config/env");
const encKey = () => crypto_1.default.createHash('sha256')
    .update(process.env.GATEWAY_ENCRYPTION_KEY || env_1.env.jwt || 'novyx-dev-only').digest();
function encryptGatewaySecret(secret) {
    const iv = crypto_1.default.randomBytes(12);
    const cipher = crypto_1.default.createCipheriv('aes-256-gcm', encKey(), iv);
    const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
}
function decryptGatewaySecret(enc) {
    const [v, iv, tag, ct] = String(enc || '').split('.');
    if (v !== 'v1' || !iv || !tag || !ct)
        throw new Error('gateway secret format invalid');
    const decipher = crypto_1.default.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}
const maskId = (v) => {
    const s = String(v || '').trim();
    if (!s)
        return '';
    return s.length <= 4 ? '••••' : '••••' + s.slice(-4);
};
exports.maskId = maskId;
// Admin API ke liye safe view: secret/enc kabhi bahar nahi.
function publicGatewayConfig(cfg) {
    const c = cfg || {};
    return {
        gatewayProvider: ['paytm', 'razorpay'].includes(c.gatewayProvider) ? c.gatewayProvider : 'none',
        gatewayEnabled: !!c.gatewayEnabled,
        gatewayMode: c.gatewayMode === 'live' ? 'live' : 'test',
        gatewayMerchantId: c.gatewayMerchantId || '',
        gatewayKeyIdMasked: (0, exports.maskId)(c.gatewayKeyId),
        gatewayHasSecret: !!c.gatewaySecretEnc,
        gatewayHasWebhookSecret: !!c.gatewayWebhookSecretEnc,
    };
}
function gatewayReady(cfg) {
    const c = cfg || {};
    return !!c.gatewayEnabled && ['paytm', 'razorpay'].includes(c.gatewayProvider)
        && !!String(c.gatewayMerchantId || c.gatewayKeyId || '').trim() && !!c.gatewaySecretEnc;
}
// Merge admin gateway fields into paymentConfig. gatewaySecret write-only:
// blank = purana secret rahega, 'CLEAR' = hatao (enable bhi band).
function mergeGatewayConfig(next, input, err) {
    if (input.gatewayProvider !== undefined) {
        if (!['none', 'paytm', 'razorpay'].includes(input.gatewayProvider))
            throw err(400, 'INVALID_GATEWAY_PROVIDER', "gatewayProvider must be 'none', 'paytm' or 'razorpay'");
        next.gatewayProvider = input.gatewayProvider;
    }
    if (input.gatewayMode !== undefined) {
        if (!['test', 'live'].includes(input.gatewayMode))
            throw err(400, 'INVALID_GATEWAY_MODE', "gatewayMode must be 'test' or 'live'");
        next.gatewayMode = input.gatewayMode;
    }
    for (const k of ['gatewayMerchantId', 'gatewayKeyId'])
        if (input[k] !== undefined)
            next[k] = input[k] == null ? undefined : String(input[k]).trim() || undefined;
    if (input.gatewaySecret !== undefined && String(input.gatewaySecret).trim() !== '') {
        if (String(input.gatewaySecret).trim() === 'CLEAR') {
            next.gatewaySecretEnc = undefined;
            next.gatewayEnabled = false;
        }
        else
            next.gatewaySecretEnc = encryptGatewaySecret(String(input.gatewaySecret).trim());
    }
    if (input.gatewayWebhookSecret !== undefined && String(input.gatewayWebhookSecret).trim() !== '') {
        if (String(input.gatewayWebhookSecret).trim() === 'CLEAR')
            next.gatewayWebhookSecretEnc = undefined;
        else
            next.gatewayWebhookSecretEnc = encryptGatewaySecret(String(input.gatewayWebhookSecret).trim());
    }
    if (input.gatewayEnabled !== undefined)
        next.gatewayEnabled = !!input.gatewayEnabled;
    next.gatewayProvider = next.gatewayProvider || 'none';
    next.gatewayMode = next.gatewayMode || 'test';
    next.gatewayEnabled = !!next.gatewayEnabled;
    if (next.gatewayEnabled && !gatewayReady(next))
        throw err(400, 'GATEWAY_CONFIG_INCOMPLETE', 'Gateway enable karne ke liye provider, Merchant/Key ID aur secret — teeno chahiye. Keys na ho to gateway band rakho, QR + manual verify chalega.');
    return next;
}
// ── Order payload builders (server-side, amount authoritative paise se) ────
function razorpayOrderPayload(opts) {
    return { amount: Math.round(opts.amountPaise), currency: 'INR',
        receipt: opts.bookingCode, notes: { bookingCode: opts.bookingCode, paymentAttemptId: opts.attemptId } };
}
function paytmOrderPayload(opts) {
    return { body: { requestType: 'Payment', mid: opts.merchantId,
            websiteName: opts.mode === 'live' ? 'DEFAULT' : 'WEBSTAGING',
            orderId: `${opts.bookingCode}-${String(opts.attemptId).slice(-6)}`,
            txnAmount: { value: (Math.round(opts.amountPaise) / 100).toFixed(2), currency: 'INR' },
            userInfo: { custId: opts.bookingCode } } };
}
// ── Webhook signature verify ────────────────────────────────────────────────
const timingSafeEq = (a, b) => {
    const ba = Buffer.from(a), bb = Buffer.from(b);
    return ba.length === bb.length && crypto_1.default.timingSafeEqual(ba, bb);
};
// Razorpay: HMAC-SHA256(rawBody, webhookSecret) hex, header x-razorpay-signature.
function verifyRazorpaySignature(rawBody, signature, secret) {
    if (!signature || !secret)
        return false;
    const expected = crypto_1.default.createHmac('sha256', secret).update(rawBody).digest('hex');
    return timingSafeEq(expected, String(signature).trim().toLowerCase());
}
// Paytm checksum: AES-128-CBC(sha256(sortedValues|salt)+salt, merchantKey).
const PAYTM_IV = '@@@@&&&&####$$$$';
function paytmChecksum(params, merchantKey, salt = crypto_1.default.randomBytes(2).toString('hex')) {
    const data = Object.keys(params).sort().map(k => params[k]).join('|');
    const hash = crypto_1.default.createHash('sha256').update(`${data}|${salt}`).digest('hex');
    const key = Buffer.from(merchantKey.padEnd(16, '\0').slice(0, 16), 'utf8');
    const cipher = crypto_1.default.createCipheriv('aes-128-cbc', key, Buffer.from(PAYTM_IV, 'utf8'));
    return Buffer.concat([cipher.update(hash + salt, 'utf8'), cipher.final()]).toString('base64');
}
function verifyPaytmChecksum(params, checksum, merchantKey) {
    try {
        const key = Buffer.from(merchantKey.padEnd(16, '\0').slice(0, 16), 'utf8');
        const decipher = crypto_1.default.createDecipheriv('aes-128-cbc', key, Buffer.from(PAYTM_IV, 'utf8'));
        const plain = Buffer.concat([decipher.update(Buffer.from(checksum, 'base64')), decipher.final()]).toString('utf8');
        const salt = plain.slice(-4), hash = plain.slice(0, -4);
        const data = Object.keys(params).sort().map(k => params[k]).join('|');
        const expected = crypto_1.default.createHash('sha256').update(`${data}|${salt}`).digest('hex');
        return timingSafeEq(expected, hash);
    }
    catch {
        return false;
    }
}
// ── Razorpay live helpers (server-side only) ────────────────────────────────
function razorpayConfig(parlor) {
    const cfg = parlor?.paymentConfig?.toObject ? parlor.paymentConfig.toObject() : (parlor?.paymentConfig || {});
    if (cfg.gatewayProvider !== 'razorpay' || !gatewayReady(cfg))
        return null;
    try {
        return { keyId: String(cfg.gatewayKeyId || cfg.gatewayMerchantId || '').trim(),
            secret: decryptGatewaySecret(cfg.gatewaySecretEnc),
            mode: cfg.gatewayMode === 'live' ? 'live' : 'test' };
    }
    catch {
        return null;
    }
}
function publicRazorpay(parlor) {
    const c = razorpayConfig(parlor);
    // Test mode customer ko kabhi enabled nahi dikhta (2026-12-19).
    return (c && c.mode !== 'test') ? { enabled: true, provider: 'razorpay', mode: c.mode, keyId: c.keyId }
        : { enabled: false, provider: 'none', mode: 'test', keyId: '' };
}
const rzpAuth = (keyId, secret) => 'Basic ' + Buffer.from(`${keyId}:${secret}`).toString('base64');
async function createRazorpayOrder(cfg, opts) {
    const r = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST',
        headers: { Authorization: rzpAuth(cfg.keyId, cfg.secret), 'Content-Type': 'application/json' },
        body: JSON.stringify(razorpayOrderPayload(opts)) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.id)
        throw Object.assign(new Error(data?.error?.description || 'Razorpay order create failed'), { status: 502, code: 'RAZORPAY_ORDER_FAILED' });
    return data;
}
async function fetchRazorpayPayment(cfg, paymentId) {
    const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { Authorization: rzpAuth(cfg.keyId, cfg.secret) } });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.id)
        throw Object.assign(new Error('Razorpay payment fetch failed'), { status: 502, code: 'RAZORPAY_FETCH_FAILED' });
    return data;
}
// Checkout handler signature: HMAC-SHA256(order_id|payment_id, keySecret)
function verifyRazorpayCheckout(orderId, paymentId, signature, secret) {
    if (!orderId || !paymentId || !signature || !secret)
        return false;
    const expected = crypto_1.default.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
    return timingSafeEq(expected, String(signature).trim().toLowerCase());
}
