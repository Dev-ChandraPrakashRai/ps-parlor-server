"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isValidUtr = exports.amountDueOf = exports.amountPaiseOf = exports.paymentErr = exports.ACTIVE_ATTEMPT_STATUSES = exports.PAYMENT_ATTEMPT_TTL_MS = void 0;
exports.cleanTn = cleanTn;
exports.buildUpiQueries = buildUpiQueries;
exports.buildUpiUri = buildUpiUri;
exports.resolvePaymentConfig = resolvePaymentConfig;
exports.validateMerchantQrAsset = validateMerchantQrAsset;
exports.mergePaymentConfig = mergePaymentConfig;
exports.bookingSummary = bookingSummary;
exports.latestAttempt = latestAttempt;
exports.activeAttempt = activeAttempt;
exports.resolvePaymentProvider = resolvePaymentProvider;
exports.attachGatewayToAttempt = attachGatewayToAttempt;
exports.allocateUniquePaise = allocateUniquePaise;
exports.normalizeExactAmount = normalizeExactAmount;
exports.expireAttemptIfNeeded = expireAttemptIfNeeded;
exports.getOrCreatePaymentAttempt = getOrCreatePaymentAttempt;
exports.paymentStatusFor = paymentStatusFor;
exports.normalizeUtr = normalizeUtr;
exports.claimUpiPayment = claimUpiPayment;
exports.findReconcileConflict = findReconcileConflict;
exports.verifyPayment = verifyPayment;
exports.rejectPayment = rejectPayment;
exports.refundPayment = refundPayment;
exports.reconcilePayment = reconcilePayment;
exports.resolveAdminPaymentTarget = resolveAdminPaymentTarget;
exports.syncAttemptVerified = syncAttemptVerified;
exports.syncAttemptRejected = syncAttemptRejected;
const mongoose_1 = require("mongoose");
const models_1 = require("../models");
const env_1 = require("../config/env");
const notification_service_1 = require("./notification.service");
const push_service_1 = require("./push.service");
const time_1 = require("../utils/time");
const payment_provider_interface_1 = require("./providers/payment-provider.interface");
const manual_upi_adapter_1 = require("./providers/manual-upi.adapter");
const youpi_adapter_1 = require("./providers/youpi.adapter");
const gateway_service_1 = require("./gateway.service");
// ── NOVYX UPI payment engine ────────────────────────────────────────────────
// The recipient VPA (chandrarai655@naviaxis) is a PERSONAL Navi UPI id, not
// merchant-onboarded. Payer apps (Paytm/PhonePe) block UPI *intent* links to
// personal VPAs under their risk policy, while QR scan of the same URI works.
// So the default/supported flow is manual_qr: show a QR (generated from the
// centralized URI below, or the admin-uploaded static merchant QR), customer
// pays by scanning, submits the UTR, admin verifies. Intent links are only
// exposed when a verified merchant configuration exists (merchant_intent).
// Full rationale + merchant-onboarding steps: PAYMENT-ENGINE.md (project root).
//
// Money: integer paise everywhere in this service; the URI amount is derived
// from paise with exactly 2 decimals, never from a float rupee value.
exports.PAYMENT_ATTEMPT_TTL_MS = 10 * 60 * 1000;
exports.ACTIVE_ATTEMPT_STATUSES = ['awaiting_payment', 'verification_pending', 'reconciliation_required'];
const paymentErr = (status, code, message) => Object.assign(new Error(message), { status, code });
exports.paymentErr = paymentErr;
// Centralized UPI URI builder — the ONLY place a upi://pay URI is built.
// Protocol 2 (risk-policy fix): tr/url/orgid/sign KABHI nahi — payer apps
// unsigned merchant params par decline karte hain. mc SIRF tab jab genuine
// merchant QR se aaya ho (config.merchantMcc, 4-digit); personal Navi QR me
// mc nahi hai, isliye fake mc kabhi nahi lagta. tn alphanumeric booking code.
function cleanTn(tn) {
    return String(tn || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 35) || 'NOVYX';
}
function buildUpiQueries(opts) {
    const pa = String(opts.pa || '').trim();
    const pn = String(opts.pn || '').trim();
    const tn = cleanTn(opts.tn);
    const mc = /^\d{4}$/.test(String(opts.mc || '').trim()) ? String(opts.mc).trim() : null;
    const amountPaise = Math.round(+opts.amountPaise);
    if (!pa)
        throw (0, exports.paymentErr)(503, 'CONFIG_MISSING', 'UPI ID is not set yet. Admin can set it in Admin > Settings.');
    if (!Number.isFinite(amountPaise) || amountPaise <= 0)
        throw (0, exports.paymentErr)(400, 'INVALID_AMOUNT', 'amountPaise must be a positive integer');
    const am = (amountPaise / 100).toFixed(2);
    // pa ka '@' encode mat karo: NPCI/Paytm QR payload me VPA seedha hota hai;
    // %40 wala VPA kuch payer apps decline kar dete hain.
    const enc = (k, v) => `${k}=${k === 'pa' ? encodeURIComponent(v).replace(/%40/gi, '@') : encodeURIComponent(v)}`;
    const base = [['pa', pa], ['pn', pn]];
    if (mc)
        base.push(['mc', mc]);
    const withAmountQuery = [...base, ['am', am], ['cu', 'INR'], ['tn', tn]].map(([k, v]) => enc(k, v)).join('&');
    const withoutAmountQuery = [...base, ['cu', 'INR'], ['tn', tn]].map(([k, v]) => enc(k, v)).join('&');
    return { withAmountQuery, withoutAmountQuery,
        upiUri: 'upi://pay?' + withAmountQuery, upiUriNoAmount: 'upi://pay?' + withoutAmountQuery };
}
function buildUpiUri(opts) {
    return buildUpiQueries(opts).upiUri;
}
// Legacy fallback: recipientVpa <- upiId, registeredName <- upiName || name,
// so existing live config keeps working with zero migration.
function resolvePaymentConfig(parlor) {
    const cfg = parlor?.paymentConfig || {};
    const paymentMode = cfg.paymentMode === 'merchant_intent' ? 'merchant_intent' : 'manual_qr';
    const merchantIntentEnabled = !!cfg.merchantIntentEnabled;
    const verifiedMerchantConfiguration = !!cfg.verifiedMerchantConfiguration;
    const merchantQrAsset = cfg.merchantQrAsset ? String(cfg.merchantQrAsset) : null;
    return {
        paymentMode,
        recipientVpa: (cfg.recipientVpa || parlor?.upiId || null),
        registeredName: (cfg.registeredName || parlor?.upiName || parlor?.name || null),
        providerName: cfg.providerName ? String(cfg.providerName) : null,
        merchantIntentEnabled,
        verifiedMerchantConfiguration,
        // Intent links ONLY for a verified merchant setup — all three gates.
        intentSupported: paymentMode === 'merchant_intent' && merchantIntentEnabled && verifiedMerchantConfiguration,
        merchantQrAsset,
        merchantMcc: /^\d{4}$/.test(String(cfg.merchantMcc || '')) ? String(cfg.merchantMcc) : null,
        staticQr: !!merchantQrAsset,
        autoConfirmMode: ['BOTH_SIDES', 'OBSERVER_ONLY', 'MANUAL_ONLY'].includes(cfg.autoConfirmMode) ? cfg.autoConfirmMode : 'BOTH_SIDES',
        updatedAt: cfg.updatedAt ? new Date(cfg.updatedAt) : null,
    };
}
// ── admin paymentConfig validation (PUT /api/admin/parlor) ─────────────────
const MAX_QR_ASSET_BYTES = 700 * 1024;
function sanitizeSvg(svg) {
    return svg
        .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
        .replace(/<script[^>]*\/?>/gi, '')
        .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|xlink:href)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '$1=$2#$2')
        .replace(/javascript:/gi, '');
}
// Validate + normalize an uploaded static-QR data URL. Returns the stored
// asset (SVG re-encoded sanitized) and its mime. Decoded size cap ~700KB.
function validateMerchantQrAsset(asset) {
    const m = /^data:(image\/(?:png|jpeg|svg\+xml))(;charset=[^;,]+)?(;base64)?,([\s\S]*)$/i.exec(String(asset).trim());
    if (!m)
        throw (0, exports.paymentErr)(400, 'INVALID_QR_ASSET', 'merchantQrAsset must be a png/jpeg/svg data URL');
    const mime = m[1].toLowerCase();
    const isBase64 = !!m[3];
    const payload = m[4];
    if (mime !== 'image/svg+xml' && !isBase64)
        throw (0, exports.paymentErr)(400, 'INVALID_QR_ASSET', 'png/jpeg merchantQrAsset must be base64');
    let decodedBytes;
    let svgText = null;
    if (isBase64) {
        const clean = payload.replace(/\s/g, '');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean))
            throw (0, exports.paymentErr)(400, 'INVALID_QR_ASSET', 'merchantQrAsset base64 payload is invalid');
        const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
        decodedBytes = Math.floor(clean.length * 3 / 4) - padding; // approx decoded size
        if (mime === 'image/svg+xml')
            svgText = Buffer.from(clean, 'base64').toString('utf8');
    }
    else {
        try {
            svgText = decodeURIComponent(payload);
        }
        catch {
            throw (0, exports.paymentErr)(400, 'INVALID_QR_ASSET', 'merchantQrAsset svg payload is invalid');
        }
        decodedBytes = Buffer.byteLength(svgText, 'utf8');
    }
    if (decodedBytes > MAX_QR_ASSET_BYTES)
        throw (0, exports.paymentErr)(400, 'QR_ASSET_TOO_LARGE', 'merchantQrAsset must be at most 700KB decoded');
    if (mime === 'image/svg+xml') {
        const clean = sanitizeSvg(svgText || '');
        if (!/<svg[\s>]/i.test(clean))
            throw (0, exports.paymentErr)(400, 'INVALID_QR_ASSET', 'merchantQrAsset svg payload has no <svg> element');
        return { asset: 'data:image/svg+xml;base64,' + Buffer.from(clean, 'utf8').toString('base64'), mime };
    }
    return { asset: `data:${mime};base64,${payload.replace(/\s/g, '')}`, mime };
}
// Merge + validate an admin paymentConfig update against the stored config.
// Returns the full config subdoc to persist. merchant_intent is rejected
// unless the merged config has intent enabled + verified + provider named —
// this gate is what stops intent links being switched on for a personal VPA.
function mergePaymentConfig(existing, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw (0, exports.paymentErr)(400, 'INVALID_PAYMENT_CONFIG', 'paymentConfig must be an object');
    const cur = existing?.toObject ? existing.toObject() : (existing || {});
    const next = { ...cur };
    if (input.paymentMode !== undefined) {
        if (!['manual_qr', 'merchant_intent'].includes(input.paymentMode))
            throw (0, exports.paymentErr)(400, 'INVALID_PAYMENT_MODE', "paymentMode must be 'manual_qr' or 'merchant_intent'");
        next.paymentMode = input.paymentMode;
    }
    for (const k of ['recipientVpa', 'registeredName', 'providerName', 'merchantMcc'])
        if (input[k] !== undefined)
            next[k] = input[k] == null ? undefined : String(input[k]).trim() || undefined;
    if (next.merchantMcc !== undefined && !/^\d{4}$/.test(next.merchantMcc))
        throw (0, exports.paymentErr)(400, 'INVALID_MCC', 'merchantMcc must be the genuine 4-digit mc from the merchant QR');
    for (const k of ['merchantIntentEnabled', 'verifiedMerchantConfiguration'])
        if (input[k] !== undefined)
            next[k] = !!input[k];
    if (input.merchantQrAsset !== undefined) {
        if (input.merchantQrAsset == null || String(input.merchantQrAsset).trim() === '') {
            next.merchantQrAsset = undefined;
            next.merchantQrMime = undefined;
        }
        else {
            const v = validateMerchantQrAsset(String(input.merchantQrAsset));
            next.merchantQrAsset = v.asset;
            next.merchantQrMime = v.mime;
        }
    }
    if (input.autoConfirmMode !== undefined) {
        if (!['BOTH_SIDES', 'OBSERVER_ONLY', 'MANUAL_ONLY'].includes(input.autoConfirmMode))
            throw (0, exports.paymentErr)(400, 'INVALID_AUTO_CONFIRM_MODE', "autoConfirmMode must be BOTH_SIDES, OBSERVER_ONLY or MANUAL_ONLY");
        next.autoConfirmMode = input.autoConfirmMode;
    }
    (0, gateway_service_1.mergeGatewayConfig)(next, input, exports.paymentErr); // optional gateway, band default
    next.paymentMode = next.paymentMode || 'manual_qr';
    next.merchantIntentEnabled = !!next.merchantIntentEnabled;
    next.verifiedMerchantConfiguration = !!next.verifiedMerchantConfiguration;
    if (next.paymentMode === 'merchant_intent' &&
        !(next.merchantIntentEnabled && next.verifiedMerchantConfiguration && next.providerName))
        throw (0, exports.paymentErr)(400, 'MERCHANT_CONFIG_INCOMPLETE', 'merchant_intent requires merchantIntentEnabled, verifiedMerchantConfiguration and providerName — complete merchant onboarding with your provider/bank first');
    next.updatedAt = new Date();
    return next;
}
// ── attempt helpers ─────────────────────────────────────────────────────────
// Authoritative amount: booking total (rupees) -> integer paise.
// Payable NOW: extended paid booking me sirf extraDue (₹22), total dobara nahi.
const amountPaiseOf = (b) => (b?.extraDue || 0) > 0 ? Math.round(+b.extraDue * 100) :
    b?.total != null ? Math.round(+b.total * 100) : Math.round(+b?.totalPaise || 0);
