"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const time_1 = require("../src/utils/time");
const pricing_1 = require("../src/utils/pricing");
const booking_service_1 = require("../src/services/booking.service");
const crypto_1 = __importDefault(require("crypto"));
(0, vitest_1.describe)('slots & overlap', () => { (0, vitest_1.it)('generates hourly slots 10-23', () => { (0, vitest_1.expect)((0, time_1.generateSlots)('10:00', '23:00')).toHaveLength(13); }); (0, vitest_1.it)('detects overlap', () => { (0, vitest_1.expect)((0, time_1.overlaps)(600, 660, 630, 690)).toBe(true); (0, vitest_1.expect)((0, time_1.overlaps)(600, 660, 660, 720)).toBe(false); }); (0, vitest_1.it)('past slot', () => { (0, vitest_1.expect)((0, time_1.isPastSlot)('2020-01-01', '10:00')).toBe(true); }); (0, vitest_1.it)('hold expiry', () => { (0, vitest_1.expect)((0, time_1.holdExpired)(new Date(Date.now() - 1000))).toBe(true); }); });
(0, vitest_1.describe)('coupon & pricing', () => { (0, vitest_1.it)('percent capped', () => { (0, vitest_1.expect)((0, pricing_1.applyCoupon)(1000, { type: 'percent', value: 50, minAmount: 0, maxDiscount: 100 })).toMatchObject({ discount: 100, total: 900 }); }); (0, vitest_1.it)('min amount', () => { (0, vitest_1.expect)((0, pricing_1.applyCoupon)(50, { type: 'percent', value: 10, minAmount: 100 }).valid).toBe(false); }); (0, vitest_1.it)('price', () => { (0, vitest_1.expect)((0, pricing_1.priceFor)(2, 150)).toMatchObject({ subtotal: 300, total: 300 }); }); });
(0, vitest_1.describe)('razorpay signature', () => { (0, vitest_1.it)('verifies real HMAC and rejects fake', () => { const sig = crypto_1.default.createHmac('sha256', 'secret').update('order_1|pay_1').digest('hex'); (0, vitest_1.expect)((0, booking_service_1.verifyRazorpaySignature)('order_1', 'pay_1', sig, 'secret')).toBe(true); (0, vitest_1.expect)((0, booking_service_1.verifyRazorpaySignature)('order_1', 'pay_1', 'f'.repeat(64), 'secret')).toBe(false); }); });
// Concurrency contract: the withLock serialiser in availability.service guarantees only one createHold wins per station+date. Tested here at the lock level without a DB.
const availability_service_1 = require("../src/services/availability.service");
(0, vitest_1.describe)('double-booking lock', () => { (0, vitest_1.it)('serialises simultaneous attempts — only first wins', async () => { let taken = false; const attempt = () => (0, availability_service_1.withLock)('st:test:2026-11-25', async () => { if (taken)
    throw new Error('SLOT_TAKEN'); taken = true; await new Promise(r => setTimeout(r, 20)); return 'ok'; }); const results = await Promise.allSettled([attempt(), attempt()]); (0, vitest_1.expect)(results.filter(r => r.status === 'fulfilled')).toHaveLength(1); (0, vitest_1.expect)(results.filter(r => r.status === 'rejected')).toHaveLength(1); }); });
