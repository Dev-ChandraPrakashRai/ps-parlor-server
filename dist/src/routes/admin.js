"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.admin = void 0;
const express_1 = require("express");
const password_1 = require("../utils/password");
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = require("mongoose");
const models_1 = require("../models");
const env_1 = require("../config/env");
const availability_service_1 = require("../services/availability.service");
const flexible_service_1 = require("../services/flexible.service");
const booking_service_1 = require("../services/booking.service");
const experience_service_1 = require("../services/experience.service");
const experiences_1 = require("../config/experiences");
const notification_service_1 = require("../services/notification.service");
const walkin_service_1 = require("../services/walkin.service");
const admin_booking_service_1 = require("../services/admin-booking.service");
const push_service_1 = require("../services/push.service");
const payment_service_1 = require("../services/payment.service");
const gateway_service_1 = require("../services/gateway.service");
const time_1 = require("../utils/time");
const review_service_1 = require("../services/review.service");
const adminAuth_1 = require("../middleware/adminAuth");
const pinterest_cover_service_1 = require("../services/pinterest-cover.service");
const pricing_1 = require("../utils/pricing");
// ── AUTH (owner rule, Admin Blueprint §3) ───────────────────────────────────
// One FIXED Admin ID + Password, embedded in backend code config
// (src/config/admin.config.ts) — never in the frontend bundle, no signup,
// no reset. Change = edit that file + bump credential version.
// Session = opaque token in HttpOnly cookie, hashed in MongoDB,
// 12h absolute / 2h idle expiry, CSRF header required on mutations.
exports.admin = (0, express_1.Router)();
const ok = (res, d) => res.json({ data: d });
exports.admin.post('/auth/login', adminAuth_1.adminLogin);
exports.admin.get('/auth/session', adminAuth_1.adminSessionInfo);
exports.admin.post('/auth/activity', adminAuth_1.adminActivity);
exports.admin.post('/auth/logout', adminAuth_1.adminLogout);
exports.admin.use(adminAuth_1.requireAdmin);
const todayStr = () => new Date().toISOString().slice(0, 10);
// ── helpers ─────────────────────────────────────────────────────────────────
// Admin screens address bookings by their public code (PSB…) as well as by
// Mongo _id, so every :id route resolves either form.
async function findBookingDoc(id) {
    if (mongoose_1.Types.ObjectId.isValid(id)) {
        const b = await models_1.Booking.findById(id);
        if (b)
            return b;
    }
    return models_1.Booking.findOne({ code: id });
}
const popBooking = (q) => q
    .populate({ path: 'userId', select: 'name phone email' })
    .populate('stationId')
    .populate('consoleTypeId')
    .populate({ path: 'gameIds', select: 'title' });