exports.amountPaiseOf = amountPaiseOf;
const amountDueOf = (b) => (0, exports.amountPaiseOf)(b) / 100;
exports.amountDueOf = amountDueOf;
function bookingSummary(b) {
    const st = b.stationId && typeof b.stationId === 'object' ? b.stationId : null;
    const ct = b.consoleTypeId && typeof b.consoleTypeId === 'object' ? b.consoleTypeId : null;
    return { id: String(b._id), code: b.code, total: b.total, amountDue: (0, exports.amountDueOf)(b), paidAmount: Math.max(0, (b.total || 0) - (0, exports.amountDueOf)(b)), extraDue: b.extraDue || 0, amountPaise: (0, exports.amountPaiseOf)(b),
        status: b.status, paymentStatus: b.paymentStatus, date: b.date, start: b.start, end: b.end,
        // NOVYX Pay checkout summary (spec §5): jo field hai wahi jata hai.
        stationName: st?.name || undefined, consoleName: ct?.name || undefined,
        experienceName: b.experienceNameSnapshot || b.experienceName || undefined,
        // Console + game breakup (payment summary ke liye, page waisa hi compact).
        gameName: b.gameNameSnapshot || undefined,
        consoleRatePerHour: b.consoleRatePaise != null ? b.consoleRatePaise / 100 : undefined,
        gameRatePerHour: b.gameRatePaise != null ? b.gameRatePaise / 100 : undefined,
        ratePerHourPerPerson: b.pricePerHourPerPersonPaise != null ? b.pricePerHourPerPersonPaise / 100 : undefined,
        playerCount: b.playerCount || 1, durationHours: b.durationHours,
        durationMinutes: b.durationMinutes,
        subtotalPaise: b.subtotalPaise ?? (b.subtotal != null ? Math.round(b.subtotal * 100) : undefined),
        discountPaise: b.discountPaise ?? (b.discount != null ? Math.round(b.discount * 100) : 0),
        couponCode: b.couponCode || undefined, source: b.source };
}
async function latestAttempt(bookingId) {
    return models_1.PaymentAttempt.findOne({ bookingId }).sort({ createdAt: -1 });
}
async function activeAttempt(bookingId) {
    return models_1.PaymentAttempt.findOne({ bookingId, status: { $in: exports.ACTIVE_ATTEMPT_STATUSES } }).sort({ createdAt: -1 });
}
// ── provider adapter hook ───────────────────────────────────────────────────
// Default provider is manual UPI (current flow). YouPI is used only when
// YOUPI_ENABLED=true with full config (env.youpiEnabled). Gateway creation
// failure NEVER breaks the manual QR flow: the attempt stays manual_upi and
// the failure is recorded in failureReason for admin visibility.
function resolvePaymentProvider() {
    return env_1.env.youpiEnabled ? new youpi_adapter_1.YouPiAdapter() : manual_upi_adapter_1.manualUpiAdapter;
}
async function attachGatewayToAttempt(attempt, booking, provider = resolvePaymentProvider()) {
    if (provider.name === 'manual_upi' || !provider.isEnabled()) {
        if (!attempt.gatewayPaymentId)
            attempt.paymentProvider = 'manual_upi';
        return { attached: false, provider: 'manual_upi' };
    }
    try {
        const r = await provider.createPayment({
            attemptId: String(attempt._id), bookingId: String(booking._id),
            bookingCode: booking.code, amountPaise: attempt.amountPaise,
            currency: 'INR', method: 'MANUAL_UPI'
        });
        attempt.paymentProvider = 'youpi';
        attempt.merchantId = r.merchantId;
        attempt.gatewayPaymentId = r.gatewayPaymentId;
        attempt.gatewayOrderId = r.gatewayOrderId;
        attempt.gatewayCheckoutUrl = r.checkoutUrl;
        attempt.gatewayStatus = r.gatewayStatus;
        attempt.gatewayUpdatedAt = new Date();
        attempt.currency = r.currency;
        attempt.paymentMethod = r.paymentMethod;
        attempt.idempotencyKey = attempt.idempotencyKey || String(attempt._id);
        attempt.failureReason = undefined;
        await attempt.save();
        return { attached: true, provider: 'youpi' };
    }
    catch (e) {
        const code = e instanceof payment_provider_interface_1.PaymentProviderError ? e.code : 'UNKNOWN';
        if (!attempt.gatewayPaymentId) {
            attempt.paymentProvider = 'manual_upi'; // manual QR flow continues
            attempt.gatewayStatus = 'CREATE_FAILED';
        }
        attempt.failureReason = `YOUPI_${code}: ${String(e?.message || e).slice(0, 280)}`;
        try {
            await attempt.save();
        }
        catch { /* attempt already persisted; QR flow unaffected */ }
        return { attached: false, provider: 'manual_upi', error: attempt.failureReason };
    }
}
// Exact amount (owner order 2026-12-19): payable = base amount hi hoga,
// unique paise offset NAHI (₹1.00 / ₹70.00, ₹1.05 jaisa nahi). Auto-confirm
// exact amount match par chalega; same amount ki multiple active booking ho
// to ambiguity -> admin review (connect.service). Export compat ke liye rakha.
async function allocateUniquePaise(_baseAmountPaise, _now = new Date()) {
    return 0;
}
// Purana awaiting attempt (offset wala, claim nahi hua) exact amount par
// normalize karo taaki payment page par ₹1.05 ki jagah ₹1.00 dikhe.
async function normalizeExactAmount(attempt, booking) {
    if (!attempt || attempt.status !== 'awaiting_payment' || attempt.claimedAt)
        return attempt;
    const base = attempt.baseAmountPaise ?? (0, exports.amountPaiseOf)(booking);
    if (attempt.amountPaise !== base || attempt.uniqueOffsetPaise !== 0) {
        attempt.amountPaise = base;
        attempt.baseAmountPaise = base;
        attempt.uniqueOffsetPaise = 0;
        await attempt.save();
    }
    return attempt;
}
async function createAttempt(booking, config, now = new Date(), provider, attachGateway = true) {
    const attemptId = new mongoose_1.Types.ObjectId();
    const baseAmountPaise = (0, exports.amountPaiseOf)(booking);
    const uniqueOffsetPaise = await allocateUniquePaise(baseAmountPaise, now);
    const attempt = await models_1.PaymentAttempt.create({
        _id: attemptId,
        bookingId: booking._id, customerId: booking.userId,
        amountPaise: baseAmountPaise + uniqueOffsetPaise,
        baseAmountPaise, uniqueOffsetPaise,
        recipientVpaSnapshot: config.recipientVpa || undefined,
        receivingAccountId: config.recipientVpa && /navi/i.test(config.recipientVpa) ? 'navi' : (config.recipientVpa || undefined),
        recipientNameSnapshot: config.registeredName || undefined,
        paymentMode: config.paymentMode,
        paymentProvider: 'manual_upi',
        currency: 'INR', paymentMethod: 'MANUAL_UPI',
        verificationStatus: 'unverified', reconciliationStatus: 'none',
        idempotencyKey: String(attemptId),
        status: 'awaiting_payment',
        expiresAt: new Date(now.getTime() + exports.PAYMENT_ATTEMPT_TTL_MS),
        merchantOrderId: booking.code,
        expectedAmountPaise: baseAmountPaise + uniqueOffsetPaise,
        holdExpiresAt: new Date(now.getTime() + exports.PAYMENT_ATTEMPT_TTL_MS),
        specStatus: 'AWAITING_PAYMENT',
    });
    if (attachGateway)
        await attachGatewayToAttempt(attempt, booking, provider);
    return attempt;
}
// Expire an unclaimed attempt past its window and release the slot: booking
// pending -> expired, unpaid -> paymentStatus failed. Claimed attempts
// (verification_pending/reconciliation_required) never expire here.
async function expireAttemptIfNeeded(booking, attempt, now = new Date()) {
    if (!attempt || attempt.status !== 'awaiting_payment' || attempt.claimedAt)
        return false;
    if (!attempt.expiresAt || new Date(attempt.expiresAt).getTime() > now.getTime())
        return false;
    attempt.status = 'expired';
    attempt.specStatus = 'EXPIRED';
    await attempt.save();
    if (booking.status === 'pending')
        booking.status = 'expired';
    if (booking.status === 'expired' && ['upi_pending', 'pending'].includes(booking.paymentStatus))
        booking.paymentStatus = 'failed';
    booking.version = (booking.version || 1) + 1;
    await booking.save();
    return true;
}
// POST /api/bookings/:id/payment-attempt core. Idempotent: an existing active
// attempt is returned as-is (same expiry, same snapshot). Returns
// {attempt,config,expired} — expired=true means the window lapsed unclaimed
// and the route answers 410 ATTEMPT_EXPIRED.
async function getOrCreatePaymentAttempt(booking, parlor, now = new Date(), deps = {}) {
    const config = resolvePaymentConfig(parlor);
    if (booking.paymentStatus === 'paid')
        return { attempt: await latestAttempt(booking._id), config, expired: false, alreadyPaid: true };
    const active = await activeAttempt(booking._id);
    if (active) {
        await normalizeExactAmount(active, booking);
        if (await expireAttemptIfNeeded(booking, active, now))
            return { attempt: active, config, expired: true, alreadyPaid: false };
        // Idempotent gateway retry: an awaiting attempt without a gateway
        // session (created before YouPI was enabled, or create failed) retries
        // with the same orderId/idempotency key. No-op when YouPI is disabled.
        if (active.status === 'awaiting_payment' && !active.gatewayPaymentId)
            await attachGatewayToAttempt(active, booking, deps.provider);
        return { attempt: active, config, expired: false, alreadyPaid: false };
    }
    if (booking.status === 'expired' || booking.status === 'payment_failed')
        return { attempt: await latestAttempt(booking._id), config, expired: true, alreadyPaid: false };
    if (!(['upi_pending', 'pending'].includes(booking.paymentStatus) ||
        (booking.paymentStatus === 'pay_at_parlor' && (booking.extraDue || 0) > 0)) ||
        ['cancelled', 'completed'].includes(booking.status))
        throw (0, exports.paymentErr)(400, 'BOOKING_NOT_PAYABLE', `Booking ${booking.code} is not awaiting UPI payment (${booking.status}/${booking.paymentStatus})`);
    if (!config.recipientVpa)
        throw (0, exports.paymentErr)(503, 'CONFIG_MISSING', 'UPI ID is not set yet. Admin can set it in Admin > Settings.');
    const attempt = await createAttempt(booking, config, now, deps.provider);
    if (booking.paymentStatus === 'pending') {
        booking.paymentStatus = 'upi_pending';
        booking.paymentMethod = 'upi';
        booking.version = (booking.version || 1) + 1;
        await booking.save();
    }
    return { attempt, config, expired: false, alreadyPaid: false };
}
// GET /api/bookings/:id/payment-status core: same expiry handling, no create.
async function paymentStatusFor(booking, now = new Date()) {
    let attempt = await activeAttempt(booking._id) || await latestAttempt(booking._id);
    if (attempt)
        await expireAttemptIfNeeded(booking, attempt, now);
    return { attempt, serverNow: now.toISOString(),
        expiresAt: attempt?.expiresAt ? new Date(attempt.expiresAt).toISOString() : null };
}
// ── UTR claim (POST /api/bookings/:id/upi-paid) ─────────────────────────────
// A claim NEVER marks the booking paid — only admin verification does.
function normalizeUtr(raw) {
    return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}
