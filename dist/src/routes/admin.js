"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.admin = void 0;
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = require("mongoose");
const models_1 = require("../models");
const env_1 = require("../config/env");
const availability_service_1 = require("../services/availability.service");
const booking_service_1 = require("../services/booking.service");
const notification_service_1 = require("../services/notification.service");
const time_1 = require("../utils/time");
// ── AUTH ────────────────────────────────────────────────────────────────────
// Dev phase: intentionally NO authentication on /api/admin — the owner's
// admin spec requires the admin app to open straight on the Dashboard with
// no login. Before any production deploy, auth slots in HERE and nowhere
// else: mount requireAuth + requireRole('admin') from ../middleware/auth
// on this router (admin.use(requireAuth, requireRole('admin'))). Every
// route below is written assuming that guard will sit in front of it.
// ────────────────────────────────────────────────────────────────────────────
exports.admin = (0, express_1.Router)();
const ok = (res, d) => res.json({ data: d });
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
        const totalBookings = await models_1.Booking.countDocuments(dateQ);
        const byStatusRows = await models_1.Booking.aggregate([{ $match: dateQ }, { $group: { _id: '$status', count: { $sum: 1 } } }]);
        const byStatus = {};
        for (const r of byStatusRows)
            byStatus[r._id] = r.count;
        const paidPays = await models_1.Payment.find({ status: 'paid', createdAt: { $gte: new Date(`${from}T00:00:00`), $lte: new Date(`${to}T23:59:59.999`) } });
        const paidOnline = paidPays.reduce((s, p) => s + (p.amount || 0), 0);
        const pap = await models_1.Booking.find({ ...dateQ, paymentStatus: 'pay_at_parlor', status: { $in: ['confirmed', 'checked_in', 'completed'] } });
        const payAtParlor = pap.reduce((s, b) => s + (b.total || 0), 0);
        const cancelled = await models_1.Booking.find({ ...dateQ, status: 'cancelled' });
        const refunds = cancelled.reduce((s, b) => s + (b.cancel?.refundAmount || 0), 0);
        const revenue = paidOnline + payAtParlor;
        const activeStations = await models_1.GamingStation.countDocuments({ status: 'active', maintenance: false });
        const totalStations = await models_1.GamingStation.countDocuments();
        const walkIns = await models_1.Booking.countDocuments({ ...dateQ, source: 'walkin' });
        ok(res, { from, to, totalBookings, byStatus, revenue, paidOnline, payAtParlor, refunds, netRevenue: revenue - refunds, activeStations, totalStations, walkIns });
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
        let rows = await popBooking(models_1.Booking.find(q).sort({ date: -1, startMin: -1, createdAt: -1 }));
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
        b.paymentStatus = 'paid';
        if (b.status === 'pending')
            b.status = 'confirmed';
        await b.save();
        await models_1.Payment.create({ bookingId: b._id, userId: b.userId, provider: b.paymentMethod === 'upi' ? 'upi' : 'manual', method: b.paymentMethod === 'upi' ? 'UPI' : (req.body?.method || 'Cash'), amount: b.total, status: 'paid' });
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
        b.status = 'completed';
        await b.save();
        ok(res, await bookingDetail(req.params.id));
    }
    catch (e) {
        next(e);
    }
});
// ── walk-in booking ─────────────────────────────────────────────────────────
// Find-or-create the customer by phone, then run the exact customer flow
// (createHold → createBookingFromHold) so availability, locking, pricing
// and coupon rules are identical — no duplicated booking logic.
exports.admin.post('/walkin-bookings', async (req, res, next) => {
    try {
        const { name, phone, email, stationId, date, start, startMin, end, endMin, durationHours, gameIds, games, couponCode, paymentMethod, paymentStatus } = req.body || {};
        if (!name || !phone || !stationId || !date || (start == null && startMin == null))
            return res.status(400).json({ error: 'MISSING_FIELDS', message: 'name, phone, stationId, date and start are required' });
        const digits = String(phone).replace(/\D/g, '');
        const norm = digits.length > 10 ? digits.slice(-10) : digits;
        let user = await models_1.User.findOne({ phone: norm });
        if (!user)
            user = await models_1.User.create({ name, phone: norm, email: email || undefined, passwordHash: await bcryptjs_1.default.hash(crypto_1.default.randomBytes(16).toString('hex'), 12), role: 'customer' });
        const sMin = startMin != null ? +startMin : (0, time_1.toMinutes)(String(start));
        const eMin = endMin != null ? +endMin : (end ? (0, time_1.toMinutes)(String(end)) : sMin + (+durationHours || 1) * 60);
        let gIds = gameIds;
        if (!gIds && Array.isArray(games) && games.length) {
            const gs = await models_1.Game.find({ title: { $in: games } });
            gIds = gs.map(g => String(g._id));
        }
        const hold = await (0, availability_service_1.createHold)(String(user._id), stationId, date, sMin, eMin, env_1.env.holdMinutes);
        const payAt = paymentStatus === 'pay_at_parlor' || paymentMethod === 'Pay at Parlor';
        const bk = await (0, booking_service_1.createBookingFromHold)(String(user._id), String(hold._id), { gameIds: gIds, couponCode: couponCode || undefined, payAtParlor: payAt });
        bk.source = 'walkin';
        if (paymentStatus === 'paid') {
            bk.paymentStatus = 'paid';
            bk.status = 'confirmed';
            await models_1.Payment.create({ bookingId: bk._id, userId: user._id, provider: 'walkin', method: paymentMethod || 'Cash', amount: bk.total, status: 'paid' });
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
        if (status === 'maintenance')
            st.maintenance = true;
        else if (status === 'active') {
            st.status = 'active';
            st.maintenance = false;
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
    ok(res, await models_1.Game.find().sort({ title: 1 }));
}
catch (e) {
    next(e);
} });
const gameFields = (b) => ({ title: b.title, description: b.description, genre: b.genre, cover: b.cover || b.image, multiplayer: b.multiplayer, featured: b.featured, status: b.status || 'active', consoleSlugs: b.consoleSlugs || (Array.isArray(b.platforms) ? b.platforms.map((p) => String(p).toLowerCase()) : undefined) });
exports.admin.post('/games', async (req, res, next) => { try {
    const g = await models_1.Game.create(gameFields(req.body || {}));
    ok(res, g);
}
catch (e) {
    next(e);
} });
exports.admin.put('/games/:id', async (req, res, next) => {
    try {
        const g = await models_1.Game.findById(req.params.id);
        if (!g)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const f = gameFields(req.body || {});
        for (const k of Object.keys(f))
            if (f[k] !== undefined)
                g[k] = f[k];
        await g.save();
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
        ok(res, await models_1.Payment.find(q).sort({ createdAt: -1 }).populate({ path: 'bookingId', select: 'code date start total' }).populate({ path: 'userId', select: 'name phone' }));
    }
    catch (e) {
        next(e);
    }
});
// ── parlor config (incl. operating hours) ───────────────────────────────────
exports.admin.get('/parlor', async (_req, res, next) => { try {
    const p = await models_1.Parlor.findOne();
    if (!p)
        return res.status(404).json({ error: 'NOT_FOUND' });
    ok(res, p);
}
catch (e) {
    next(e);
} });
exports.admin.put('/parlor', async (req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne();
        if (!p)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const b = req.body || {};
        for (const k of ['name', 'description', 'phone', 'address', 'city', 'lat', 'lng', 'images', 'facilities', 'rules', 'openTime', 'closeTime', 'payAtParlor', 'upiId', 'upiName', 'cancellationPolicy', 'cancelFreeHours', 'bookingHorizonDays', 'slotMinutes', 'status'])
            if (b[k] !== undefined)
                p[k] = b[k];
        if (b.openTime && b.closeTime && (0, time_1.toMinutes)(b.openTime) >= (0, time_1.toMinutes)(b.closeTime))
            return res.status(400).json({ error: 'INVALID_HOURS', message: 'openTime must be before closeTime' });
        await p.save();
        ok(res, p);
    }
    catch (e) {
        next(e);
    }
});