async function bookingDetail(id) {
    const d = await findBookingDoc(id);
    if (!d)
        return null;
    return popBooking(models_1.Booking.findById(d._id));
}
async function resolveConsoleId(body) {
    if (body.consoleTypeId && mongoose_1.Types.ObjectId.isValid(body.consoleTypeId))
        return body.consoleTypeId;
    const slug = String(body.consoleSlug || body.console || 'ps5').toLowerCase();
    const ct = await models_1.ConsoleType.findOne({ slug });
    return ct ? String(ct._id) : null;
}
const couponFields = (b, kind) => ({ kind, code: (b.code ? String(b.code).toUpperCase() : (kind === 'offer' ? `OFFER-${crypto_1.default.randomBytes(3).toString('hex').toUpperCase()}` : '')), type: b.type || 'percent', value: +(b.value || 0), minAmount: +(b.minAmount || 0), maxDiscount: b.maxDiscount != null ? +b.maxDiscount : undefined, totalLimit: b.totalLimit != null ? +b.totalLimit : (b.usageLimit != null ? +b.usageLimit : undefined), perUserLimit: b.perUserLimit != null ? +b.perUserLimit : 1, startsAt: b.startsAt ? new Date(b.startsAt) : undefined, endsAt: b.endsAt ? new Date(b.endsAt) : undefined, active: b.active != null ? !!b.active : (b.status ? b.status === 'active' : true), title: b.title, description: b.description });
// ── dashboard stats ─────────────────────────────────────────────────────────
// Revenue = money actually taken: PAID Payment records + totals of
// pay-at-parlor bookings that were confirmed/checked-in/completed (that
// cash is collected at the desk). Refunds come from booking.cancel.
exports.admin.get('/stats', async (req, res, next) => {
    try {
        const from = String(req.query.from || todayStr()), to = String(req.query.to || todayStr());
        const dateQ = { date: { $gte: from, $lte: to } };
        const [totalBookings, byStatusRows, paidPays, pap, cancelled, activeStations, totalStations, walkIns, playerRows] = await Promise.all([
            models_1.Booking.countDocuments(dateQ),
            models_1.Booking.aggregate([{ $match: dateQ }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
            models_1.Payment.find({ status: 'paid', createdAt: { $gte: new Date(`${from}T00:00:00`), $lte: new Date(`${to}T23:59:59.999`) } }).select('amount').lean(),
            models_1.Booking.find({ ...dateQ, paymentStatus: 'pay_at_parlor', status: { $in: ['confirmed', 'checked_in', 'completed'] } }).select('total extraDue').lean(),
            models_1.Booking.find({ ...dateQ, status: 'cancelled' }).select('cancel.refundAmount').lean(),
            models_1.GamingStation.countDocuments({ status: 'active', maintenance: false }),
            models_1.GamingStation.countDocuments(),
            models_1.Booking.countDocuments({ ...dateQ, source: 'walkin' }),
            models_1.Booking.aggregate([{ $match: { ...dateQ, status: { $ne: 'cancelled' } } }, { $group: { _id: null, total: { $sum: { $ifNull: ['$playerCount', 1] } } } }]),
        ]);
        const byStatus = {};
        for (const r of byStatusRows)
            byStatus[r._id] = r.count;
        const paidOnline = paidPays.reduce((s, p) => s + (p.amount || 0), 0);
        // Counter DUE hai, collection nahi: extended booking me sirf extraDue.
        const payAtParlor = pap.reduce((s, b) => s + ((b.extraDue || 0) > 0 ? b.extraDue : (b.total || 0)), 0);
        const refunds = cancelled.reduce((s, b) => s + (b.cancel?.refundAmount || 0), 0);
        // Collection sirf asal paid Payment records se (₹11 paid + ₹22 due = collection ₹11, ₹44 nahi).
        const revenue = paidOnline;
        const totalPlayers = playerRows[0]?.total || 0;
        ok(res, { from, to, totalBookings, byStatus, revenue, paidOnline, payAtParlor, refunds, netRevenue: revenue - refunds, activeStations, totalStations, walkIns, totalPlayers });
    }
    catch (e) {
        next(e);
    }
});
// ── bookings ────────────────────────────────────────────────────────────────
exports.admin.get('/bookings', async (req, res, next) => {
    try {
        const q = {};
        if (req.query.status)
            q.status = req.query.status;
        if (req.query.date)
            q.date = req.query.date;
        if (req.query.source)
            q.source = req.query.source;
        if (req.query.paymentStatus)
            q.paymentStatus = req.query.paymentStatus;
        const limit = Math.min(1000, Math.max(1, +String(req.query.limit || 1000)));
        let rows = await popBooking(models_1.Booking.find(q).sort({ date: -1, startMin: -1, createdAt: -1 }).limit(limit)).lean();
        const s = String(req.query.search || '').trim().toLowerCase();
        if (s)
            rows = rows.filter((b) => (b.code || '').toLowerCase().includes(s) || (b.userId?.name || '').toLowerCase().includes(s) || (b.userId?.phone || '').includes(s));
        ok(res, rows);
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/bookings/:id', async (req, res, next) => { try {
    const b = await bookingDetail(req.params.id);
    if (!b)
        return res.status(404).json({ error: 'NOT_FOUND' });
    ok(res, b);
}
catch (e) {
    next(e);
} });
// Check-in reuses the customer QR-verify rule (see GET /api/bookings/verify/:token):
// a booking may check in only when it is 'confirmed' and — when the scanned
// token is supplied — its qrToken matches.
exports.admin.post('/bookings/:id/check-in', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND', valid: false });
        if (req.body?.token && req.body.token !== b.qrToken)
            return res.status(400).json({ error: 'TOKEN_MISMATCH', valid: false, message: 'QR token does not match this booking' });
        if (b.status === 'checked_in')
            return res.status(400).json({ error: 'ALREADY_CHECKED_IN', valid: false });
        if (b.status !== 'confirmed')
            return res.status(400).json({ error: 'CANNOT_CHECK_IN', valid: false, message: `Cannot check in a ${b.status} booking` });
        b.status = 'checked_in';
        b.checkedInAt = new Date();
        b.actualStartAt = b.actualStartAt || new Date();
        b.version = (b.version || 1) + 1;
        await b.save();
        await (0, notification_service_1.notify)(String(b.userId), 'checkin', 'Checked in', `You are checked in for booking ${b.code}`, String(b._id));
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/cancel', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        await (0, booking_service_1.cancelBooking)(String(b.userId), String(b._id), req.body?.reason || 'Cancelled by admin');
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/reschedule', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const { date, start, startMin, stationId } = req.body || {};
        if (!date || (start == null && startMin == null))
            return res.status(400).json({ error: 'MISSING_FIELDS', message: 'date and start are required' });
        const startHHMM = start || (0, time_1.toHHMM)(+startMin);
        await (0, booking_service_1.reschedule)(String(b.userId), String(b._id), date, startHHMM, stationId);
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/mark-paid', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return res.status(400).json({ error: 'ALREADY_PAID' });
        const ref = String(req.body?.transactionReference || req.body?.reference || '').trim();
        if (ref) {
            const dup = await models_1.Payment.findOne({ transactionReference: ref, kind: 'collection', status: 'paid' });
            if (dup)
                return res.status(409).json({ error: 'DUPLICATE_REFERENCE', message: 'This UPI reference is already recorded for another payment' });
        }
        const due = (b.extraDue || 0) > 0 ? b.extraDue : b.total;
        b.paymentStatus = 'paid';
        b.extraDue = 0;
        if (b.status === 'pending')
            b.status = 'confirmed';
        if (ref)
            b.paymentReference = ref;
        b.version = (b.version || 1) + 1;
        await b.save();
        await models_1.Payment.create({ bookingId: b._id, userId: b.userId, provider: b.paymentMethod === 'upi' ? 'upi' : 'manual', method: b.paymentMethod === 'upi' ? 'UPI' : (req.body?.method || 'Cash'), kind: 'collection', channel: b.source === 'walkin' ? 'counter' : 'online', transactionReference: ref || undefined, occurredAt: new Date(), amount: due, status: 'paid' });
        await (0, payment_service_1.syncAttemptVerified)(b, ref || undefined);
        await (0, notification_service_1.notify)(String(b.userId), 'payment', 'Payment confirmed', `Payment for booking ${b.code} is confirmed. Your slot is booked!`, String(b._id));
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/complete', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (!['checked_in', 'confirmed'].includes(b.status))
            return res.status(400).json({ error: 'CANNOT_COMPLETE', message: `Cannot complete a ${b.status} booking` });
        if (b.paymentStatus !== 'paid' && b.paymentStatus !== 'pay_at_parlor')
            return res.status(422).json({ error: 'UNPAID_BOOKING', message: 'Collect payment before completing this booking' });
        b.status = 'completed';
        b.actualEndAt = new Date();
        b.releasedAt = new Date();
        b.version = (b.version || 1) + 1;
        await b.save();
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
// Counter one-tap ops (logic + payment-due model in admin-booking.service):
// mark-paid-and-activate collects (upi_pending/pay_at_parlor/pending) AND
// activates in one save, idempotent; activate alone also allows
// pay_at_parlor but reports paymentDue; extend checks station conflicts.
async function bookingOp(res, next, fn) {
    try {
        const r = await fn();
        const { booking, ...rest } = r;
        ok(res, { booking: await bookingDetail(String(booking._id)), ...rest });
    }
    catch (e) {
        if (e?.status && e?.code) {
            const body = { error: e.code, message: e.message };
            if (e.bookingId)
                body.booking = await bookingDetail(e.bookingId).catch(() => null);
            if (e.nextBookingId)
                body.nextBooking = await bookingDetail(e.nextBookingId).catch(() => null);
            return res.status(e.status).json(body);
        }
        next(e);
    }
}
exports.admin.post('/bookings/:id/mark-paid-and-activate', async (req, res, next) => bookingOp(res, next, () => (0, admin_booking_service_1.markPaidAndActivate)(req.params.id, {
    method: req.body?.method, amount: req.body?.amount,
    transactionReference: req.body?.transactionReference || req.body?.reference
})));
exports.admin.post('/bookings/:id/activate', async (req, res, next) => bookingOp(res, next, () => (0, admin_booking_service_1.activateBooking)(req.params.id)));
exports.admin.post('/bookings/:id/extend', async (req, res, next) => bookingOp(res, next, () => (0, admin_booking_service_1.extendBooking)(req.params.id, { extraMinutes: req.body?.extraMinutes, extraHours: req.body?.extraHours }, 'admin', String(req.body?.idempotencyKey || ''))));
exports.admin.post('/bookings/:id/end-early', async (req, res, next) => bookingOp(res, next, () => (0, admin_booking_service_1.endEarly)(req.params.id)));
// ── walk-in booking ─────────────────────────────────────────────────────────
// Find-or-create the customer by phone, then run the exact customer flow
// (createHold → createBookingFromHold) so availability, locking, pricing
// and coupon rules are identical — no duplicated booking logic.
exports.admin.post('/walkin-bookings', async (req, res, next) => {
    try {
        const { name, phone, email, stationId, gameIds, games, couponCode, paymentMethod, paymentStatus, experienceId, startNow, idempotencyKey } = req.body || {};
        let { experienceSlug, date, start, startMin, end, endMin, durationHours } = req.body || {};
        const players = (0, experiences_1.validatePlayerCount)(req.body?.playerCount ?? 1);
        if (!stationId)
            return res.status(400).json({ error: 'MISSING_FIELDS', message: 'stationId required hai' });
        if (idempotencyKey) {
            const existing = await models_1.Booking.findOne({ idempotencyKey });
            if (existing)
                return ok(res, await bookingDetail(String(existing._id)));
        }
        // Start Now: exact server-confirmed IST instant (seconds included).
        const nowIst = (0, flexible_service_1.istParts)();
        if (startNow) {
            date = nowIst.date;
            startMin = nowIst.minutes;
            start = (0, flexible_service_1.fmtMin)(startMin);
        }
        if (!date || (start == null && startMin == null))
            return res.status(400).json({ error: 'MISSING_FIELDS', message: 'date and start are required (ya startNow:true bhejo)' });
        if (!startNow && (!name || !phone))
            return res.status(400).json({ error: 'MISSING_FIELDS', message: 'name aur phone required hai' });
        // Guest walk-in: name/phone optional, shared guest account.
        const digits = String(phone || '').replace(/\D/g, '');
        const norm = digits.length > 10 ? digits.slice(-10) : digits;
        let user = norm ? await models_1.User.findOne({ phone: norm }) : null;
        if (!user)
            user = await models_1.User.create({ name: name || 'Walk-in Guest', phone: norm || '9000000000', phoneSet: !!norm, email: email || undefined, passwordHash: await (0, password_1.hashPassword)(crypto_1.default.randomBytes(16).toString('hex')), role: 'customer' }).catch(async () => models_1.User.findOne({ phone: '9000000000' }));
        const sMin = startMin != null ? +startMin : (0, time_1.toMinutes)(String(start));
        const durH = +durationHours || 1;
        if (![0.5, 1, 1.5, 2, 2.5, 3].includes(durH))
            return res.status(400).json({ error: 'INVALID_DURATION', message: 'Duration 30 min ke steps me 30 min se 3 ghante tak' });
        const eMin = endMin != null ? +endMin : (end && !startNow ? (0, time_1.toMinutes)(String(end)) : sMin + durH * 60);
        let gIds = gameIds;
        if (!gIds && Array.isArray(games) && games.length) {
            const gs = await models_1.Game.find({ title: { $in: games } });
            gIds = gs.map(g => String(g._id));
        }
        if (!experienceId && !experienceSlug) {
            const st = await models_1.GamingStation.findById(stationId).populate('consoleTypeId');
            experienceSlug = st?.consoleTypeId?.slug;
        }
        const quote = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceId, experienceSlug, durationHours: (eMin - sMin) / 60, playerCount: players, couponCode: couponCode || undefined, gameIds: gIds || [] });
        let hold;
        try {
            hold = await (0, availability_service_1.createHold)(String(user._id), stationId, date, sMin, eMin, env_1.env.holdMinutes, { experienceId, experienceSlug, playerCount: quote.playerCount, gameIds: gIds || [], quote, couponCode: quote.couponCode || undefined, startMode: startNow ? 'START_NOW' : 'SCHEDULED', skipPastCheck: !!startNow });
        }
        catch (e) {
            if (e?.code === 'SLOT_TAKEN') {
                // Conflict: offer other stations that fit + this station's next free.
                const parlor = await models_1.Parlor.findOne();
                const flex = await (0, availability_service_1.flexibleAvailability)({ parlorId: String(parlor._id), date, durationMin: eMin - sMin, players }).catch(() => null);
                const alternatives = (flex?.stations || []).filter((x) => x.availableNow || x.earliestStartMin != null)
                    .map((x) => ({ stationId: String(x.station._id), name: x.station.name, availableNow: x.availableNow, earliestStart: x.earliestStart, freeForMinutes: x.freeForMinutes }));
                return res.status(409).json({ error: 'SLOT_TAKEN', message: 'Is station par is time booking hai — dusra station ya agla khaali time chuno', alternatives });
            }
            throw e;
        }
        const payAt = paymentStatus === 'pay_at_parlor' || paymentMethod === 'Pay at Parlor';
        const bk = await (0, booking_service_1.createBookingFromHold)(String(user._id), String(hold._id), { gameIds: gIds, couponCode: couponCode || undefined, payAtParlor: payAt, adminWalkin: true, idempotencyKey: idempotencyKey || undefined });
        bk.source = 'walkin';
        if (paymentStatus === 'paid' || startNow) {
            if (paymentStatus === 'paid') {
                bk.paymentStatus = 'paid';
                await models_1.Payment.create({ bookingId: bk._id, userId: user._id, provider: 'walkin', method: paymentMethod || 'Cash', amount: bk.total, status: 'paid', idempotencyKey: idempotencyKey ? `walkin:${idempotencyKey}` : undefined });
            }
            if (startNow) {
                bk.status = 'checked_in';
                bk.checkedInAt = new Date();
                bk.actualStartAt = bk.scheduledStartAt || new Date();
            }
            else if (paymentStatus === 'paid')
                bk.status = 'confirmed';
        }
        await bk.save();
        await (0, notification_service_1.notify)(String(user._id), 'booking', 'Booking confirmed', `Walk-in booking ${bk.code} on ${bk.date} ${bk.start}`, String(bk._id));
        ok(res, await bookingDetail(String(bk._id)));
    }
    catch (e) {
        next(e);
    }
});
// ── stations ────────────────────────────────────────────────────────────────
exports.admin.get('/stations', async (_req, res, next) => { try {
    ok(res, await models_1.GamingStation.find().populate('consoleTypeId').sort({ name: 1 }));
}
catch (e) {
    next(e);
} });
exports.admin.post('/stations', async (req, res, next) => {
    try {
        const consoleTypeId = await resolveConsoleId(req.body || {});
        if (!consoleTypeId)
            return res.status(400).json({ error: 'CONSOLE_NOT_FOUND', message: 'Unknown console type' });
        const b = req.body;
        const st = await models_1.GamingStation.create({ parlorId: b.parlorId, consoleTypeId, name: b.name, displaySpec: b.displaySpec || b.display, features: b.features || [], image: b.image, status: b.status === 'maintenance' ? 'active' : (b.status || 'active'), maintenance: b.maintenance != null ? !!b.maintenance : b.status === 'maintenance' });
        ok(res, await models_1.GamingStation.findById(st._id).populate('consoleTypeId'));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.put('/stations/:id', async (req, res, next) => {
    try {
        const st = await models_1.GamingStation.findById(req.params.id);
        if (!st)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const b = req.body || {};
        if (b.consoleTypeId || b.consoleSlug || b.console) {
            const cid = await resolveConsoleId(b);
            if (cid)
                st.consoleTypeId = cid;
        }
        for (const k of ['name', 'displaySpec', 'features', 'image', 'parlorId'])
            if (b[k] !== undefined)
                st[k] = b[k];
        if (b.display !== undefined && b.displaySpec === undefined)
            st.displaySpec = b.display;
        if (b.status === 'maintenance') {
            st.maintenance = true;
        }
        else if (b.status !== undefined) {
            st.status = b.status;
            if (b.status === 'active')
                st.maintenance = false;
        }
        if (b.maintenance !== undefined)
            st.maintenance = !!b.maintenance;
        await st.save();
        ok(res, await models_1.GamingStation.findById(st._id).populate('consoleTypeId'));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/stations/:id/status', async (req, res, next) => {
    try {
        const st = await models_1.GamingStation.findById(req.params.id);
        if (!st)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const { status, maintenance } = req.body || {};
        if (status === 'maintenance') {
            st.status = 'maintenance';
            st.maintenance = true;
        }
        else if (status === 'active') {
            st.status = 'active';
            st.maintenance = false;
        }
        else if (status === 'hidden') {
            st.status = 'hidden';
        }
        else if (status === 'inactive') {
            st.status = 'inactive';
        }
        if (maintenance !== undefined)
            st.maintenance = !!maintenance;
        await st.save();
        ok(res, await models_1.GamingStation.findById(st._id).populate('consoleTypeId'));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/stations/:id', async (req, res, next) => {
    try {
        const st = await models_1.GamingStation.findById(req.params.id);
        if (!st)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const active = await models_1.Booking.countDocuments({ stationId: st._id, status: { $in: ['pending', 'confirmed', 'checked_in'] }, date: { $gte: todayStr() } });
        if (active)
            return res.status(409).json({ error: 'STATION_HAS_BOOKINGS', message: 'This station has active/upcoming bookings. Cancel or move them before deleting.' });
        await st.deleteOne();
        ok(res, { deleted: true });
    }
    catch (e) {
        next(e);
    }
});
// ── console types & prices ──────────────────────────────────────────────────
// pricePerHour here is the single source the customer API prices from
// (booking.service priceFor via ConsoleType), so a PUT here immediately
// changes what new customer bookings are charged.
exports.admin.get('/consoles', async (_req, res, next) => { try {
    ok(res, await models_1.ConsoleType.find().sort({ pricePerHour: -1 }));
}
catch (e) {
    next(e);
} });
exports.admin.put('/consoles/:id', async (req, res, next) => {
    try {
        const ct = await models_1.ConsoleType.findById(req.params.id);
        if (!ct)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const b = req.body || {};
        for (const k of ['name', 'description', 'image', 'features', 'status'])
            if (b[k] !== undefined)
                ct[k] = b[k];
        if (b.pricePerHour !== undefined) {
            const p = +b.pricePerHour;
            if (!(p > 0))
                return res.status(400).json({ error: 'INVALID_PRICE', message: 'pricePerHour must be greater than 0' });
            ct.pricePerHour = p;
        }
        await ct.save();
        ok(res, ct);
    }
    catch (e) {
        next(e);
    }
});
// ── games ───────────────────────────────────────────────────────────────────
exports.admin.get('/games', async (_req, res, next) => { try {
    ok(res, (await models_1.Game.find().sort({ title: 1 }).lean()).map((g) => ({ ...g, players: (0, pricing_1.gamePlayersOf)(g) })));
}
catch (e) {
    next(e);
} });
// pricePerHour = console rate ke UPAR extra/hr/person (0 = included).
// status: active | coming_soon | hidden (purana 'inactive' -> hidden).
// consoleSlugs: ps4 | ps5 | wheel (Steering Wheel).
const gameFields = (b) => {
    const rawStatus = b.status || 'active';
    const status = rawStatus === 'inactive' ? 'hidden' : rawStatus;
    const slugs = (b.consoleSlugs || (Array.isArray(b.platforms) ? b.platforms.map((p) => String(p).toLowerCase()) : undefined));
    const players = b.players != null ? Math.min(4, Math.max(1, Math.floor(+b.players || 1))) : undefined;
    return { title: b.title, description: b.description, genre: b.genre, cover: b.cover || b.image, players,
        multiplayer: players != null ? (players === 1 ? '1 player' : players + ' players') : b.multiplayer, featured: b.featured,
        status: ['active', 'coming_soon', 'hidden'].includes(status) ? status : 'active',
        pricePerHour: b.pricePerHour != null ? Math.max(0, Math.round(+b.pricePerHour || 0)) : undefined,
        minPlayers: players ?? (b.minPlayers != null ? Math.max(1, +b.minPlayers || 1) : undefined),
        maxPlayers: players ?? (b.maxPlayers != null ? Math.min(4, Math.max(1, +b.maxPlayers || 4)) : undefined),
        consoleSlugs: Array.isArray(slugs) ? slugs.map((s) => s === 'steering-wheel' ? 'wheel' : String(s)).filter((s) => ['ps4', 'ps5', 'wheel'].includes(s)) : undefined };
};
// GTA VI game <-> GTA6 showcase card ek hi sachai: game extra badle to
// showcase total (PS5 rate + extra) sync, status bhi sync.
async function syncGta6ShowcaseFromGame(g) {
    if (g.slug !== 'gta6')
        return;
    const [parlor, ps5] = await Promise.all([models_1.Parlor.findOne(), models_1.ConsoleType.findOne({ slug: 'ps5' })]);
    const total = (ps5?.pricePerHour || 120) + Math.max(0, +g.pricePerHour || 0);
    if (parlor) {
        parlor.gta6Rate = total;
        await parlor.save();
    }
    await models_1.GamingExperience.updateOne({ slug: 'gta6' }, { $set: { pricePerHourPerPersonPaise: total * 100, status: g.status, isActive: true } });
}
// Cover me Pinterest pin link aaye to photo khud nikalo; direct image link
// waise hi rehta hai. Resolve fail = saaf error, galat cover save nahi hota.
async function resolveCoverField(body) {
    const cover = body?.cover || body?.image;
    if (!cover || !(0, pinterest_cover_service_1.isPinterestPinUrl)(cover))
        return {};
    try {
        return { cover: await (0, pinterest_cover_service_1.resolvePinterestCover)(String(cover)) };
    }
    catch (e) {
        return { error: e instanceof pinterest_cover_service_1.PinterestCoverError ? e.message : 'Pinterest se photo nahi aa payi. Photo ka direct link dalo.' };
    }
}
exports.admin.post('/games/resolve-cover', async (req, res, next) => {
    try {
        const url = String(req.body?.url || '');
        if (!(0, pinterest_cover_service_1.isPinterestPinUrl)(url))
            return res.status(400).json({ error: 'NOT_PINTEREST_PIN', message: 'Ye Pinterest pin link nahi lag raha. Pin khol kar uska link copy karo (pinterest.com/pin/… ya pin.it/…).' });
        ok(res, { cover: await (0, pinterest_cover_service_1.resolvePinterestCover)(url) });
    }
    catch (e) {
        if (e instanceof pinterest_cover_service_1.PinterestCoverError)
            return res.status(400).json({ error: e.code, message: e.message });
        next(e);
    }
});
exports.admin.post('/games', async (req, res, next) => {
    try {
        const rc = await resolveCoverField(req.body || {});
        if ('error' in rc)
            return res.status(400).json({ error: 'PINTEREST_COVER_FAILED', message: rc.error });
        const g = await models_1.Game.create(gameFields({ ...req.body, ...rc }));
        ok(res, g);
    }
    catch (e) {
        next(e);
    }
});
exports.admin.put('/games/:id', async (req, res, next) => {
    try {
        const g = await models_1.Game.findById(req.params.id);
        if (!g)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const rc = await resolveCoverField(req.body || {});
        if ('error' in rc)
            return res.status(400).json({ error: 'PINTEREST_COVER_FAILED', message: rc.error });
        const f = gameFields({ ...req.body, ...rc });
        for (const k of Object.keys(f))
            if (f[k] !== undefined)
                g[k] = f[k];
        await g.save();
        await syncGta6ShowcaseFromGame(g).catch(() => { });
        ok(res, g);
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/games/:id', async (req, res, next) => { try {
    const g = await models_1.Game.findById(req.params.id);
    if (!g)
        return res.status(404).json({ error: 'NOT_FOUND' });
    await g.deleteOne();
    ok(res, { deleted: true });
}
catch (e) {
    next(e);
} });
// ── customers ───────────────────────────────────────────────────────────────
async function customerRow(u) {
    const bs = await models_1.Booking.find({ userId: u._id }).sort({ date: -1, startMin: -1 });
    const spend = bs.filter(b => b.paymentStatus === 'paid').reduce((s, b) => s + (b.total || 0), 0);
    return { user: u, totalBookings: bs.length, totalSpend: spend, lastBooking: bs[0] ? { date: bs[0].date, start: bs[0].start, code: bs[0].code } : null };
}
exports.admin.get('/customers', async (_req, res, next) => {
    try {
        const users = await models_1.User.find({ role: 'customer' }).select('name phone email role status createdAt').sort({ createdAt: -1 });
        ok(res, await Promise.all(users.map(customerRow)));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/customers/:id', async (req, res, next) => {
    try {
        const u = await models_1.User.findById(req.params.id).select('name phone email role status createdAt');
        if (!u)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const row = await customerRow(u);
        const bookings = await popBooking(models_1.Booking.find({ userId: u._id }).sort({ date: -1, startMin: -1 }));
        ok(res, { ...row, bookings });
    }
    catch (e) {
        next(e);
    }
});
// ── coupons & offers ────────────────────────────────────────────────────────
// One Coupon collection backs both, split by `kind` ('coupon' | 'offer').
// The customer app reads the same collection via GET /api/offers.
function couponRoutes(path, kind, match) {
    exports.admin.get(path, async (_req, res, next) => { try {
        ok(res, await models_1.Coupon.find(match).sort({ createdAt: -1 }));
    }
    catch (e) {
        next(e);
    } });
    exports.admin.post(path, async (req, res, next) => { try {
        const c = await models_1.Coupon.create(couponFields(req.body || {}, kind));
        ok(res, c);
    }
    catch (e) {
        next(e);
    } });
    exports.admin.put(`${path}/:id`, async (req, res, next) => {
        try {
            const c = await models_1.Coupon.findById(req.params.id);
            if (!c)
                return res.status(404).json({ error: 'NOT_FOUND' });
            const f = couponFields(req.body || {}, kind);
            for (const k of Object.keys(f))
                if (f[k] !== undefined)
                    c[k] = f[k];
            await c.save();
            ok(res, c);
        }
        catch (e) {
            next(e);
        }
    });
    exports.admin.delete(`${path}/:id`, async (req, res, next) => { try {
        const c = await models_1.Coupon.findById(req.params.id);
        if (!c)
            return res.status(404).json({ error: 'NOT_FOUND' });
        await c.deleteOne();
        ok(res, { deleted: true });
    }
    catch (e) {
        next(e);
    } });
}
couponRoutes('/coupons', 'coupon', { kind: { $ne: 'offer' } });
couponRoutes('/offers', 'offer', { kind: 'offer' });
// ── payments ────────────────────────────────────────────────────────────────
exports.admin.get('/payments', async (req, res, next) => {
    try {
        const q = {};
        if (req.query.status)
            q.status = req.query.status;
        if (req.query.method)
            q.method = req.query.method;
        if (req.query.from || req.query.to) {
            q.createdAt = {};
            if (req.query.from)
                q.createdAt.$gte = new Date(`${req.query.from}T00:00:00`);
            if (req.query.to)
                q.createdAt.$lte = new Date(`${req.query.to}T23:59:59.999`);
        }
        ok(res, await models_1.Payment.find(q).sort({ createdAt: -1 }).limit(Math.min(1000, Math.max(1, +String(req.query.limit || 1000)))).populate({ path: 'bookingId', select: 'code date start total' }).populate({ path: 'userId', select: 'name phone' }).lean());
    }
    catch (e) {
        next(e);
    }
});
// Payment HISTORY delete (owner): sirf Payment entries delete hoti hain,
// Booking records aur unka paymentStatus bilkul nahi chhedte.
function paymentFilterQuery(f = {}) {
    const q = {};
    if (f.status)
        q.status = f.status;
    if (f.kind)
        q.kind = f.kind;
    if (f.method)
        q.method = new RegExp(String(f.method).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    if (f.from || f.to) {
        q.createdAt = {};
        if (f.from)
            q.createdAt.$gte = new Date(`${f.from}T00:00:00`);
        if (f.to)
            q.createdAt.$lte = new Date(`${f.to}T23:59:59.999`);
    }
    return q;
}
// NOVYX PAY V3.0: payment attempts (provider/txn/verification/webhook/
// reconciliation) + spec filters. Unverified kabhi revenue me nahi gina
// jata — revenue sirf status:'paid' Payment records se banta hai (stats).
exports.admin.get('/payment-attempts', async (req, res, next) => {
    try {
        const q = {};
        const filter = String(req.query.filter || '').toLowerCase();
        if (filter === 'verified')
            q.status = 'verified';
        else if (filter === 'pending')
            q.status = { $in: ['awaiting_payment', 'verification_pending'] };
        else if (filter === 'failed')
            q.status = 'rejected';
        else if (filter === 'expired')
            q.status = 'expired';
        else if (filter === 'review')
            q.$or = [{ status: 'reconciliation_required' }, { reconciliationStatus: 'required' }];
        if (req.query.provider)
            q.paymentProvider = String(req.query.provider);
        const rows = await models_1.PaymentAttempt.find(q).sort({ createdAt: -1 })
            .limit(Math.min(500, Math.max(1, +String(req.query.limit || 200))))
            .populate({ path: 'bookingId', select: 'code date start end total status paymentStatus' })
            .populate({ path: 'customerId', select: 'name phone' }).lean();
        const orderIds = rows.map((r) => r.gatewayOrderId).filter(Boolean);
        const events = orderIds.length ? await models_1.WebhookEvent.find({ gatewayOrderId: { $in: orderIds } })
            .sort({ createdAt: -1 }).select('gatewayOrderId status event createdAt').lean() : [];
        const lastEvent = new Map();
        for (const e of events)
            if (!lastEvent.has(e.gatewayOrderId))
                lastEvent.set(e.gatewayOrderId, e);
        ok(res, rows.map((r) => ({ ...r,
            specState: (0, gateway_service_1.specStateOf)(r, r.bookingId),
            webhook: lastEvent.get(r.gatewayOrderId) || null,
            bookingCode: r.bookingId?.code || r.merchantOrderId || '',
            customerName: r.customerId?.name || 'Customer' })));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/payments/all', async (req, res, next) => {
    try {
        if (req.body?.confirm !== 'DELETE ALL')
            return res.status(400).json({ error: 'CONFIRM_REQUIRED', message: 'All delete ke liye confirm bhejo' });
        const r = await models_1.Payment.deleteMany({});
        ok(res, { deleted: r.deletedCount });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/payments/bulk', async (req, res, next) => {
    try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x) => mongoose_1.Types.ObjectId.isValid(String(x))) : null;
        const q = ids && ids.length ? { _id: { $in: ids } } : paymentFilterQuery(req.body?.filter || {});
        if (!ids?.length && !Object.keys(q).length)
            return res.status(400).json({ error: 'FILTER_REQUIRED', message: 'Filtered delete ke liye filter ya ids bhejo' });
        const r = await models_1.Payment.deleteMany(q);
        ok(res, { deleted: r.deletedCount });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/payments/:id', async (req, res, next) => {
    try {
        if (!mongoose_1.Types.ObjectId.isValid(req.params.id))
            return res.status(400).json({ error: 'INVALID_ID' });
        const r = await models_1.Payment.deleteOne({ _id: req.params.id });
        if (!r.deletedCount)
            return res.status(404).json({ error: 'NOT_FOUND' });
        ok(res, { deleted: 1 });
    }
    catch (e) {
        next(e);
    }
});
// Fresh start: wipe bookings/payments/customers, keep setup (stations, games,
// cards, coupons, UPI, walk-in code, settings).
exports.admin.post('/wipe-data', async (req, res, next) => {
    try {
        if (req.body?.confirm !== 'FRESH START')
            return res.status(400).json({ error: 'CONFIRM_REQUIRED', message: 'Fresh start ke liye confirm bhejo' });
        const [b, p, h, n, u, pa] = await Promise.all([models_1.Booking.deleteMany({}), models_1.Payment.deleteMany({}), models_1.BookingHold.deleteMany({}), models_1.Notification.deleteMany({}), models_1.User.deleteMany({ role: 'customer' }), models_1.PaymentAttempt.deleteMany({})]);
        await models_1.Coupon.updateMany({}, { usedCount: 0, usedBy: [] });
        ok(res, { bookings: b.deletedCount, payments: p.deletedCount, paymentAttempts: pa.deletedCount, holds: h.deletedCount, notifications: n.deletedCount, customers: u.deletedCount });
    }
    catch (e) {
        next(e);
    }
});
// ── parlor config (incl. operating hours) ───────────────────────────────────
// Gateway secret kabhi API response me nahi: encrypted field strip karke
// sirf masked/hasSecret view jata hai.
function publicParlor(p) {
    const o = p?.toObject ? p.toObject() : { ...p };
    const pc = { ...(o.paymentConfig || {}) };
    const gw = (0, gateway_service_1.publicGatewayConfig)(pc);
    delete pc.gatewaySecretEnc;
    delete pc.gatewayWebhookSecretEnc;
    delete pc.gatewayKeyId;
    o.paymentConfig = { ...pc, ...gw };
    return o;
}
exports.admin.get('/parlor', async (_req, res, next) => { try {
    const p = await models_1.Parlor.findOne().select('+walkinCode +paymentConfig.gatewaySecretEnc +paymentConfig.gatewayWebhookSecretEnc');
    if (!p)
        return res.status(404).json({ error: 'NOT_FOUND' });
    await (0, walkin_service_1.ensureWalkinCode)(p);
    ok(res, publicParlor(p));
}
catch (e) {
    next(e);
} });
// Walk-in QR: regenerate invalidates the old printed QR/link immediately.
exports.admin.post('/parlor/walkin-code/regenerate', async (_req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne().select('+walkinCode');
        if (!p)
            return res.status(404).json({ error: 'NOT_FOUND' });
        p.walkinCode = (0, walkin_service_1.generateWalkinCode)();
        await p.save();
        ok(res, { walkinCode: p.walkinCode, walkinLink: `${env_1.env.siteUrl.replace(/\/$/, '')}/book?walkin=${p.walkinCode}` });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.put('/parlor', async (req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc +paymentConfig.gatewayWebhookSecretEnc');
        if (!p)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const b = req.body || {};
        for (const k of ['name', 'description', 'phone', 'address', 'city', 'lat', 'lng', 'images', 'facilities', 'rules', 'openTime', 'closeTime', 'payAtParlor', 'upiId', 'upiName', 'cancellationPolicy', 'cancelFreeHours', 'bookingHorizonDays', 'slotMinutes', 'status'])
            if (b[k] !== undefined)
                p[k] = b[k];
        // Google review link: khali = abhi nahi mila (/review page search button
        // dikhayega); bhara ho to sahi https URL hona chahiye.
        if (b.reviewUrl !== undefined)
            p.reviewUrl = (0, review_service_1.validateReviewUrl)(b.reviewUrl);
        if (b.openTime && b.closeTime && (0, time_1.toMinutes)(b.openTime) >= (0, time_1.toMinutes)(b.closeTime))
            return res.status(400).json({ error: 'INVALID_HOURS', message: 'openTime must be before closeTime' });
        // Payment engine config (PAYMENT-ENGINE.md): validated/merged in the
        // payment service; merchant_intent is gated on a verified merchant setup.
        // recipientVpa/registeredName mirror into legacy upiId/upiName (and a
        // legacy-only upiId/upiName edit mirrors back) so every reader agrees.
        if (b.paymentConfig !== undefined) {
            p.paymentConfig = (0, payment_service_1.mergePaymentConfig)(p.paymentConfig, b.paymentConfig);
            if (b.paymentConfig.recipientVpa !== undefined)
                p.upiId = p.paymentConfig.recipientVpa;
            if (b.paymentConfig.registeredName !== undefined)
                p.upiName = p.paymentConfig.registeredName;
        }
        else if (b.upiId !== undefined || b.upiName !== undefined) {
            const cur = p.paymentConfig?.toObject ? p.paymentConfig.toObject() : (p.paymentConfig || {});
            p.paymentConfig = { ...cur,
                ...(b.upiId !== undefined ? { recipientVpa: b.upiId || undefined } : {}),
                ...(b.upiName !== undefined ? { registeredName: b.upiName || undefined } : {}),
                updatedAt: new Date() };
        }
        await p.save();
        ok(res, publicParlor(p));
    }
    catch (e) {
        next(e);
    }
});
// ── Shop band (closures): aaj/date full band ya kuch ghante band ──────────
// Default timing (10 AM-10 PM) wahi rehta hai; closure sirf us date/time par
// booking rokta hai. Existing booking se takraaye to pehle warning (409 +
// conflicts), admin confirm kare tabhi save hota hai — booking cancel nahi hoti.
exports.admin.get('/parlor/closures', async (_req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne().select('openTime closeTime closures').lean();
        const today = istToday();
        const list = (p?.closures || []).filter((c) => c.date >= today)
            .sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)
            .map((c) => ({ id: String(c._id), date: c.date, startMin: c.startMin, endMin: c.endMin,
            start: (0, flexible_service_1.fmtMin)(c.startMin), end: (0, flexible_service_1.fmtMin)(c.endMin), fullDay: !!c.fullDay, reason: c.reason || '' }));
        ok(res, { openTime: p?.openTime || '10:00', closeTime: p?.closeTime || '22:00', closures: list });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/parlor/closures', async (req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne();
        if (!p)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const openMin = (0, time_1.toMinutes)(p.openTime || '10:00'), closeMin = (0, time_1.toMinutes)(p.closeTime || '22:00');
        const c = (0, flexible_service_1.validateClosureInput)(req.body || {}, openMin, closeMin);
        const dup = (p.closures || []).some((x) => x.date === c.date && x.startMin === c.startMin && x.endMin === c.endMin);
        if (dup)
            return res.status(409).json({ error: 'CLOSURE_EXISTS', message: 'Ye band pehle se laga hai' });
        const conflicts = await models_1.Booking.find({ date: c.date, status: { $in: ['confirmed', 'checked_in', 'pending'] },
            startMin: { $lt: c.endMin }, endMin: { $gt: c.startMin } }).select('code start end status').sort({ startMin: 1 }).lean();
        if (conflicts.length && !req.body?.confirm)
            return res.status(409).json({ error: 'CLOSURE_CONFLICT',
                message: `Is time par ${conflicts.length} booking pehle se hai — band karne par wo cancel nahi hogi, customer ko khud bataana hoga`,
                conflicts: conflicts.map(b => ({ code: b.code, start: b.start, end: b.end, status: b.status })) });
        p.closures = [...(p.closures || []), { ...c, createdAt: new Date() }];
        await p.save();
        const saved = p.closures[p.closures.length - 1];
        ok(res, { id: String(saved._id), ...c, start: (0, flexible_service_1.fmtMin)(c.startMin), end: (0, flexible_service_1.fmtMin)(c.endMin),
            conflicts: conflicts.map(b => ({ code: b.code, start: b.start, end: b.end })) });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/parlor/closures/:id', async (req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne();
        if (!p)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const before = (p.closures || []).length;
        p.closures = (p.closures || []).filter((c) => String(c._id) !== String(req.params.id));
        if (p.closures.length === before)
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Band wala time nahi mila' });
        await p.save();
        ok(res, { reopened: true });
    }
    catch (e) {
        next(e);
    }
});
// ── Admin Blueprint extensions: occupancy, availability, activity, reports,
//    QR lookup, payment reject/refund, quote, system health ─────────────────
// NOTE (reconciled with actual code): bookings store date + start/end strings
// (Asia/Kolkata wall time) and money in rupees, not UTC timestamps/paise.
// These endpoints derive occupancy/reports from those fields; the shared
// hold+overlap engine remains the double-booking guard (local built-in
// MongoDB is single-node, so multi-document transactions are not available
// locally — see blueprint deviation note in RUN_LOCAL.md).
function istNow() { const n = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })); return n; }
function istToday() { const n = istNow(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; }
function allowedActions(b) {
    const a = [];
    if (b.paymentStatus === 'upi_pending')
        a.push('verify-payment', 'cancel');
    if (b.status === 'confirmed' && b.paymentStatus === 'paid')
        a.push('check-in', 'cancel', 'reschedule');
    if (b.status === 'confirmed' && b.paymentStatus === 'pay_at_parlor')
        a.push('collect-payment', 'check-in', 'cancel', 'reschedule');
    if (b.status === 'checked_in' && b.paymentStatus !== 'paid')
        a.push('collect-payment');
    if (b.status === 'checked_in' && b.paymentStatus === 'paid')
        a.push('complete');
    if (b.status === 'pending' && b.paymentStatus !== 'upi_pending')
        a.push('cancel');
    return a;
}
exports.admin.get('/system/health', async (_req, res) => ok(res, { status: 'ok', databaseConnected: true, serverNow: new Date().toISOString(), istToday: istToday(), version: 'admin-blueprint-1' }));
exports.admin.get('/occupancy', async (req, res, next) => {
    try {
        const date = String(req.query.date || istToday());
        const now = istNow();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const isToday = date === istToday();
        const parlor = await models_1.Parlor.findOne().select('openTime closeTime closures').lean();
        const closeMin = (0, time_1.toMinutes)(parlor?.closeTime || '22:00');
        const closedNow = isToday && (0, flexible_service_1.closuresForDate)(parlor?.closures, date, (0, time_1.toMinutes)(parlor?.openTime || '10:00'), closeMin)
            .some(c => c.startMin <= nowMin && nowMin < c.endMin);
        const stations = await models_1.GamingStation.find().populate('consoleTypeId').sort({ name: 1 }).lean();
        const bookings = await popBooking(models_1.Booking.find({ date, status: { $in: ['confirmed', 'checked_in', 'pending'] } }).sort({ startMin: 1 })).lean();
        const out = stations.map((s) => {
            const mine = bookings.filter((b) => String(b.stationId?._id || b.stationId) === String(s._id));
            const active = mine.find((b) => b.status === 'checked_in');
            const current = isToday ? mine.find((b) => b.status === 'confirmed' && b.startMin <= nowMin && nowMin < b.endMin) : null;
            const next = mine.find((b) => ['confirmed', 'pending'].includes(b.status) && (!isToday || b.startMin > nowMin));
            let state = 'available';
            if (s.maintenance)
                state = 'maintenance';
            else if (s.status !== 'active')
                state = 'inactive';
            else if (active)
                state = (isToday && nowMin >= active.endMin) ? 'overrun' : 'playing';
            else if (current)
                state = 'reserved';
            else if (next && isToday && next.startMin - nowMin <= 15)
                state = 'arriving_soon';
            const busyEnd = (active || current)?.endMin;
            const freeForMinutes = isToday && !active && !current && !closedNow ? Math.max(0, Math.floor((next ? next.startMin : closeMin) - nowMin)) : 0;
            return { station: s, state, activeBooking: active || null, currentBooking: current || null, nextBooking: next || null, acceptingBookings: s.status === 'active' && !s.maintenance,
                freeAt: busyEnd != null ? (0, flexible_service_1.fmtMin)(busyEnd) : null, freeForMinutes,
                canStartNow: freeForMinutes >= 60, nextReservationAt: next ? (0, flexible_service_1.fmtMin)(next.startMin) : null,
                serverNowMin: nowMin };
        });
        ok(res, { date, serverNow: new Date().toISOString(), openTime: parlor?.openTime || '10:00', closeTime: parlor?.closeTime || '22:00', shopClosedNow: closedNow, stations: out });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/availability', async (req, res, next) => {
    try {
        const date = String(req.query.date || istToday());
        const parlor = await models_1.Parlor.findOne();
        const open = (0, time_1.toMinutes)(parlor?.openTime || '10:00'), close = (0, time_1.toMinutes)(parlor?.closeTime || '22:00');
        const closed = (0, flexible_service_1.closuresForDate)(parlor?.closures, date, open, close);
        const stations = await models_1.GamingStation.find().populate('consoleTypeId').sort({ name: 1 });
        const bookings = await models_1.Booking.find({ date, status: { $in: ['confirmed', 'checked_in', 'pending'] } });
        const now = istNow();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const isToday = date === istToday();
        const out = stations.map((s) => {
            const slots = [];
            for (let m = open; m < close; m += 60) {
                const hits = bookings.filter((b) => String(b.stationId) === String(s._id) && m < b.endMin && b.startMin < m + 60);
                const bookedMinutes = hits.reduce((sum, b) => sum + Math.max(0, Math.min(m + 60, b.endMin) - Math.max(m, b.startMin)), 0);
                let state = 'available';
                if (s.maintenance)
                    state = 'maintenance';
                else if (s.status !== 'active')
                    state = 'inactive';
                else if (isToday && m + 60 <= nowMin)
                    state = 'past';
                else if (closed.some(c => m < c.endMin && c.startMin < m + 60))
                    state = 'closed';
                else if (bookedMinutes >= 60)
                    state = 'reserved';
                else if (bookedMinutes > 0)
                    state = 'partial';
                slots.push({ start: (0, time_1.toHHMM)(m), end: (0, time_1.toHHMM)(m + 60), startMin: m, endMin: m + 60, state,
                    bookedMinutes: Math.round(bookedMinutes), freeMinutes: 60 - Math.round(bookedMinutes),
                    bookedTill: hits.length ? (0, flexible_service_1.fmtMin)(Math.max(...hits.map((b) => b.endMin))) : null });
            }
            const busy = bookings.filter((b) => String(b.stationId) === String(s._id))
                .map((b) => ({ startMin: b.startMin, endMin: b.endMin, start: (0, flexible_service_1.fmtMin)(b.startMin), end: (0, flexible_service_1.fmtMin)(b.endMin), kind: b.status === 'checked_in' ? 'active' : 'reserved', code: b.code }));
            return { stationId: String(s._id), name: s.name, console: s.consoleTypeId, pricePerHour: s.consoleTypeId?.pricePerHour, acceptingBookings: s.status === 'active' && !s.maintenance, slots, busy };
        });
        ok(res, { date, timezone: 'Asia/Kolkata', serverNow: new Date().toISOString(), stations: out });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/stations/timeline', async (req, res, next) => {
    try {
        const date = String(req.query.date || istToday());
        const parlor = await models_1.Parlor.findOne().select('openTime closeTime closures').lean();
        const stations = await models_1.GamingStation.find().populate('consoleTypeId').sort({ name: 1 });
        const busyMap = await (0, availability_service_1.busyByStation)(stations.map((x) => String(x._id)), date);
        const bookings = await popBooking(models_1.Booking.find({ date, status: { $in: ['confirmed', 'checked_in', 'pending'] } }).sort({ startMin: 1 }));
        ok(res, { date, timezone: 'Asia/Kolkata', serverNow: new Date().toISOString(), openTime: parlor?.openTime || '10:00', closeTime: parlor?.closeTime || '22:00', closures: (0, flexible_service_1.closuresForDate)(parlor?.closures, date, (0, time_1.toMinutes)(parlor?.openTime || '10:00'), (0, time_1.toMinutes)(parlor?.closeTime || '22:00')).map(c => ({ ...c, start: (0, flexible_service_1.fmtMin)(c.startMin), end: (0, flexible_service_1.fmtMin)(c.endMin) })),
            stations: stations.map((st) => ({ station: st,
                intervals: (busyMap.get(String(st._id)) || []).map(b => ({ ...b, start: (0, flexible_service_1.fmtMin)(b.startMin), end: (0, flexible_service_1.fmtMin)(b.endMin) })),
                bookings: bookings.filter((b) => String(b.stationId?._id || b.stationId) === String(st._id)) })) });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/activity', async (_req, res, next) => {
    try {
        const bs = await popBooking(models_1.Booking.find().sort({ createdAt: -1 }).limit(20));
        const ps = await models_1.Payment.find({ status: 'paid' }).sort({ createdAt: -1 }).limit(20).populate({ path: 'bookingId', select: 'code' });
        const items = [
            ...bs.map((b) => ({ type: 'booking', at: b.createdAt, text: `Booking ${b.code} · ${b.userId?.name || 'Customer'} · ${b.date} ${b.start} · ₹${b.total} · ${b.status}/${b.paymentStatus}` })),
            ...ps.map((p) => ({ type: 'payment', at: p.createdAt, text: `${p.kind === 'refund' ? 'Refund' : 'Payment'} ₹${p.amount} · ${p.method || ''} · ${p.bookingId?.code || ''}` })),
        ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 30);
        ok(res, { items });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.get('/reports', async (req, res, next) => {
    try {
        const to = String(req.query.to || istToday());
        const from = String(req.query.from || to);
        const pays = await models_1.Payment.find({ status: 'paid', createdAt: { $gte: new Date(`${from}T00:00:00+05:30`), $lte: new Date(`${to}T23:59:59+05:30`) } });
        const collections = pays.filter((p) => p.kind !== 'refund');
        const refunds = pays.filter((p) => p.kind === 'refund');
        const sum = (arr) => arr.reduce((s, p) => s + (p.amount || 0), 0);
        const bookings = await models_1.Booking.find({ date: { $gte: from, $lte: to } });
        const byDay = {};
        for (const p of collections) {
            const d = new Date(p.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
            byDay[d] = (byDay[d] || 0) + (p.amount || 0);
        }
        const hourly = {};
        for (const b of bookings) {
            if (b.status !== 'cancelled')
                hourly[b.start] = (hourly[b.start] || 0) + 1;
        }
        const gameCount = {};
        const allGames = await models_1.Game.find();
        const gname = {};
        allGames.forEach((g) => gname[String(g._id)] = g.title);
        for (const b of bookings)
            for (const gid of (b.gameIds || []))
                gameCount[gname[String(gid)] || 'Game'] = (gameCount[gname[String(gid)] || 'Game'] || 0) + 1;
        const stations = await models_1.GamingStation.find();
        const stationUtil = stations.map((s) => { const mins = bookings.filter((b) => String(b.stationId) === String(s._id) && b.status !== 'cancelled').reduce((sum2, b) => sum2 + (b.endMin - b.startMin), 0); return { station: s.name, bookedMinutes: mins }; });
        ok(res, { from, to, summary: { gross: sum(collections), cash: sum(collections.filter((p) => /cash/i.test(p.method || ''))), upi: sum(collections.filter((p) => /upi/i.test(p.method || ''))), refunds: sum(refunds), net: sum(collections) - sum(refunds), totalBookings: bookings.length, cancelled: bookings.filter((b) => b.status === 'cancelled').length, walkIns: bookings.filter((b) => b.source === 'walkin').length }, revenueSeries: Object.entries(byDay).sort().map(([date, amount]) => ({ date, amount })), hourlyBookings: Object.entries(hourly).sort().map(([hour, count]) => ({ hour, count })), stationUtilization: stationUtil, gameSelections: Object.entries(gameCount).map(([game, count]) => ({ game, count })).sort((a, b) => b.count - a.count) });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/quote', async (req, res, next) => {
    try {
        const { stationId, durationHours, couponCode, experienceSlug, experienceId, gameIds } = req.body || {};
        const st = await models_1.GamingStation.findById(stationId).populate('consoleTypeId');
        if (!st)
            return res.status(404).json({ error: 'STATION_NOT_FOUND' });
        const hours = +durationHours || 1;
        const players = (0, experiences_1.validatePlayerCount)(req.body?.playerCount ?? 1);
        if (![0.5, 1, 1.5, 2, 2.5, 3].includes(hours))
            return res.status(400).json({ error: 'INVALID_DURATION', message: 'Duration 30 min ke steps me 30 min se 3 ghante tak' });
        const slug = experienceSlug || experienceId || st.consoleTypeId?.slug;
        if (experienceSlug || experienceId)
            await (0, availability_service_1.resolveExperience)(String(slug)); // coming_soon/hidden -> 422
        const consoleRate = slug ? await (0, experience_service_1.ratePerHourFor)(String(slug)) : (st.consoleTypeId?.pricePerHour || 0);
        // Game extra console rate ke upar (sirf active + is console ke games).
        let gameRate = 0, gameName = '';
        if (Array.isArray(gameIds) && gameIds.length) {
            const gs = await models_1.Game.find({ _id: { $in: gameIds } }).lean();
            const key = slug === 'steering-wheel' ? 'wheel' : slug;
            const bad = gs.find((g) => g.status !== 'active' || !(g.consoleSlugs || []).includes(key));
            if (bad)
                return res.status(422).json({ error: 'GAME_UNAVAILABLE', message: bad.title + ' is console par abhi bookable nahi hai' });
            const gameMax = gs.length ? (0, pricing_1.gamePlayersOf)(gs[0]) : null;
            if (gameMax != null && (players < 1 || players > gameMax))
                return res.status(422).json({ error: 'PLAYER_COUNT_INVALID', message: `Is game me 1-${gameMax} players ho sakte hain` });
            gameRate = gs.reduce((s, g) => s + Math.max(0, +g.pricePerHour || 0), 0);
            gameName = gs.map((g) => g.title).join(', ');
        }
        const hourlyRate = consoleRate + gameRate;
        const subtotal = Math.round(hourlyRate * hours * players);
        let discount = 0;
        if (couponCode) {
            const c = await models_1.Coupon.findOne({ code: String(couponCode).toUpperCase(), active: true });
            if (c) {
                discount = c.type === 'percent' ? Math.min(Math.round(subtotal * c.value / 100), c.maxDiscount || Infinity) : c.value;
                discount = Math.min(discount, subtotal);
            }
        }
        ok(res, { stationId, experienceSlug: slug, hourlyRate, ratePerHour: hourlyRate, consoleRate, gameRate, gameName, durationHours: hours, playerCount: players, subtotal, discount, total: subtotal - discount, expiresAt: new Date(Date.now() + 2 * 60000) });
    }
    catch (e) {
        next(e);
    }
});
// ── experiences (NOVYX rates) ───────────────────────────────────────────────
// PS5/PS4 rate edits write ConsoleType.pricePerHour; wheel/GTA6 write the
// parlor doc (wheelRate/gta6Rate). GamingExperience paise is kept in sync.
exports.admin.get('/experiences', async (_req, res, next) => { try {
    ok(res, await (0, experience_service_1.listExperiences)(true));
}
catch (e) {
    next(e);
} });
exports.admin.post('/experiences', async (req, res, next) => {
    try {
        const b = req.body || {};
        const name = String(b.name || '').trim();
        const rate = +(b.ratePerHour ?? b.ratePerPersonPerHour);
        const status = b.status || 'active';
        const consoleSlug = ['ps4', 'ps5', 'any'].includes(b.consoleSlug) ? b.consoleSlug : 'any';
        if (!name)
            return res.status(400).json({ error: 'NAME_REQUIRED', message: 'Card ka naam dalo' });
        if (!(rate > 0))
            return res.status(400).json({ error: 'INVALID_RATE', message: 'Rate 0 se zyada hona chahiye' });
        if (!(0, experiences_1.isValidExperienceStatus)(status))
            return res.status(400).json({ error: 'INVALID_STATUS' });
        let slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'card';
        if ((0, experiences_1.defFor)(slug) || await models_1.GamingExperience.findOne({ slug }))
            slug = slug + '-' + Date.now().toString(36);
        const doc = await models_1.GamingExperience.create({ name, slug, description: String(b.description || ''), pricePerHourPerPersonPaise: Math.round(rate * 100), status, consoleSlug, custom: true, isActive: true, sortOrder: 50, minPlayers: 1, maxPlayers: 4 });
        const rows = await (0, experience_service_1.listExperiences)(true);
        ok(res, rows.find((r) => r.slug === doc.slug));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/experiences/:slug', async (req, res, next) => {
    try {
        const slug = String(req.params.slug);
        if ((0, experiences_1.defFor)(slug))
            return res.status(400).json({ error: 'BUILTIN_CARD', message: 'Ye main card hai — delete ki jagah Hidden kar do' });
        const r = await models_1.GamingExperience.deleteOne({ slug, custom: true });
        if (!r.deletedCount)
            return res.status(404).json({ error: 'EXPERIENCE_NOT_FOUND' });
        ok(res, { deleted: true, slug });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.put('/experiences/:slug', async (req, res, next) => {
    try {
        const def = (0, experiences_1.defFor)(String(req.params.slug));
        if (!def) {
            // Custom admin card: edit name/description/rate/status/console.
            const doc = await models_1.GamingExperience.findOne({ slug: String(req.params.slug), custom: true });
            if (!doc)
                return res.status(404).json({ error: 'EXPERIENCE_NOT_FOUND' });
            const b = req.body || {};
            if (b.status != null && !(0, experiences_1.isValidExperienceStatus)(b.status))
                return res.status(400).json({ error: 'INVALID_STATUS' });
            const hasRate = b.ratePerHour != null || b.ratePerPersonPerHour != null;
            const rate = +(b.ratePerHour ?? b.ratePerPersonPerHour);
            if (hasRate && !(rate > 0))
                return res.status(400).json({ error: 'INVALID_RATE' });
            if (b.name != null && String(b.name).trim())
                doc.name = String(b.name).trim();
            if (b.description != null)
                doc.description = String(b.description);
            if (hasRate)
                doc.pricePerHourPerPersonPaise = Math.round(rate * 100);
            if (b.status != null)
                doc.status = b.status;
            if (['ps4', 'ps5', 'any'].includes(b.consoleSlug))
                doc.consoleSlug = b.consoleSlug;
            doc.isActive = true;
            await doc.save();
            const rows = await (0, experience_service_1.listExperiences)(true);
            return ok(res, rows.find((r) => r.slug === doc.slug));
        }
        // Rate and/or status; either may be sent alone (status selector saves
        // without touching rate). Status: active|coming_soon|maintenance|hidden.
        const hasRate = req.body?.ratePerHour != null || req.body?.ratePerPersonPerHour != null;
        const rate = +(req.body?.ratePerHour ?? req.body?.ratePerPersonPerHour);
        const status = req.body?.status;
        if (status != null && !(0, experiences_1.isValidExperienceStatus)(status))
            return res.status(400).json({ error: 'INVALID_STATUS', message: 'status must be active, coming_soon, maintenance or hidden' });
        if (hasRate && !(rate > 0))
            return res.status(400).json({ error: 'INVALID_RATE', message: 'ratePerHour must be greater than 0' });
        if (!hasRate && status == null)
            return res.status(400).json({ error: 'NOTHING_TO_UPDATE', message: 'Send ratePerHour and/or status' });
        if (hasRate) {
            if (def.slug === 'ps5' || def.slug === 'ps4') {
                await models_1.ConsoleType.updateOne({ slug: def.consoleSlug }, { $set: { pricePerHour: rate } });
            }
            else {
                const parlor = await models_1.Parlor.findOne();
                if (!parlor)
                    return res.status(404).json({ error: 'PARLOR_NOT_FOUND' });
                if (def.slug === 'wheel')
                    parlor.wheelRate = rate;
                else
                    parlor.gta6Rate = rate;
                await parlor.save();
            }
        }
        const set = { isActive: true };
        if (hasRate)
            set.pricePerHourPerPersonPaise = Math.round(rate * 100);
        if (status != null)
            set.status = status;
        await models_1.GamingExperience.findOneAndUpdate({ slug: def.dbSlug }, { $set: set, $setOnInsert: { name: def.name, description: def.description, sortOrder: def.sortOrder,
                ...(hasRate ? {} : { pricePerHourPerPersonPaise: def.defaultRatePerHour * 100 }),
                ...(status == null ? { status: def.status } : {}) } }, { upsert: true, new: true });
        // GTA6 showcase card se rate/status badle to PS5 ke andar wala GTA VI
        // game bhi sync: extra = total - PS5 rate (kabhi negative nahi).
        if (def.slug === 'gta6') {
            const g = await models_1.Game.findOne({ slug: 'gta6' });
            if (g) {
                if (hasRate) {
                    const ps5 = await models_1.ConsoleType.findOne({ slug: 'ps5' });
                    g.pricePerHour = Math.max(0, Math.round(rate - (ps5?.pricePerHour || 120)));
                }
                if (status != null)
                    g.status = status === 'maintenance' ? 'coming_soon' : status;
                if (!(g.consoleSlugs || []).includes('ps5'))
                    g.consoleSlugs = [...(g.consoleSlugs || []), 'ps5'];
                await g.save();
            }
        }
        const rows = await (0, experience_service_1.listExperiences)(true);
        ok(res, rows.find((r) => r.slug === def.slug));
    }
    catch (e) {
        next(e);
    }
});
// ── QR scan match report ────────────────────────────────────────────────────
// Admin scan par server sab match karta hai: booking ID/code, customer
// naam/phone/email, slot timing (early/in-slot/late), payment paid,
// station/game. allMatched tabhi true jab activate ho sakta hai (early
// warning ke sath allowed — admin faisla karega; late/unpaid/cancelled nahi).
function qrMatchReport(detail) {
    const today = istToday(), nowMin = (0, admin_booking_service_1.istNowMinutes)();
    const startMin = detail.startMin ?? (0, time_1.toMinutes)(detail.start), endMin = detail.endMin ?? (0, time_1.toMinutes)(detail.end);
    let timing = 'in_slot', timingMessage = 'Abhi slot ke time ke andar hai';
    if (detail.date !== today) {
        timing = 'not_today';
        timingMessage = `Booking ${detail.date} ki hai, aaj ki nahi`;
    }
    else if (nowMin < startMin) {
        timing = 'early';
        timingMessage = `Slot ${detail.start} se hai — abhi ${startMin - nowMin} min pehle aaye hain`;
    }
    else if (nowMin >= endMin) {
        timing = 'late';
        timingMessage = `Slot ${detail.end} par khatam ho chuka hai`;
    }
    const paid = detail.paymentStatus === 'paid';
    const checks = [
        { key: 'booking', label: 'Booking ID match', ok: true, detail: detail.code },
        { key: 'customer', label: 'Customer match', ok: !!detail.userId?.name, detail: [detail.userId?.name, detail.userId?.phone, detail.userId?.email].filter(Boolean).join(' · ') },
        { key: 'timing', label: 'Slot timing', ok: timing === 'in_slot' || timing === 'early', detail: `${detail.date} ${detail.start}–${detail.end} · ${timingMessage}` },
        { key: 'payment', label: 'Payment paid', ok: paid, detail: paid ? 'Paid ✓' : `Payment status: ${detail.paymentStatus}` },
        { key: 'station', label: 'Station / game', ok: !!detail.stationId?.name, detail: [detail.stationId?.name, (detail.gameIds || []).map((g) => g.title || g).join(', ')].filter(Boolean).join(' · ') },
    ];
    return { bookingCode: detail.code,
        customer: { name: detail.userId?.name || '', phone: detail.userId?.phone || '', email: detail.userId?.email || '' },
        date: detail.date, start: detail.start, end: detail.end, timing, timingMessage,
        paymentStatus: detail.paymentStatus, paid,
        station: detail.stationId?.name || '', games: (detail.gameIds || []).map((g) => g.title || String(g)),
        checks, allMatched: checks.every(c => c.ok) };
}
exports.admin.post('/bookings/qr-lookup', async (req, res, next) => {
    try {
        const { token, bookingCode } = req.body || {};
        let b = null;
        if (token)
            b = await models_1.Booking.findOne({ qrToken: String(token) });
        if (!b && bookingCode)
            b = await models_1.Booking.findOne({ code: String(bookingCode).toUpperCase() });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND', message: 'No booking found for this QR/code' });
        const detail = await bookingDetail(String(b._id));
        const reasons = [];
        if (b.status === 'cancelled')
            reasons.push('Booking is cancelled');
        if (b.status === 'checked_in')
            reasons.push('Already checked in');
        if (b.status === 'completed')
            reasons.push('Booking already completed');
        if (b.paymentStatus !== 'paid')
            reasons.push('Payment paid nahi hai — pehle verify/Mark Paid karo');
        if (b.date !== istToday())
            reasons.push(`Booking is for ${b.date}, not today`);
        const match = qrMatchReport(detail);
        if (match.timing === 'late')
            reasons.push(match.timingMessage);
        ok(res, { booking: detail, match, eligibleForCheckIn: reasons.length === 0 && b.status === 'confirmed', blockingReasons: reasons, allowedActions: allowedActions(b) });
    }
    catch (e) {
        next(e);
    }
});
// QR scan -> slot activate (check-in). Idempotent: scanning an already-active
// booking returns alreadyActive instead of an error/duplicate. Activation
// time is recorded in checkedInAt; the slot runs until booking.end (IST).
exports.admin.post('/bookings/qr-activate', async (req, res, next) => {
    try {
        const raw = String(req.body?.token || req.body?.code || req.body?.bookingCode || '').trim();
        if (!raw)
            return res.status(400).json({ error: 'MISSING_CODE', message: 'QR token ya booking code bhejo' });
        let b = await models_1.Booking.findOne({ qrToken: raw });
        if (!b)
            b = await models_1.Booking.findOne({ code: raw.toUpperCase() });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Is QR/code ki koi booking nahi mili — galat QR ho sakta hai' });
        // Token + code dono aaye to dono ek hi booking ke hone chahiye.
        const wantCode = String(req.body?.bookingCode || req.body?.code || '').trim().toUpperCase();
        if (req.body?.token && wantCode && wantCode !== b.code)
            return res.status(400).json({ error: 'TOKEN_MISMATCH', message: 'QR token aur booking code match nahi karte — activate nahi hua' });
        const detail = async () => bookingDetail(String(b._id));
        const fail = async (status, error, message) => {
            const d = await detail();
            return res.status(status).json({ error, message, booking: d, match: qrMatchReport(d), activated: false });
        };
        if (b.status === 'checked_in') {
            const d = await detail();
            return ok(res, { booking: d, match: qrMatchReport(d), activated: false, alreadyActive: true, message: 'Slot pehle se active hai' });
        }
        if (b.status === 'cancelled')
            return fail(422, 'BOOKING_CANCELLED', 'Ye booking cancel ho chuki hai — activate nahi hoga');
        if (b.status === 'completed')
            return fail(422, 'BOOKING_COMPLETED', 'Ye booking pehle hi complete ho chuki hai');
        if (b.status === 'expired' || b.status === 'payment_failed')
            return fail(422, 'BOOKING_EXPIRED', 'Ye booking expire ho chuki hai — activate nahi hoga');
        if (b.date !== istToday())
            return fail(422, 'NOT_TODAY', `Ye booking ${b.date} ki hai, aaj ki nahi — activate nahi hoga`);
        const endMin = b.endMin ?? (0, time_1.toMinutes)(b.end);
        if ((0, admin_booking_service_1.istNowMinutes)() >= endMin)
            return fail(422, 'SLOT_OVER', `Slot ${b.end} par khatam ho chuka hai — activate nahi hoga`);
        if (b.paymentStatus !== 'paid')
            return fail(422, 'PAYMENT_PENDING', 'Payment paid nahi hai — pehle verify/Mark Paid karo, phir activate hoga');
        if (b.status !== 'confirmed')
            return fail(422, 'CANNOT_ACTIVATE', `${b.status} booking activate nahi ho sakti`);
        b.status = 'checked_in';
        b.checkedInAt = new Date();
        b.version = (b.version || 1) + 1;
        await b.save();
        await (0, notification_service_1.notify)(String(b.userId), 'checkin', 'Slot activated', `Your slot for booking ${b.code} is now active till ${b.end}`, String(b._id));
        const d = await detail();
        const match = qrMatchReport(d);
        ok(res, { booking: d, match, activated: true, alreadyActive: false,
            message: match.timing === 'early' ? `Slot Activate Ho Gaya (slot ${b.start} se hai — thoda pehle shuru)` : 'Slot Activate Ho Gaya' });
    }
    catch (e) {
        next(e);
    }
});
// Live alerts feed for the admin app: poll with ?since=<ISO|epoch-ms>
// (cursor = previous changeSeq). Events: booking, payment_claimed, payment,
// booking_cancelled, session_activated, session_completed, session_ending
// (checked_in ending within 5 min, IST today; stable id ending-{id}-{endMin}
// so the client dedupes repeat polls). changeSeq = max event time (ms);
// empty poll me now-5s (buffer) — client isi ko cursor banata hai,
// serverNow ko nahi (warna query-response beech ka event miss hota).
exports.admin.get('/alerts', async (req, res, next) => {
    try {
        const sinceRaw = String(req.query.since || '').trim();
        const parsed = /^\d+$/.test(sinceRaw) ? new Date(+sinceRaw) : (sinceRaw ? new Date(sinceRaw) : null);
        const from = parsed && !isNaN(parsed.getTime()) ? parsed : new Date(Date.now() - 60000);
        const today = (0, admin_booking_service_1.istTodayStr)(), nowMin = (0, admin_booking_service_1.istNowMinutes)();
        const [newBookings, claimed, pays, cancelled, activated, completed, endingSoon, upiPendingIds, reconAttempts, reconCount, connectAlerts] = await Promise.all([
            popBooking(models_1.Booking.find({ createdAt: { $gt: from }, status: { $ne: 'cancelled' } }).sort({ createdAt: 1 }).limit(20)).lean(),
            popBooking(models_1.Booking.find({ paymentClaimedAt: { $gt: from }, paymentStatus: 'upi_pending' }).sort({ paymentClaimedAt: 1 }).limit(20)).lean(),
            models_1.Payment.find({ createdAt: { $gt: from }, status: 'paid', kind: 'collection' }).sort({ createdAt: 1 }).limit(20).populate({ path: 'bookingId', select: 'code' }).lean(),
            popBooking(models_1.Booking.find({ 'cancel.at': { $gt: from }, status: 'cancelled' }).sort({ 'cancel.at': 1 }).limit(20)).lean(),
            popBooking(models_1.Booking.find({ checkedInAt: { $gt: from } }).sort({ checkedInAt: 1 }).limit(20)).lean(),
            popBooking(models_1.Booking.find({ actualEndAt: { $gt: from }, status: 'completed' }).sort({ actualEndAt: 1 }).limit(20)).lean(),
            popBooking(models_1.Booking.find({ status: 'checked_in', date: today }).sort({ endMin: 1 }).limit(20)).lean(),
            models_1.Booking.find({ paymentStatus: 'upi_pending', status: { $ne: 'cancelled' } }).select('_id').lean(),
            // Late claims (paid after the 10-min window): booking is expired/failed,
            // so they surface via the attempt, not the booking claim fields.
            models_1.PaymentAttempt.find({ status: 'reconciliation_required', claimedAt: { $gt: from } }).sort({ claimedAt: 1 }).limit(20).lean(),
            models_1.PaymentAttempt.find({ status: 'reconciliation_required' }).select('bookingId').lean(),
            // Durable Navi Connect evidence alerts (persisted, poll-gap proof).
            models_1.AdminAlert.find({ createdAt: { $gt: from } }).sort({ createdAt: 1 }).limit(20).lean(),
        ]);
        const ev = (b, fields) => ({ bookingCode: b.code, bookingId: String(b._id), ...fields });
        const pendingUpi = upiPendingIds.length +
            reconCount.filter((a) => !upiPendingIds.some((b) => String(b._id) === String(a.bookingId))).length;
        const claimedIds = new Set(claimed.map((b) => String(b._id)));
        const reconBookings = reconAttempts.length
            ? await popBooking(models_1.Booking.find({ _id: { $in: reconAttempts.map((a) => a.bookingId) } })) : [];
        const reconByBooking = new Map(reconBookings.map((b) => [String(b._id), b]));
        const reconEvents = reconAttempts
            .filter((a) => !claimedIds.has(String(a.bookingId)) && reconByBooking.has(String(a.bookingId)))
            .map((a) => {
            const b = reconByBooking.get(String(a.bookingId));
            return ev(b, { id: `claim-${b._id}-${new Date(a.claimedAt).getTime()}`, type: 'payment_claimed',
                at: a.claimedAt, title: 'New UPI payment claim', amount: b.total, attemptId: String(a._id),
                reconciliation: true, text: `${b.code} · ${b.userId?.name || 'Customer'} · ₹${b.total} · reconciliation (late claim)` });
        });
        const events = [
            ...newBookings.map((b) => ev(b, { id: `booking-${b._id}`, type: 'booking', at: b.createdAt, title: 'Nayi booking aayi', amount: b.total, text: `${b.code} · ${b.userId?.name || 'Customer'} · ${b.date} ${b.start}–${b.end} · ₹${b.total} · ${b.paymentStatus}` })),
            ...claimed.map((b) => ev(b, { id: `claim-${b._id}-${new Date(b.paymentClaimedAt).getTime()}`, type: 'payment_claimed', at: b.paymentClaimedAt, title: 'New UPI payment claim', amount: b.total, text: `${b.code} · ${b.userId?.name || 'Customer'} · ₹${b.total}` })),
            ...reconEvents,
            ...pays.map((p) => ({ id: `payment-${p._id}`, type: 'payment', at: p.createdAt, title: 'Payment mil gaya', bookingCode: p.bookingId?.code || null, bookingId: p.bookingId ? String(p.bookingId._id) : null, amount: p.amount, text: `₹${p.amount} · ${p.method || ''} · ${p.bookingId?.code || ''}` })),
            ...cancelled.map((b) => ev(b, { id: `cancelled-${b._id}-${new Date(b.cancel.at).getTime()}`, type: 'booking_cancelled', at: b.cancel.at, title: 'Booking cancel hui', amount: b.cancel?.refundAmount || 0, text: `${b.code} · ${b.userId?.name || 'Customer'} · ${b.date} ${b.start}–${b.end} · refund ₹${b.cancel?.refundAmount || 0}` })),
            ...activated.map((b) => ev(b, { id: `activated-${b._id}-${new Date(b.checkedInAt).getTime()}`, type: 'session_activated', at: b.checkedInAt, title: 'Session start ho gaya', text: `${b.code} · ${b.userId?.name || 'Customer'} · till ${b.end}` })),
            ...completed.map((b) => ev(b, { id: `completed-${b._id}-${new Date(b.actualEndAt).getTime()}`, type: 'session_completed', at: b.actualEndAt, title: 'Session complete ho gaya', text: `${b.code} · ${b.userId?.name || 'Customer'} · ${b.start}–${b.end}` })),
            // at = moment it entered the 5-min window (stable, never in the future,
            // so changeSeq can never jump ahead of real events). Returned on every
            // poll while in-window; client dedupes by id.
            ...connectAlerts.map((a) => ({ id: `connect-${a._id}`, type: 'connect_evidence', at: a.createdAt, title: a.title, bookingId: a.bookingId ? String(a.bookingId) : null, attemptId: a.attemptId ? String(a.attemptId) : null, observationId: a.observationId ? String(a.observationId) : null, caseId: a.caseId ? String(a.caseId) : null, text: a.body || a.title })),
            ...endingSoon.filter((b) => b.endMin - nowMin > 0 && b.endMin - nowMin <= 5)
                .map((b) => ev(b, { id: `ending-${b._id}-${b.endMin}`, type: 'session_ending',
                at: new Date(new Date(`${b.date}T${(0, time_1.toHHMM)(b.endMin)}:00+05:30`).getTime() - 5 * 60000),
                title: 'Session khatam hone wala hai', text: `${b.code} · ${b.userId?.name || 'Customer'} · ${b.end} par khatam (${b.endMin - nowMin} min baaki)` })),
        ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
        // Empty poll: cursor ko now-5s tak badhao (5s buffer = query ke dauraan
        // bana event agli poll me pakda jayega, aur window bina wajah purana
        // nahi rehta). Events hon to max event time, kabhi cursor se peeche nahi.
        const changeSeq = events.length
            ? Math.max(from.getTime(), ...events.map(e => new Date(e.at).getTime()))
            : Math.max(from.getTime(), Date.now() - 5000);
        ok(res, { events, pendingUpi, serverNow: new Date().toISOString(), changeSeq });
    }
    catch (e) {
        next(e);
    }
});
// ── Web Push (admin PWA) ────────────────────────────────────────────────────
// VAPID keypair auto-generates + persists in DB (push.service). Subscribe is
// an upsert by endpoint, so re-subscribing the same device never duplicates.
exports.admin.get('/push/vapid-public-key', async (_req, res, next) => {
    try {
        const publicKey = await (0, push_service_1.getVapidPublicKey)();
        if (!publicKey)
            return res.status(503).json({ error: 'PUSH_UNAVAILABLE', message: 'Web Push abhi available nahi hai' });
        ok(res, { publicKey, subscriptions: await models_1.PushSubscription.countDocuments({}) });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/push/subscribe', async (req, res, next) => {
    try {
        const sub = req.body?.subscription || req.body || {};
        const endpoint = String(sub.endpoint || '').trim();
        const p256dh = String(sub.keys?.p256dh || ''), auth = String(sub.keys?.auth || '');
        if (!/^https:\/\//.test(endpoint) || !p256dh || !auth)
            return res.status(400).json({ error: 'INVALID_SUBSCRIPTION', message: 'subscription.endpoint (https) aur keys.p256dh/auth chahiye' });
        const doc = await models_1.PushSubscription.findOneAndUpdate({ endpoint }, { $set: { keys: { p256dh, auth }, deviceId: req.body?.deviceId ? String(req.body.deviceId) : undefined, lastSeenAt: new Date() } }, { upsert: true, new: true });
        ok(res, { subscribed: true, id: String(doc._id) });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.delete('/push/subscribe', async (req, res, next) => {
    try {
        const endpoint = String(req.body?.endpoint || req.query.endpoint || '').trim();
        if (!endpoint)
            return res.status(400).json({ error: 'ENDPOINT_REQUIRED', message: 'endpoint bhejo' });
        const r = await models_1.PushSubscription.deleteOne({ endpoint });
        ok(res, { unsubscribed: true, deleted: r.deletedCount });
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/reject-payment', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus !== 'upi_pending')
            return res.status(400).json({ error: 'NOT_UPI_PENDING' });
        b.paymentStatus = 'pending';
        b.version = (b.version || 1) + 1;
        await b.save();
        await (0, payment_service_1.syncAttemptRejected)(b, req.body?.reason);
        await (0, notification_service_1.notify)(String(b.userId), 'payment', 'UPI payment not received', `We could not verify UPI payment for booking ${b.code}. Please pay at the counter or contact the parlor.`, String(b._id));
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
exports.admin.post('/bookings/:id/refunds', async (req, res, next) => {
    try {
        const b = await findBookingDoc(req.params.id);
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const amount = +req.body?.amount || 0;
        if (!(amount > 0))
            return res.status(400).json({ error: 'INVALID_AMOUNT' });
        const collected = await models_1.Payment.find({ bookingId: b._id, status: 'paid', kind: 'collection' });
        const refunded = await models_1.Payment.find({ bookingId: b._id, status: 'paid', kind: 'refund' });
        const maxRefund = collected.reduce((s, p) => s + (p.amount || 0), 0) - refunded.reduce((s, p) => s + (p.amount || 0), 0);
        if (amount > maxRefund)
            return res.status(422).json({ error: 'REFUND_EXCEEDS_COLLECTED', message: `Maximum refundable is ₹${maxRefund}` });
        const entry = await models_1.Payment.create({ bookingId: b._id, userId: b.userId, provider: 'manual', method: req.body?.method || 'UPI', kind: 'refund', transactionReference: String(req.body?.transactionReference || '').trim() || undefined, occurredAt: new Date(), amount, status: 'paid' });
        if (b.cancel) {
            b.cancel.refundAmount = (b.cancel.refundAmount || 0) + amount;
            b.cancel.refundStatus = 'refunded';
        }
        b.version = (b.version || 1) + 1;
        await b.save();
        ok(res, { ledgerEntry: entry, booking: await bookingDetail(req.params.id) });
    }
    catch (e) {
        next(e);
    }
});
// ── UPI payment engine: verify / reject / reconcile ─────────────────────────
// :id = booking id, booking code, or PaymentAttempt id. Verify is idempotent
// (Payment ledger record created once); reconcile 'verified' revives an
// expired booking only if the slot is still free (else 422 RECONCILE_CONFLICT
// and the attempt stays reconciliation_required for a refund decision).
async function paymentAction(res, next, id, fn) {
    try {
        const target = await (0, payment_service_1.resolveAdminPaymentTarget)(id);
        if (!target)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const r = await fn(target.booking, target.attempt);
        ok(res, { booking: await bookingDetail(String(target.booking._id)),
            attempt: r.attempt || target.attempt || null,
            ...(r.idempotent !== undefined ? { idempotent: r.idempotent } : {}) });
    }
    catch (e) {
        if (e?.status && e?.code)
            return res.status(e.status).json({ error: e.code, message: e.message });
        next(e);
    }
}
exports.admin.post('/payments/:id/verify', async (req, res, next) => paymentAction(res, next, req.params.id, (b, a) => (0, payment_service_1.verifyPayment)(b, a)));
exports.admin.post('/payments/:id/reject', async (req, res, next) => paymentAction(res, next, req.params.id, (b, a) => (0, payment_service_1.rejectPayment)(b, a, req.body?.reason || req.body?.note)));
exports.admin.post('/payments/:id/reconcile', async (req, res, next) => paymentAction(res, next, req.params.id, (b, a) => (0, payment_service_1.reconcilePayment)(b, a, String(req.body?.action || ''), req.body?.note || req.body?.reason)));