const pricing_2 = require("../src/utils/pricing");
(0, vitest_1.describe)('ASTRANOVA per-person pricing', () => {
    (0, vitest_1.it)('PS4 70x2x2=280', () => { (0, vitest_1.expect)((0, pricing_2.quotePaise)(pricing_2.EXPERIENCE_RATES.ps4, 2, 2).totalPaise).toBe(28000); });
    (0, vitest_1.it)('PS5 120x2x2=480', () => { (0, vitest_1.expect)((0, pricing_2.quotePaise)(pricing_2.EXPERIENCE_RATES.ps5, 2, 2).totalPaise).toBe(48000); });
    (0, vitest_1.it)('GTA6 200x1x2=400', () => { (0, vitest_1.expect)((0, pricing_2.quotePaise)(pricing_2.EXPERIENCE_RATES.gta6, 1, 2).totalPaise).toBe(40000); });
    (0, vitest_1.it)('Wheel 150x1x2=300', () => { (0, vitest_1.expect)((0, pricing_2.quotePaise)(pricing_2.EXPERIENCE_RATES['steering-wheel'], 1, 2).totalPaise).toBe(30000); });
    (0, vitest_1.it)('WELCOME10 on 480 -> 432', () => { const q = (0, pricing_2.quotePaise)(pricing_2.EXPERIENCE_RATES.ps5, 2, 2, { type: 'percent', value: 10, minAmount: 100, maxDiscount: 100 }); (0, vitest_1.expect)(q.discountPaise).toBe(4800); (0, vitest_1.expect)(q.totalPaise).toBe(43200); });
});
// Batched availability (2026-12-10 live slowness fix): busy intervals are
// fetched once for all stations; intervalFree must match per-slot isFree.
const availability_service_2 = require("../src/services/availability.service");
(0, vitest_1.describe)('batched availability intervalFree', () => {
    const busy = [{ startMin: 720, endMin: 840 }]; // booked 12:00-14:00
    (0, vitest_1.it)('blocks overlapping ranges', () => { (0, vitest_1.expect)((0, availability_service_2.intervalFree)(busy, 660, 780)).toBe(false); (0, vitest_1.expect)((0, availability_service_2.intervalFree)(busy, 780, 900)).toBe(false); (0, vitest_1.expect)((0, availability_service_2.intervalFree)(busy, 720, 840)).toBe(false); });
    (0, vitest_1.it)('allows touching/adjacent ranges', () => { (0, vitest_1.expect)((0, availability_service_2.intervalFree)(busy, 600, 720)).toBe(true); (0, vitest_1.expect)((0, availability_service_2.intervalFree)(busy, 840, 960)).toBe(true); (0, vitest_1.expect)((0, availability_service_2.intervalFree)([], 720, 840)).toBe(true); });
});
const experiences_1 = require("../src/config/experiences");
(0, vitest_1.describe)('experience status control', () => {
    (0, vitest_1.it)('DB status authoritative over config default (GTA6 can activate, PS5 can coming_soon)', () => {
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'active', isActive: true }, (0, experiences_1.defFor)('gta6'))).toBe('active');
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'coming_soon', isActive: true }, (0, experiences_1.defFor)('ps5'))).toBe('coming_soon');
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'hidden', isActive: true }, (0, experiences_1.defFor)('wheel'))).toBe('hidden');
    });
    (0, vitest_1.it)('config default only when no doc; legacy inactive/isActive=false = hidden', () => {
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)(null, (0, experiences_1.defFor)('gta6'))).toBe('coming_soon');
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)(null, (0, experiences_1.defFor)('ps5'))).toBe('active');
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'inactive', isActive: true }, (0, experiences_1.defFor)('ps5'))).toBe('hidden');
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'active', isActive: false }, (0, experiences_1.defFor)('ps5'))).toBe('hidden');
    });
    (0, vitest_1.it)('validates status enum', () => {
        (0, vitest_1.expect)((0, experiences_1.isValidExperienceStatus)('hidden')).toBe(true);
        (0, vitest_1.expect)((0, experiences_1.isValidExperienceStatus)('maintenance')).toBe(true);
        (0, vitest_1.expect)((0, experiences_1.resolveExperienceStatus)({ status: 'maintenance', isActive: true }, (0, experiences_1.defFor)('ps5'))).toBe('maintenance');
        (0, vitest_1.expect)((0, experiences_1.isValidExperienceStatus)('inactive')).toBe(false);
        (0, vitest_1.expect)((0, experiences_1.isValidExperienceStatus)('bogus')).toBe(false);
    });
});
// Returning Google user continuity: same sub/email -> same account, history kept.
const mongoose_1 = __importDefault(require("mongoose"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const google_user_service_1 = require("../src/services/google-user.service");
const models_1 = require("../src/models");
(0, vitest_1.describe)('google returning user', () => {
    (0, vitest_1.it)('second login same sub/email returns same id, bookings preserved, profile not overwritten', async () => {
        const mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        try {
            const first = await (0, google_user_service_1.findOrCreateEmailUser)('  Player@Gmail.com ', 'Player One', 21, undefined, 'google-sub-1');
            await models_1.Booking.collection.insertOne({ code: 'PSBTEST1', userId: first._id, date: '2026-12-20', total: 480, status: 'confirmed' });
            // user customizes profile + sets real phone
            first.name = 'My Custom Name';
            first.phone = '9876543210';
            first.phoneSet = true;
            await first.save();
            const second = await (0, google_user_service_1.findOrCreateEmailUser)('player@gmail.com', 'Player One', undefined, 'https://img.example/a.png', 'google-sub-1');
            (0, vitest_1.expect)(String(second._id)).toBe(String(first._id));
            (0, vitest_1.expect)(second.name).toBe('My Custom Name');
            (0, vitest_1.expect)(second.phone).toBe('9876543210');
            (0, vitest_1.expect)(second.phoneSet).toBe(true);
            (0, vitest_1.expect)(second.avatar).toContain('a.png');
            (0, vitest_1.expect)(await models_1.User.countDocuments({})).toBe(1);
            (0, vitest_1.expect)(await models_1.Booking.countDocuments({ userId: first._id })).toBe(1);
            // email-only path (OTP) also resolves to same account
            const third = await (0, google_user_service_1.findOrCreateEmailUser)('PLAYER@gmail.com');
            (0, vitest_1.expect)(String(third._id)).toBe(String(first._id));
            (0, vitest_1.expect)((0, google_user_service_1.normalizeEmail)('  A@B.COM ')).toBe('a@b.com');
        }
        finally {
            await mongoose_1.default.disconnect();
            await mongod.stop();
        }
    }, 60000);
});
const walkin_service_1 = require("../src/services/walkin.service");
(0, vitest_1.describe)('walk-in QR code (counter only for walk-in)', () => {
    (0, vitest_1.it)('generates 10-char unambiguous codes, unique', () => {
        const a = (0, walkin_service_1.generateWalkinCode)(), b = (0, walkin_service_1.generateWalkinCode)();
        (0, vitest_1.expect)(a).toHaveLength(10);
        (0, vitest_1.expect)(a).toMatch(/^[A-HJ-KM-NP-Z2-9]+$/);
        (0, vitest_1.expect)(a).not.toBe(b);
    });
    (0, vitest_1.it)('validates exact code only (case-insensitive input)', () => {
        const parlor = { walkinCode: 'ABCD2345EF' };
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(parlor, 'ABCD2345EF')).toBe(true);
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(parlor, 'abcd2345ef')).toBe(true);
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(parlor, 'ABCD2345EG')).toBe(false);
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(parlor, '')).toBe(false);
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(parlor, undefined)).toBe(false);
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)({}, 'ABCD2345EF')).toBe(false); // no code set -> counter closed
        (0, vitest_1.expect)((0, walkin_service_1.isValidWalkinCode)(null, 'ABCD2345EF')).toBe(false);
    });
});
// Admin counter ops: mark-paid-and-activate idempotency, activate due flag,
// extend conflict + extra-due collection. Real service code on in-memory Mongo.
const mongoose_2 = require("mongoose");
const models_2 = require("../src/models");
const admin_booking_service_1 = require("../src/services/admin-booking.service");
const push_service_1 = require("../src/services/push.service");
(0, vitest_1.describe)('admin mark-paid/activate/extend', () => {
    const oid = () => new mongoose_2.Types.ObjectId();
    let stationId, userId, parlorId, seq = 0;
    async function mkBooking(over = {}) {
        seq++;
        return models_1.Booking.create({ code: `PSBTESTX${seq}`, userId, parlorId, stationId, date: (0, admin_booking_service_1.istTodayStr)(),
            start: '10:00', end: '12:00', startMin: 600, endMin: 720, durationHours: 2, playerCount: 2,
            pricePerHourPerPersonPaise: 12000, total: 480, totalPaise: 48000,
            paymentStatus: 'upi_pending', status: 'confirmed', qrToken: `tok-${seq}-${Date.now()}`, ...over });
    }
    (0, vitest_1.it)('mark-paid-and-activate: collects once, activates, idempotent retry', async () => {
        const mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        try {
            stationId = oid();
            userId = oid();
            parlorId = oid();
            const b = await mkBooking();
            const r1 = await (0, admin_booking_service_1.markPaidAndActivate)(String(b._id), { method: 'UPI' });
            (0, vitest_1.expect)(r1.activated).toBe(true);
            (0, vitest_1.expect)(r1.alreadyActive).toBe(false);
            (0, vitest_1.expect)(r1.collected).toBe(480);
            (0, vitest_1.expect)(r1.booking.paymentStatus).toBe('paid');
            (0, vitest_1.expect)(r1.booking.status).toBe('checked_in');
            (0, vitest_1.expect)(r1.booking.checkedInAt).toBeTruthy();
            (0, vitest_1.expect)(await models_2.Payment.countDocuments({ bookingId: b._id, status: 'paid', kind: 'collection' })).toBe(1);
            const r2 = await (0, admin_booking_service_1.markPaidAndActivate)(b.code, {}); // by code, retry
            (0, vitest_1.expect)(r2.alreadyActive).toBe(true);
            (0, vitest_1.expect)(r2.collected).toBe(0);
            (0, vitest_1.expect)(await models_2.Payment.countDocuments({ bookingId: b._id, status: 'paid', kind: 'collection' })).toBe(1);
            // cancelled + not-today are 422 with codes
            const c = await mkBooking({ status: 'cancelled', paymentStatus: 'paid' });
            await (0, vitest_1.expect)((0, admin_booking_service_1.markPaidAndActivate)(String(c._id))).rejects.toMatchObject({ status: 422, code: 'BOOKING_CANCELLED' });
            const f = await mkBooking({ date: '2099-01-01', paymentStatus: 'paid' });
            await (0, vitest_1.expect)((0, admin_booking_service_1.markPaidAndActivate)(String(f._id))).rejects.toMatchObject({ status: 422, code: 'NOT_TODAY' });
            // activate alone: pay_at_parlor allowed but due flagged; upi_pending blocked
            const pap = await mkBooking({ paymentStatus: 'pay_at_parlor' });
            const ra = await (0, admin_booking_service_1.activateBooking)(String(pap._id));
            (0, vitest_1.expect)(ra.activated).toBe(true);
            (0, vitest_1.expect)(ra.paymentDue).toBe(true);
            (0, vitest_1.expect)(ra.amountDue).toBe(480);
            const ra2 = await (0, admin_booking_service_1.activateBooking)(String(pap._id));
            (0, vitest_1.expect)(ra2.alreadyActive).toBe(true);
            (0, vitest_1.expect)(ra2.paymentDue).toBe(true);
            const upi = await mkBooking();
            await (0, vitest_1.expect)((0, admin_booking_service_1.activateBooking)(String(upi._id))).rejects.toMatchObject({ status: 422, code: 'PAYMENT_PENDING' });
        }
        finally {
            await mongoose_1.default.disconnect();
            await mongod.stop();
        }
    }, 60000);
    (0, vitest_1.it)('extend: conflict 409 with next booking; success charges snapshot rate, extra due collected once', async () => {
        const mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        try {
            stationId = oid();
            userId = oid();
            parlorId = oid();
            const b = await mkBooking({ status: 'checked_in', paymentStatus: 'paid', checkedInAt: new Date() });
            const next = await mkBooking({ start: '12:00', end: '13:00', startMin: 720, endMin: 780, durationHours: 1, paymentStatus: 'paid' });
            await (0, vitest_1.expect)((0, admin_booking_service_1.extendBooking)(String(b._id), 1)).rejects.toMatchObject({ status: 409, code: 'EXTEND_CONFLICT', nextBookingId: String(next._id) });
            await (0, vitest_1.expect)((0, admin_booking_service_1.extendBooking)(String(b._id), 3)).rejects.toMatchObject({ status: 400, code: 'INVALID_EXTRA_HOURS' });
            // move next booking away -> extend succeeds: 120/hr x 2 players x 1h = 240
            next.startMin = 840;
            next.endMin = 900;
            next.start = '14:00';
            next.end = '15:00';
            await next.save();
            const r = await (0, admin_booking_service_1.extendBooking)(String(b._id), 1);
            (0, vitest_1.expect)(r.extraCharge).toBe(240);
            (0, vitest_1.expect)(r.booking.endMin).toBe(780);
            (0, vitest_1.expect)(r.booking.end).toBe('13:00');
            (0, vitest_1.expect)(r.booking.durationHours).toBe(3);
            (0, vitest_1.expect)(r.booking.total).toBe(720);
            (0, vitest_1.expect)(r.booking.paymentStatus).toBe('pay_at_parlor');
            (0, vitest_1.expect)(r.extraDue).toBe(240);
            // collecting the extension due charges 240 only, stays active, idempotent
            const pay1 = await (0, admin_booking_service_1.markPaidAndActivate)(String(b._id), { method: 'Cash' });
            (0, vitest_1.expect)(pay1.alreadyActive).toBe(true);
            (0, vitest_1.expect)(pay1.collected).toBe(240);
            (0, vitest_1.expect)(pay1.booking.paymentStatus).toBe('paid');
            (0, vitest_1.expect)(pay1.booking.extraDue).toBe(0);
            const pays = await models_2.Payment.find({ bookingId: b._id, status: 'paid' });
            (0, vitest_1.expect)(pays).toHaveLength(1);
            (0, vitest_1.expect)(pays[0].amount).toBe(240);
            const pay2 = await (0, admin_booking_service_1.markPaidAndActivate)(String(b._id), {});
            (0, vitest_1.expect)(pay2.collected).toBe(0);
            (0, vitest_1.expect)(await models_2.Payment.countDocuments({ bookingId: b._id, status: 'paid' })).toBe(1);
            // completed cannot extend
            const done = await mkBooking({ status: 'completed', paymentStatus: 'paid' });
            await (0, vitest_1.expect)((0, admin_booking_service_1.extendBooking)(String(done._id), 1)).rejects.toMatchObject({ status: 422, code: 'CANNOT_EXTEND' });
        }
        finally {
            await mongoose_1.default.disconnect();
            await mongod.stop();
        }
    }, 60000);
    (0, vitest_1.it)('pure helpers: snapshot/fallback rate, touching interval is not a conflict', () => {
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)({ pricePerHourPerPersonPaise: 7000, playerCount: 3, total: 999, durationHours: 9 }, 2)).toBe(420);
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)({ playerCount: 2, total: 480, durationHours: 2 }, 1)).toBe(240); // fallback 120/person/hr
        const others = [{ _id: 'a', startMin: 780, endMin: 840 }, { _id: 'b', startMin: 720, endMin: 780 }];
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'self', 720, 780)?._id).toBe('b');
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'self', 720, 720)).toBeNull();
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)([others[0]], 'self', 720, 780)).toBeNull(); // touches at 780
    });
    (0, vitest_1.it)('web push: VAPID keys generate once + persist; dead endpoint fails soft, no throw', async () => {
        const mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        try {
            const k1 = await (0, push_service_1.getVapidPublicKey)();
            const k2 = await (0, push_service_1.getVapidPublicKey)();
            (0, vitest_1.expect)(k1).toBeTruthy();
            (0, vitest_1.expect)(k2).toBe(k1);
            await models_2.PushSubscription.create({ endpoint: 'https://127.0.0.1:9/push/x', keys: { p256dh: k1, auth: Buffer.alloc(16, 7).toString('base64url') }, deviceId: 'test' });
            const r = await (0, push_service_1.sendAdminPush)({ title: 'Test', body: 'PSBTEST · ₹100', tag: 't1' });
            (0, vitest_1.expect)(r.sent).toBe(0);
            (0, vitest_1.expect)(r.failed).toBe(1);
            (0, vitest_1.expect)(r.pruned).toBe(0); // conn refused != 404/410
            (0, vitest_1.expect)(await models_2.PushSubscription.countDocuments({})).toBe(1);
        }
        finally {
            await mongoose_1.default.disconnect();
            await mongod.stop();
        }
    }, 60000);
});