// UPI UTR is a 12-digit numeric reference. New claims that include a UTR
// must match exactly; a legacy alphanumeric reference already stored on the
// same booking stays idempotently re-claimable (purane claims break nahi).
const isValidUtr = (utr) => /^\d{12}$/.test(String(utr || ''));
exports.isValidUtr = isValidUtr;
async function claimUpiPayment(booking, parlor, utrRaw, now = new Date(), utrLast4Raw) {
    // UTR OPTIONAL hai: user sirf "Maine Payment Kar Diya" dabata hai, admin
    // bank/UPI app me paisa check karke Mark Paid karta hai. UTR diya ho to
    // format + duplicate guard lagta hai, na diya ho to claim bina reference ke.
    const utr = normalizeUtr(utrRaw);
    const utrLast4 = String(utrLast4Raw || '').replace(/\D/g, '');
    if (utrLast4 && !/^\d{4}$/.test(utrLast4))
        throw (0, exports.paymentErr)(400, 'INVALID_UTR_LAST4', 'UTR ke last 4 digit hi daalo');
    const existing = await latestAttempt(booking._id);
    const legacySameRef = !!utr && (existing?.transactionReference === utr || booking.paymentReference === utr);
    if (utr && !(0, exports.isValidUtr)(utr) && !legacySameRef)
        throw (0, exports.paymentErr)(400, 'INVALID_UTR', 'UTR 12-digit number hota hai — apni UPI app ki transaction history se sahi 12-digit UTR daalo, ya khaali chhod kar sirf Maine Payment Kar Diya dabao');
    // Idempotent re-claim: claim pehle se recorded hai (UTR ho ya na ho) —
    // dobara dabane se duplicate claim/notification nahi banta.
    if (booking.paymentClaimedAt && existing &&
        ['verification_pending', 'reconciliation_required', 'verified'].includes(existing.status) &&
        (!utr || existing.transactionReference === utr || !existing.transactionReference)) {
        if (utrLast4 && existing.userUtrLast4 !== utrLast4) {
            existing.userUtrLast4 = utrLast4;
            await existing.save();
            booking.userUtrLast4 = utrLast4;
            await booking.save();
        }
        return { booking, attempt: existing, idempotent: true };
    }
    if (booking.paymentStatus === 'paid')
        throw (0, exports.paymentErr)(400, 'ALREADY_PAID', `Booking ${booking.code} is already paid`);
    if (utr) {
        // One UTR = one booking, across both the legacy booking field and attempts.
        const dupBooking = await models_1.Booking.findOne({ paymentReference: utr, _id: { $ne: booking._id } });
        if (dupBooking)
            throw (0, exports.paymentErr)(409, 'DUPLICATE_REFERENCE', 'This UTR is already used for another booking');
        const dupAttempt = await models_1.PaymentAttempt.findOne({ transactionReference: utr, bookingId: { $ne: booking._id } });
        if (dupAttempt)
            throw (0, exports.paymentErr)(409, 'DUPLICATE_REFERENCE', 'This UTR is already used for another booking');
    }
    const config = resolvePaymentConfig(parlor);
    let attempt = await activeAttempt(booking._id);
    if (attempt)
        await normalizeExactAmount(attempt, booking);
    let late = false;
    if (attempt) {
        // Claiming after the 10-min window: money may have moved but the slot
        // hold is gone — reconciliation, not normal verification.
        if (attempt.status === 'awaiting_payment' && attempt.expiresAt &&
            new Date(attempt.expiresAt).getTime() <= now.getTime())
            late = true;
    }
    else if (existing?.status === 'expired') {
        attempt = existing;
        late = true; // reuse the expired attempt as the claim record
    }
    else {
        // No attempt yet (or last one rejected/refunded): create one so the claim
        // is always tracked, even when the booking itself already expired.
        // No gateway session here: the money is already claimed manually.
        attempt = await createAttempt(booking, config, now, undefined, false);
        if (['expired', 'payment_failed', 'cancelled'].includes(booking.status))
            late = true;
    }
    if (['expired', 'payment_failed', 'cancelled'].includes(booking.status))
        late = true;
    if (utr)
        attempt.transactionReference = utr;
    if (utrLast4)
        attempt.userUtrLast4 = utrLast4;
    attempt.claimedAt = now;
    attempt.status = late ? 'reconciliation_required' : 'verification_pending';
    attempt.specStatus = late ? 'RECONCILIATION_REQUIRED' : 'VERIFICATION_PENDING';
    attempt.verificationStatus = 'verification_pending';
    attempt.reconciliationStatus = late ? 'required' : 'pending';
    await attempt.save();
    booking.paymentMethod = 'upi';
    if (utrLast4)
        booking.userUtrLast4 = utrLast4;
    if (utr)
        booking.paymentReference = utr;
    booking.paymentClaimedAt = now;
    if (late) {
        // Release the slot if it was still held; admin reconciliation decides
        // whether the booking can be revived (overlap check) or refunded.
        if (booking.status === 'pending')
            booking.status = 'expired';
        if (['upi_pending', 'pending'].includes(booking.paymentStatus))
            booking.paymentStatus = 'failed';
    }
    else if (booking.paymentStatus === 'pending') {
        booking.paymentStatus = 'upi_pending';
    }
    booking.version = (booking.version || 1) + 1;
    await booking.save();
    await (0, notification_service_1.notify)(String(booking.userId), 'payment', 'UPI payment marked', 'You marked UPI payment for booking ' + booking.code + '. The parlor will verify and confirm it.', String(booking._id)).catch(() => { });
    (0, push_service_1.notifyAdminPush)({ title: 'New UPI payment claim',
        body: `${booking.code} · ${booking.date} ${booking.start} · ₹${booking.total}`,
        url: '/admin/', tag: `claim-${booking._id}` });
    return { booking, attempt, idempotent: false };
}
// ── admin verify / reject / refund / reconcile ──────────────────────────────
// Payment ledger record, created exactly once per booking+reference.
async function ensureCollectionRecord(booking, attempt) {
    const ref = attempt?.transactionReference || attempt?.gatewayPaymentId || booking.paymentReference || undefined;
    const dedupe = { bookingId: booking._id, kind: 'collection', status: 'paid' };
    if (ref)
        dedupe.transactionReference = ref;
    if (await models_1.Payment.findOne(dedupe))
        return;
    await models_1.Payment.create({
        bookingId: booking._id, userId: booking.userId, provider: attempt?.paymentProvider === 'razorpay' ? 'razorpay' : attempt?.paymentProvider === 'jadupe' ? 'jadupe' : 'upi', method: attempt?.paymentProvider === 'razorpay' ? 'Razorpay' : attempt?.paymentProvider === 'jadupe' ? 'JaduPe UPI' : 'UPI', providerOrderId: attempt?.gatewayOrderId, providerPaymentId: attempt?.gatewayPaymentId,
        kind: 'collection', channel: booking.source === 'walkin' ? 'counter' : 'online',
        transactionReference: ref, occurredAt: new Date(),
        amount: attempt ? attempt.amountPaise / 100 : booking.total, status: 'paid',
        idempotencyKey: `upi-verify:${booking._id}:${ref || 'noref'}`,
        meta: { via: 'payment-engine', attemptId: attempt ? String(attempt._id) : undefined },
    });
}
// Overlap guard before reviving an expired booking: another confirmed /
// checked-in / pending-paid booking on the same station+date+time wins.
async function findReconcileConflict(booking) {
    const others = await models_1.Booking.find({
        stationId: booking.stationId, date: booking.date, _id: { $ne: booking._id },
        $or: [{ status: { $in: ['confirmed', 'checked_in'] } },
            { status: 'pending', paymentStatus: 'paid' }],
    }).sort({ startMin: 1 });
    return others.find((o) => (0, time_1.overlaps)(booking.startMin, booking.endMin, o.startMin, o.endMin)) || null;
}
async function verifyPayment(booking, attempt, opts = {}) {
    const createPaymentRecord = opts.createPaymentRecord !== false;
    const notifyUser = opts.notifyUser !== false;
    if (booking.status === 'cancelled')
        throw (0, exports.paymentErr)(422, 'BOOKING_CANCELLED', 'Cancelled booking cannot be verified — refund or reject the claim instead');
    const alreadyVerified = booking.paymentStatus === 'paid' &&
        (!attempt || attempt.status === 'verified');
    // Reviving an expired booking (reconciliation) needs the overlap check;
    // a conflict keeps the attempt in reconciliation_required.
    if (booking.status === 'expired' || booking.status === 'payment_failed') {
        const conflict = await findReconcileConflict(booking);
        if (conflict) {
            if (attempt && attempt.status !== 'reconciliation_required') {
                attempt.status = 'reconciliation_required';
                attempt.specStatus = 'RECONCILIATION_REQUIRED';
                attempt.verificationStatus = 'verification_pending';
                attempt.reconciliationStatus = 'required';
                await attempt.save();
            }
            throw (0, exports.paymentErr)(422, 'RECONCILE_CONFLICT', `Slot ab ${conflict.code} ke paas hai — booking revive nahi ho sakti, refund karo`);
        }
    }
    if (attempt && attempt.status !== 'verified') {
        attempt.status = 'verified';
        attempt.specStatus = 'VERIFIED';
        attempt.receivedAmountPaise = attempt.amountPaise;
        attempt.verificationStatus = 'verified';
        attempt.reconciliationStatus = 'reconciled';
        attempt.verifiedAt = new Date();
        attempt.verifiedBy = opts.verifiedBy || 'admin';
        attempt.rejectionReason = undefined;
        if (!attempt.transactionReference && booking.paymentReference)
            attempt.transactionReference = booking.paymentReference;
        await attempt.save();
    }
    const wasPaid = booking.paymentStatus === 'paid';
    booking.paymentStatus = 'paid';
    booking.extraDue = 0;
    if (attempt?.paymentProvider === 'razorpay')
        booking.paymentMethod = 'razorpay';
    if (['pending', 'expired', 'payment_failed'].includes(booking.status))
        booking.status = 'confirmed';
    if (attempt?.transactionReference && !booking.paymentReference)
        booking.paymentReference = attempt.transactionReference;
    booking.version = (booking.version || 1) + 1;
    await booking.save();
    if (createPaymentRecord)
        await ensureCollectionRecord(booking, attempt);
    if (notifyUser && !alreadyVerified && !wasPaid)
        await (0, notification_service_1.notify)(String(booking.userId), 'payment', 'Payment confirmed', `Payment for booking ${booking.code} is confirmed. Your slot is booked!`, String(booking._id)).catch(() => { });
    return { booking, attempt, idempotent: alreadyVerified };
}
async function rejectPayment(booking, attempt, reason, opts = {}) {
    if (attempt && attempt.status !== 'rejected') {
        attempt.status = 'rejected';
        attempt.specStatus = 'FAILED';
        attempt.verificationStatus = 'rejected';
        attempt.rejectionReason = reason || 'Payment could not be verified';
        await attempt.save();
    }
    // Back to unpaid-pending so the customer can pay again; an expired booking
    // stays expired (slot already released).
    if (booking.paymentStatus === 'upi_pending')
        booking.paymentStatus = 'pending';
    booking.version = (booking.version || 1) + 1;
    await booking.save();
    if (opts.notifyUser !== false)
        await (0, notification_service_1.notify)(String(booking.userId), 'payment', 'UPI payment not received', `We could not verify UPI payment for booking ${booking.code}. Please pay again or contact the parlor.`, String(booking._id)).catch(() => { });
    return { booking, attempt };
}
async function refundPayment(booking, attempt, note) {
    if (attempt && attempt.status !== 'refunded') {
        attempt.status = 'refunded';
        attempt.specStatus = 'REFUNDED';
        attempt.reconciliationStatus = 'reconciled';
        if (note)
            attempt.rejectionReason = note;
        await attempt.save();
    }
    // Booking status stays expired/cancelled; only the money state changes.
    if (['upi_pending', 'pending', 'failed'].includes(booking.paymentStatus))
        booking.paymentStatus = 'refunded';
    booking.version = (booking.version || 1) + 1;
    await booking.save();
    const ref = attempt?.transactionReference || booking.paymentReference || undefined;
    const dedupe = { bookingId: booking._id, kind: 'refund', status: 'paid' };
    if (ref)
        dedupe.transactionReference = ref;
    if (!(await models_1.Payment.findOne(dedupe)))
        await models_1.Payment.create({
            bookingId: booking._id, userId: booking.userId, provider: 'upi', method: 'UPI',
            kind: 'refund', channel: 'online', transactionReference: ref,
            occurredAt: new Date(), amount: attempt ? attempt.amountPaise / 100 : booking.total,
            status: 'paid', idempotencyKey: `upi-refund:${booking._id}:${ref || 'noref'}`,
            meta: { via: 'payment-engine-reconcile', note: note || undefined,
                attemptId: attempt ? String(attempt._id) : undefined },
        });
    await (0, notification_service_1.notify)(String(booking.userId), 'payment', 'UPI payment refunded', `Your UPI payment for booking ${booking.code} has been refunded.`, String(booking._id)).catch(() => { });
    return { booking, attempt };
}
async function reconcilePayment(booking, attempt, action, note) {
    if (action === 'verified')
        return verifyPayment(booking, attempt);
    if (action === 'refunded')
        return refundPayment(booking, attempt, note);
    if (action === 'rejected')
        return rejectPayment(booking, attempt, note);
    throw (0, exports.paymentErr)(400, 'INVALID_ACTION', "action must be 'verified', 'refunded' or 'rejected'");
}
// Admin :id may be a booking id, booking code, or attempt id.
async function resolveAdminPaymentTarget(id) {
    let attempt = null, booking = null;
    if (mongoose_1.Types.ObjectId.isValid(id)) {
        attempt = await models_1.PaymentAttempt.findById(id);
        if (attempt)
            booking = await models_1.Booking.findById(attempt.bookingId);
        if (!booking) {
            booking = await models_1.Booking.findById(id);
        }
    }
    if (!booking)
        booking = await models_1.Booking.findOne({ code: String(id).toUpperCase() });
    if (!booking)
        return null;
    if (!attempt || String(attempt.bookingId) !== String(booking._id))
        attempt = await activeAttempt(booking._id) || await latestAttempt(booking._id);
    return { booking, attempt };
}
// Existing admin mark-paid / reject-payment keep the attempt in sync without
// duplicating the Payment record or user notification those routes already do.
async function syncAttemptVerified(booking, reference) {
    const attempt = await activeAttempt(booking._id) || await latestAttempt(booking._id);
    if (!attempt || attempt.status === 'verified')
        return attempt;
    if (reference && !attempt.transactionReference)
        attempt.transactionReference = reference;
    attempt.status = 'verified';
    attempt.verificationStatus = 'verified';
    attempt.reconciliationStatus = 'reconciled';
    attempt.verifiedAt = new Date();
    attempt.verifiedBy = 'admin';
    attempt.rejectionReason = undefined;
    await attempt.save();
    return attempt;
}
async function syncAttemptRejected(booking, reason) {
    const attempt = await activeAttempt(booking._id) || await latestAttempt(booking._id);
    if (!attempt || attempt.status === 'rejected')
        return attempt;
    attempt.status = 'rejected';
    attempt.verificationStatus = 'rejected';
    attempt.rejectionReason = reason || 'Payment could not be verified';
    await attempt.save();
    return attempt;
}
