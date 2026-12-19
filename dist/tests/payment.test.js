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
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const mongoose_1 = __importStar(require("mongoose"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const payment_service_1 = require("../src/services/payment.service");
const models_1 = require("../src/models");
(0, vitest_1.describe)('buildUpiUri', () => {
    (0, vitest_1.it)('builds pa/pn/am/cu/tn with exactly 2 decimals from integer paise', () => {
        (0, vitest_1.expect)((0, payment_service_1.buildUpiUri)({ pa: 'chandrarai655@naviaxis', pn: 'CHANDRA PRAKASH RAI', amountPaise: 48000, tn: 'PSB123' }))
            .toBe('upi://pay?pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&am=480.00&cu=INR&tn=PSB123');
        (0, vitest_1.expect)((0, payment_service_1.buildUpiUri)({ pa: 'a@okhdfc', pn: 'A', amountPaise: 5050, tn: 'X' })).toContain('am=50.50');
        (0, vitest_1.expect)((0, payment_service_1.buildUpiUri)({ pa: 'a@okhdfc', pn: 'A', amountPaise: 1, tn: 'X' })).toContain('am=0.01');
        (0, vitest_1.expect)((0, payment_service_1.buildUpiUri)({ pa: 'a@okhdfc', pn: 'A', amountPaise: 99999, tn: 'X' })).toContain('am=999.99');
    });
    (0, vitest_1.it)('encodeURIComponent-escapes every value (no & or = injection)', () => {
        const uri = (0, payment_service_1.buildUpiUri)({ pa: 'a@b', pn: 'A&B=C D', amountPaise: 100, tn: 'PSB&mc=1234' });
        (0, vitest_1.expect)(uri).toContain('pn=A%26B%3DC%20D');
        (0, vitest_1.expect)(uri).toContain('tn=PSBmc1234'); // tn alphanumeric only
        (0, vitest_1.expect)(uri.split('&')).toHaveLength(5);
    });
    (0, vitest_1.it)('never emits merchant parameters mc/mid/tr/orgid/sign', () => {
        const uri = (0, payment_service_1.buildUpiUri)({ pa: 'chandrarai655@naviaxis', pn: 'CHANDRA PRAKASH RAI', amountPaise: 5000, tn: 'PSB1' });
        for (const k of ['mc=', 'mid=', 'tr=', 'orgid=', 'sign='])
            (0, vitest_1.expect)(uri).not.toContain(k);
        (0, vitest_1.expect)(uri.match(/pa=/g)).toHaveLength(1);
        (0, vitest_1.expect)(uri.match(/am=/g)).toHaveLength(1);
    });
    (0, vitest_1.it)('Paytm merchant standee payload (pa+pn only) -> ₹1 intent example, no invented params', () => {
        // Owner standee QR decoded payload: upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm
        // (no mc/tr/mid in the authorized payload — none may be added).
        const uri = (0, payment_service_1.buildUpiUri)({ pa: 'paytmqr6igwx2@ptys', pn: 'Paytm', amountPaise: 100, tn: 'PSBTEST1' });
        (0, vitest_1.expect)(uri).toBe('upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSBTEST1');
    });
    (0, vitest_1.it)('tr/url/orgid/sign kabhi nahi, mc sirf genuine 4-digit par', () => {
        const uri = (0, payment_service_1.buildUpiUri)({ pa: 'paytm.s4vfz7k@pty', pn: 'Chandra Prakash Rai', amountPaise: 7003, tn: 'PSB123456' });
        for (const k of ['tr=', 'url=', 'orgid=', 'sign=', 'mc='])
            (0, vitest_1.expect)(uri).not.toContain(k);
        const withMc = (0, payment_service_1.buildUpiUri)({ pa: 'shop@okaxis', pn: 'Shop', amountPaise: 7003, tn: 'PSB1', mc: '5411' });
        (0, vitest_1.expect)(withMc).toContain('&mc=5411&am=70.03');
        (0, vitest_1.expect)((0, payment_service_1.buildUpiUri)({ pa: 'a@b', pn: 'A', amountPaise: 100, tn: 'X', mc: 'fake' })).not.toContain('mc=');
    });
    (0, vitest_1.it)('withAmount + withoutAmount dono query/URI', () => {
        const q = (0, payment_service_1.buildUpiQueries)({ pa: 'chandrarai655@naviaxis', pn: 'CHANDRA PRAKASH RAI', amountPaise: 107, tn: 'PSB-42' });
        (0, vitest_1.expect)(q.withAmountQuery).toBe('pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&am=1.07&cu=INR&tn=PSB42');
        (0, vitest_1.expect)(q.withoutAmountQuery).toBe('pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&cu=INR&tn=PSB42');
        (0, vitest_1.expect)(q.upiUri).toBe('upi://pay?' + q.withAmountQuery);
        (0, vitest_1.expect)(q.upiUriNoAmount).toBe('upi://pay?' + q.withoutAmountQuery);
        for (const k of ['tr=', 'mc=', 'orgid=', 'sign=']) {
            (0, vitest_1.expect)(q.upiUri).not.toContain(k);
            (0, vitest_1.expect)(q.upiUriNoAmount).not.toContain(k);
        }
    });
    (0, vitest_1.it)('rejects missing VPA and non-positive amount', () => {
        (0, vitest_1.expect)(() => (0, payment_service_1.buildUpiUri)({ pa: '', pn: 'A', amountPaise: 100, tn: 'X' })).toThrowError(/UPI ID is not set/);
        (0, vitest_1.expect)(() => (0, payment_service_1.buildUpiUri)({ pa: 'a@b', pn: 'A', amountPaise: 0, tn: 'X' })).toThrowError(/positive/);
    });
});
(0, vitest_1.describe)('resolvePaymentConfig / intentSupported', () => {
    const legacy = { name: 'NOVYX', upiId: 'chandrarai655@naviaxis', upiName: 'CHANDRA PRAKASH RAI' };
    (0, vitest_1.it)('legacy fallback: manual_qr, intent unsupported, no static QR', () => {
        const c = (0, payment_service_1.resolvePaymentConfig)(legacy);
        (0, vitest_1.expect)(c).toMatchObject({ paymentMode: 'manual_qr', recipientVpa: 'chandrarai655@naviaxis',
            registeredName: 'CHANDRA PRAKASH RAI', intentSupported: false, staticQr: false, merchantQrAsset: null });
    });
    (0, vitest_1.it)('registeredName falls back to parlor name; paymentConfig wins over legacy', () => {
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)({ name: 'NOVYX', upiId: 'a@b' }).registeredName).toBe('NOVYX');
        const c = (0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { recipientVpa: 'shop@okaxis', registeredName: 'NOVYX Store' } });
        (0, vitest_1.expect)(c.recipientVpa).toBe('shop@okaxis');
        (0, vitest_1.expect)(c.registeredName).toBe('NOVYX Store');
    });
    (0, vitest_1.it)('intentSupported only when merchant_intent + enabled + verified (all three)', () => {
        const base = { ...legacy, paymentConfig: { paymentMode: 'merchant_intent', merchantIntentEnabled: true,
                verifiedMerchantConfiguration: true, providerName: 'Razorpay' } };
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)(base).intentSupported).toBe(true);
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { ...base.paymentConfig, paymentMode: 'manual_qr' } }).intentSupported).toBe(false);
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { ...base.paymentConfig, merchantIntentEnabled: false } }).intentSupported).toBe(false);
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { ...base.paymentConfig, verifiedMerchantConfiguration: false } }).intentSupported).toBe(false);
        // Personal VPA default state can never support intent:
        (0, vitest_1.expect)((0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { merchantIntentEnabled: true } }).intentSupported).toBe(false);
    });
    (0, vitest_1.it)('staticQr reflects uploaded merchant QR asset', () => {
        const c = (0, payment_service_1.resolvePaymentConfig)({ ...legacy, paymentConfig: { merchantQrAsset: 'data:image/png;base64,iVBORw0KGgo=' } });
        (0, vitest_1.expect)(c.staticQr).toBe(true);
        (0, vitest_1.expect)(c.merchantQrAsset).toContain('data:image/png');
    });
});
(0, vitest_1.describe)('mergePaymentConfig (admin PUT validation)', () => {
    (0, vitest_1.it)('rejects merchant_intent without enabled+verified+provider', () => {
        (0, vitest_1.expect)(() => (0, payment_service_1.mergePaymentConfig)({}, { paymentMode: 'merchant_intent' }))
            .toThrowError(/merchant_intent requires/);
        (0, vitest_1.expect)(() => (0, payment_service_1.mergePaymentConfig)({}, { paymentMode: 'merchant_intent', merchantIntentEnabled: true, verifiedMerchantConfiguration: true }))
            .toThrowError(/merchant_intent requires/);
        const okCfg = (0, payment_service_1.mergePaymentConfig)({}, { paymentMode: 'merchant_intent', merchantIntentEnabled: true,
            verifiedMerchantConfiguration: true, providerName: 'Cashfree' });
        (0, vitest_1.expect)(okCfg.paymentMode).toBe('merchant_intent');
        (0, vitest_1.expect)(okCfg.updatedAt).toBeInstanceOf(Date);
    });
    (0, vitest_1.it)('rejects bad mode; manual_qr always allowed', () => {
        (0, vitest_1.expect)(() => (0, payment_service_1.mergePaymentConfig)({}, { paymentMode: 'intent' })).toThrowError(/paymentMode/);
        (0, vitest_1.expect)((0, payment_service_1.mergePaymentConfig)({}, { paymentMode: 'manual_qr', recipientVpa: ' a@b ' }).recipientVpa).toBe('a@b');
    });
    (0, vitest_1.it)('validates QR asset type/size and sanitizes SVG', () => {
        (0, vitest_1.expect)(() => (0, payment_service_1.validateMerchantQrAsset)('https://example.com/qr.png')).toThrowError(/data URL/);
        (0, vitest_1.expect)(() => (0, payment_service_1.validateMerchantQrAsset)('data:image/gif;base64,R0lGODlh')).toThrowError(/data URL/);
        const big = 'data:image/png;base64,' + Buffer.alloc(701 * 1024, 1).toString('base64');
        (0, vitest_1.expect)(() => (0, payment_service_1.validateMerchantQrAsset)(big)).toThrowError(/700KB/);
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script>' +
            '<a href="javascript:alert(3)"><rect width="10" height="10"/></a></svg>';
        const v = (0, payment_service_1.validateMerchantQrAsset)('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
        const decoded = Buffer.from(v.asset.split(',')[1], 'base64').toString('utf8');
        (0, vitest_1.expect)(v.mime).toBe('image/svg+xml');
        (0, vitest_1.expect)(decoded).not.toContain('<script');
        (0, vitest_1.expect)(decoded).not.toContain('onload');
        (0, vitest_1.expect)(decoded).not.toContain('javascript:');
        (0, vitest_1.expect)(decoded).toContain('<rect');
        const png = (0, payment_service_1.validateMerchantQrAsset)('data:image/png;base64,iVBORw0KGgo=');
        (0, vitest_1.expect)(png.mime).toBe('image/png');
    });
    (0, vitest_1.it)('clearing merchantQrAsset removes asset + mime', () => {
        const c = (0, payment_service_1.mergePaymentConfig)({ merchantQrAsset: 'data:image/png;base64,AA==', merchantQrMime: 'image/png' }, { merchantQrAsset: null });
        (0, vitest_1.expect)(c.merchantQrAsset).toBeUndefined();
        (0, vitest_1.expect)(c.merchantQrMime).toBeUndefined();
    });
});
(0, vitest_1.describe)('payment attempt flow (in-memory Mongo)', () => {
    const parlor = { name: 'NOVYX', upiId: 'chandrarai655@naviaxis', upiName: 'CHANDRA PRAKASH RAI', paymentConfig: {} };
    let seq = 0;
    async function mkBooking(over = {}) {
        seq++;
        return models_1.Booking.create({ code: `PSBPAY${seq}`, userId: new mongoose_1.Types.ObjectId(),
            parlorId: new mongoose_1.Types.ObjectId(), stationId: new mongoose_1.Types.ObjectId(),
            date: '2026-12-20', start: '16:00', end: '17:00', startMin: 960, endMin: 1020,
            total: 50, totalPaise: 5000, paymentStatus: 'upi_pending', status: 'pending',
            paymentMethod: 'upi', qrToken: `paytok-${seq}-${Date.now()}`, ...over });
    }
    let mongod;
    (0, vitest_1.beforeAll)(async () => { mongod = await mongodb_memory_server_1.MongoMemoryServer.create(); await mongoose_1.default.connect(mongod.getUri()); }, 60000);
    (0, vitest_1.afterAll)(async () => { await mongoose_1.default.disconnect(); await mongod.stop(); });
    (0, vitest_1.it)('attempt idempotent -> UTR claim -> verify once; dup UTR 409; reject reopens', async () => {
        {
            const b = await mkBooking();
            const r1 = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
            (0, vitest_1.expect)(r1.expired).toBe(false);
            (0, vitest_1.expect)(r1.attempt.status).toBe('awaiting_payment');
            (0, vitest_1.expect)(r1.attempt.baseAmountPaise).toBe(5000);
            (0, vitest_1.expect)(r1.attempt.amountPaise).toBe(5000 + r1.attempt.uniqueOffsetPaise);
            (0, vitest_1.expect)(r1.attempt.recipientVpaSnapshot).toBe('chandrarai655@naviaxis');
            (0, vitest_1.expect)(new Date(r1.attempt.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60 * 1000);
            const r2 = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
            (0, vitest_1.expect)(String(r2.attempt._id)).toBe(String(r1.attempt._id)); // idempotent
            (0, vitest_1.expect)(await models_1.PaymentAttempt.countDocuments({ bookingId: b._id })).toBe(1);
            // UTR validation: optional, but 12-digit numeric when given
            await (0, vitest_1.expect)((0, payment_service_1.claimUpiPayment)(b, parlor, 'ab-12')).rejects.toMatchObject({ status: 400, code: 'INVALID_UTR' });
            await (0, vitest_1.expect)((0, payment_service_1.claimUpiPayment)(b, parlor, '12345678901')).rejects.toMatchObject({ status: 400, code: 'INVALID_UTR' });
            await (0, vitest_1.expect)((0, payment_service_1.claimUpiPayment)(b, parlor, 'UTR123456789')).rejects.toMatchObject({ status: 400, code: 'INVALID_UTR' });
            (0, vitest_1.expect)((0, payment_service_1.isValidUtr)('402912345678')).toBe(true);
            (0, vitest_1.expect)((0, payment_service_1.isValidUtr)('40291234567')).toBe(false);
            (0, vitest_1.expect)((0, payment_service_1.normalizeUtr)('  4029 1234 5678 ')).toBe('402912345678');
            const claim = await (0, payment_service_1.claimUpiPayment)(b, parlor, ' 4029 1234 5678 ');
            (0, vitest_1.expect)(claim.attempt.status).toBe('verification_pending');
            (0, vitest_1.expect)(claim.attempt.transactionReference).toBe('402912345678');
            (0, vitest_1.expect)(claim.attempt.claimedAt).toBeTruthy();
            (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending'); // Pending Verification, never auto-paid
            (0, vitest_1.expect)(b.paymentReference).toBe('402912345678');
            const again = await (0, payment_service_1.claimUpiPayment)(b, parlor, '402912345678');
            (0, vitest_1.expect)(again.idempotent).toBe(true);
            // same UTR on another booking -> 409
            const b2 = await mkBooking();
            await (0, vitest_1.expect)((0, payment_service_1.claimUpiPayment)(b2, parlor, '402912345678'))
                .rejects.toMatchObject({ status: 409, code: 'DUPLICATE_REFERENCE' });
            // verify: paid + confirmed + exactly one ledger record, idempotent
            const v1 = await (0, payment_service_1.verifyPayment)(b, claim.attempt);
            (0, vitest_1.expect)(b.paymentStatus).toBe('paid');
            (0, vitest_1.expect)(b.status).toBe('confirmed');
            (0, vitest_1.expect)(v1.attempt.status).toBe('verified');
            (0, vitest_1.expect)(v1.attempt.verifiedBy).toBe('admin');
            await (0, payment_service_1.verifyPayment)(b, claim.attempt);
            (0, vitest_1.expect)(await models_1.Payment.countDocuments({ bookingId: b._id, kind: 'collection', status: 'paid' })).toBe(1);
            // reject path: booking back to pending, attempt rejected with reason
            const b3 = await mkBooking();
            const a3 = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b3, parlor)).attempt;
            const c3 = await (0, payment_service_1.claimUpiPayment)(b3, parlor, '402987654321');
            await (0, payment_service_1.rejectPayment)(b3, c3.attempt, 'UTR not found in bank');
            (0, vitest_1.expect)(b3.paymentStatus).toBe('pending');
            (0, vitest_1.expect)(c3.attempt.status).toBe('rejected');
            (0, vitest_1.expect)(c3.attempt.rejectionReason).toBe('UTR not found in bank');
            (0, vitest_1.expect)(String(a3._id)).toBe(String(c3.attempt._id));
        }
    }, 60000);
    (0, vitest_1.it)('no-UTR claim Pending Verification + duplicate tap idempotent; legacy ref re-claim ok', async () => {
        const b = await mkBooking();
        await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        const c = await (0, payment_service_1.claimUpiPayment)(b, parlor, '');
        (0, vitest_1.expect)(c.attempt.status).toBe('verification_pending');
        (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending');
        const again = await (0, payment_service_1.claimUpiPayment)(b, parlor, '');
        (0, vitest_1.expect)(again.idempotent).toBe(true);
        (0, vitest_1.expect)(await models_1.PaymentAttempt.countDocuments({ bookingId: b._id })).toBe(1);
        // legacy alphanumeric ref already stored: same ref re-claim idempotent, new legacy rejected
        const b2 = await mkBooking();
        const a2 = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b2, parlor)).attempt;
        a2.transactionReference = 'OLDREF123';
        a2.status = 'verification_pending';
        await a2.save();
        b2.paymentReference = 'OLDREF123';
        b2.paymentClaimedAt = new Date();
        await b2.save();
        const legacy = await (0, payment_service_1.claimUpiPayment)(b2, parlor, 'OLDREF123');
        (0, vitest_1.expect)(legacy.idempotent).toBe(true);
    }, 60000);
    (0, vitest_1.it)('expiry releases slot; late claim -> reconciliation; conflict 422; refund once', async () => {
        {
            const stationId = new mongoose_1.Types.ObjectId();
            const b = await mkBooking({ stationId });
            const t0 = new Date();
            const r = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor, t0);
            const later = new Date(t0.getTime() + 11 * 60 * 1000);
            const r2 = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor, later);
            (0, vitest_1.expect)(r2.expired).toBe(true);
            (0, vitest_1.expect)(r2.attempt.status).toBe('expired');
            (0, vitest_1.expect)(b.status).toBe('expired');
            (0, vitest_1.expect)(b.paymentStatus).toBe('failed');
            // late UTR claim -> reconciliation_required, booking stays expired
            const claim = await (0, payment_service_1.claimUpiPayment)(b, parlor, '402900001111', later);
            (0, vitest_1.expect)(claim.attempt.status).toBe('reconciliation_required');
            (0, vitest_1.expect)(String(claim.attempt._id)).toBe(String(r.attempt._id));
            (0, vitest_1.expect)(b.status).toBe('expired');
            // slot taken by another confirmed booking -> reconcile verified conflicts
            await mkBooking({ stationId, status: 'confirmed', paymentStatus: 'paid' });
            await (0, vitest_1.expect)((0, payment_service_1.reconcilePayment)(b, claim.attempt, 'verified'))
                .rejects.toMatchObject({ status: 422, code: 'RECONCILE_CONFLICT' });
            (0, vitest_1.expect)(claim.attempt.status).toBe('reconciliation_required');
            // refund: attempt refunded, booking stays expired, one refund record
            await (0, payment_service_1.reconcilePayment)(b, claim.attempt, 'refunded', 'slot gaya, paisa wapas');
            (0, vitest_1.expect)(claim.attempt.status).toBe('refunded');
            (0, vitest_1.expect)(b.status).toBe('expired');
            (0, vitest_1.expect)(b.paymentStatus).toBe('refunded');
            await (0, payment_service_1.reconcilePayment)(b, claim.attempt, 'refunded');
            (0, vitest_1.expect)(await models_1.Payment.countDocuments({ bookingId: b._id, kind: 'refund', status: 'paid' })).toBe(1);
            // reconciliation verified succeeds when slot is free
            const b2 = await mkBooking();
            await (0, payment_service_1.getOrCreatePaymentAttempt)(b2, parlor, t0);
            const c2 = await (0, payment_service_1.claimUpiPayment)(b2, parlor, '402900002222', later);
            (0, vitest_1.expect)(c2.attempt.status).toBe('reconciliation_required');
            await (0, payment_service_1.reconcilePayment)(b2, c2.attempt, 'verified');
            (0, vitest_1.expect)(b2.status).toBe('confirmed');
            (0, vitest_1.expect)(b2.paymentStatus).toBe('paid');
            (0, vitest_1.expect)(c2.attempt.status).toBe('verified');
        }
    }, 60000);
});
// @ts-ignore - plain JS module shared with user-app
const upiApps_js_1 = require("../../user-app/src/upiApps.js");
(0, vitest_1.describe)('UPI app selector URIs (merchant Paytm, ₹1 test)', () => {
    const uri = (0, payment_service_1.buildUpiUri)({ pa: 'paytmqr6igwx2@ptys', pn: 'Paytm', amountPaise: 100, tn: 'PSB123456' });
    (0, vitest_1.it)('generic chooser payload exact', () => {
        (0, vitest_1.expect)(uri).toBe('upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456');
    });
    (0, vitest_1.it)('har app package intent me same payload + browser fallback', () => {
        (0, vitest_1.expect)(upiApps_js_1.UPI_APPS.map((a) => a.name)).toEqual(['GPay', 'PhonePe', 'Paytm', 'BHIM', 'Navi']);
        for (const app of upiApps_js_1.UPI_APPS) {
            const href = (0, upiApps_js_1.androidIntentUrl)(uri, app.pkg);
            (0, vitest_1.expect)(href.startsWith('intent://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456#Intent;scheme=upi;package=' + app.pkg)).toBe(true);
            (0, vitest_1.expect)(href).toContain('S.browser_fallback_url=' + encodeURIComponent(uri));
            (0, vitest_1.expect)(href.endsWith(';end')).toBe(true);
        }
    });
    (0, vitest_1.it)('app scheme variants payload nahi badalte', () => {
        const byName = Object.fromEntries(upiApps_js_1.UPI_APPS.map((a) => [a.name, a]));
        (0, vitest_1.expect)((0, upiApps_js_1.appSchemeUrl)(uri, byName.GPay)).toBe('tez://upi/pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456');
        (0, vitest_1.expect)((0, upiApps_js_1.appSchemeUrl)(uri, byName.PhonePe)).toContain('phonepe://pay?pa=');
        (0, vitest_1.expect)((0, upiApps_js_1.appSchemeUrl)(uri, byName.Paytm)).toContain('paytmmp://pay?pa=');
        (0, vitest_1.expect)((0, upiApps_js_1.appSchemeUrl)(uri, byName.BHIM)).toContain('bhim://pay?pa=');
        (0, vitest_1.expect)((0, upiApps_js_1.appSchemeUrl)(uri, byName.Navi)).toBe(uri); // Navi scheme documented nahi, package intent use hota hai
    });
    (0, vitest_1.it)('non-upi URI as-is rehta hai', () => {
        (0, vitest_1.expect)((0, upiApps_js_1.androidIntentUrl)('https://example.com/pay', 'com.phonepe.app')).toBe('https://example.com/pay');
        (0, vitest_1.expect)((0, upiApps_js_1.androidIntentUrl)('', 'com.phonepe.app')).toBe('');
    });
});
