"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.api = void 0;
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const crypto_1 = __importDefault(require("crypto"));
const razorpay_1 = __importDefault(require("razorpay"));
const qrcode_1 = __importDefault(require("qrcode"));
const zod_1 = require("zod");
const models_1 = require("../models");
const auth_1 = require("../middleware/auth");
const tokens_1 = require("../utils/tokens");
const env_1 = require("../config/env");
const availability_service_1 = require("../services/availability.service");
const booking_service_1 = require("../services/booking.service");
const notification_service_1 = require("../services/notification.service");
const time_1 = require("../utils/time");
exports.api = (0, express_1.Router)();
const ok = (res, d) => res.json({ data: d });
const reg = zod_1.z.object({ name: zod_1.z.string().min(2), phone: zod_1.z.string().regex(/^[6-9]\d{9}$/), email: zod_1.z.string().email().optional().or(zod_1.z.literal('')), password: zod_1.z.string().min(8) });
exports.api.post('/auth/register', async (req, res, next) => { try {
    const b = reg.parse(req.body);
    if (await models_1.User.findOne({ phone: b.phone }))
        return res.status(409).json({ error: 'PHONE_EXISTS' });
    const u = await models_1.User.create({ name: b.name, phone: b.phone, email: b.email || undefined, passwordHash: await bcryptjs_1.default.hash(b.password, 12) });
    ok(res, { user: safe(u), access: (0, tokens_1.accessToken)(u._id, u.role), refresh: (0, tokens_1.refreshToken)(u._id) });
}
catch (e) {
    next(e);
} });
const safe = (u) => ({ id: u._id, name: u.name, phone: u.phone, email: u.email, avatar: u.avatar, role: u.role });
exports.api.post('/auth/login', async (req, res, next) => { try {
    const { identifier, password } = req.body;
    const u = await models_1.User.findOne({ $or: [{ phone: identifier }, { email: identifier }] });
    if (!u || !(await bcryptjs_1.default.compare(password || '', u.passwordHash)))
        return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Wrong credentials' });
    ok(res, { user: safe(u), access: (0, tokens_1.accessToken)(u._id, u.role), refresh: (0, tokens_1.refreshToken)(u._id) });
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/refresh', async (req, res) => { try {
    const v = (0, tokens_1.verifyRefresh)(req.body.refresh);
    const u = await models_1.User.findById(v.id);
    if (!u)
        throw new Error('no user');
    ok(res, { access: (0, tokens_1.accessToken)(u._id, u.role), refresh: (0, tokens_1.refreshToken)(u._id) });
}
catch {
    res.status(401).json({ error: 'SESSION_EXPIRED' });
} });
exports.api.post('/auth/logout', auth_1.requireAuth, async (_req, res) => ok(res, { loggedOut: true }));
exports.api.get('/auth/me', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, safe(await models_1.User.findById(req.user.id)));
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/otp/request', async (req, res) => {
    if (!env_1.env.smsKey)
        return res.status(503).json({ error: 'CONFIG_MISSING', message: 'SMS provider not configured (set SMS_PROVIDER_KEY). Phone OTP is disabled until then.' });
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await models_1.Otp.create({ phone: req.body.phone, codeHash: await bcryptjs_1.default.hash(code, 10), expiresAt: new Date(Date.now() + 5 * 60000), purpose: 'login' }); // Provider send would go here using SMS_PROVIDER_KEY; code is never returned to client in production.
    res.json({ data: { sent: true, expiresInSec: 300 } });
});
exports.api.post('/auth/forgot-password', async (req, res) => { const u = await models_1.User.findOne({ $or: [{ phone: req.body.identifier }, { email: req.body.identifier }] }); if (!u)
    return ok(res, { sent: true }); if (!env_1.env.smsKey)
    return res.status(503).json({ error: 'CONFIG_MISSING', message: 'OTP provider not configured' }); const code = String(Math.floor(100000 + Math.random() * 900000)); await models_1.Otp.create({ phone: u.phone, codeHash: await bcryptjs_1.default.hash(code, 10), expiresAt: new Date(Date.now() + 10 * 60000), purpose: 'reset' }); ok(res, { sent: true }); });
exports.api.post('/auth/reset-password', async (req, res, next) => { try {
    const o = await models_1.Otp.findOne({ phone: req.body.phone, purpose: 'reset' }).sort({ createdAt: -1 });
    if (!o || o.expiresAt < new Date() || !(await bcryptjs_1.default.compare(req.body.otp, o.codeHash)))
        return res.status(400).json({ error: 'OTP_INVALID' });
    const u = await models_1.User.findOne({ phone: req.body.phone });
    u.passwordHash = await bcryptjs_1.default.hash(zod_1.z.string().min(8).parse(req.body.password), 12);
    await u.save();
    ok(res, { reset: true });
}
catch (e) {
    next(e);
} });
exports.api.get('/parlors', async (_req, res, next) => { try {
    ok(res, await models_1.Parlor.find({ status: 'active' }));
}
catch (e) {
    next(e);
} });
exports.api.get('/parlors/nearby', async (req, res, next) => { try {
    const all = await models_1.Parlor.find({ status: 'active' });
    const { lat, lng } = req.query;
    const withD = all.map(p => ({ ...p.toObject(), distanceKm: lat ? Math.round(hav(+lat, +lng, p.lat, p.lng) * 10) / 10 : undefined })).sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
    ok(res, withD);
}
catch (e) {
    next(e);
} });
const hav = (a, b, c, d) => { const R = 6371, x = (c - a) * Math.PI / 180, y = (d - b) * Math.PI / 180; const h = Math.sin(x / 2) ** 2 + Math.cos(a * Math.PI / 180) * Math.cos(c * Math.PI / 180) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
exports.api.get('/parlors/:id', async (req, res, next) => { try {
    ok(res, await models_1.Parlor.findById(req.params.id));
}
catch (e) {
    next(e);
} });
exports.api.get('/parlors/:id/stations', async (req, res, next) => { try {
    ok(res, await models_1.GamingStation.find({ parlorId: req.params.id, status: 'active' }).populate('consoleTypeId'));
}
catch (e) {
    next(e);
} });
exports.api.get('/parlors/:id/games', async (_req, res, next) => { try {
    ok(res, await models_1.Game.find({ status: 'active' }));
}
catch (e) {
    next(e);
} });
exports.api.get('/consoles', async (_req, res, next) => { try {
    ok(res, await models_1.ConsoleType.find({ status: 'active' }));
}
catch (e) {
    next(e);
} });
exports.api.get('/games', async (req, res, next) => { try {
    const q = { status: 'active' };
    if (req.query.q)
        q.title = new RegExp(String(req.query.q), 'i');
    if (req.query.genre)
        q.genre = req.query.genre;
    if (req.query.console)
        q.consoleSlugs = req.query.console;
    ok(res, await models_1.Game.find(q));
}
catch (e) {
    next(e);
} });
exports.api.get('/games/:id', async (req, res, next) => { try {
    ok(res, await models_1.Game.findById(req.params.id));
}
catch (e) {
    next(e);
} });
exports.api.get('/offers', async (_req, res, next) => { try {
    ok(res, await models_1.Coupon.find({ active: true, endsAt: { $gte: new Date() } }));
}
catch (e) {
    next(e);
} });
exports.api.get('/availability', auth_1.requireAuth, async (req, res, next) => { try {
    const { parlorId, stationId, date } = req.query;
    ok(res, await (0, availability_service_1.slotsFor)(parlorId, stationId, date));
}
catch (e) {
    next(e);
} });
exports.api.get('/availability/stations', auth_1.requireAuth, async (req, res, next) => { try {
    const { parlorId, date, start, end } = req.query;
    const sts = await models_1.GamingStation.find({ parlorId, status: 'active' }).populate('consoleTypeId');
    const out = [];
    for (const s of sts) {
        const slots = await (0, availability_service_1.slotsFor)(parlorId, String(s._id), date);
        const free = slots.filter(x => x.startMin >= (0, time_1.toMinutes)(String(start)) && x.endMin <= (0, time_1.toMinutes)(String(end))).every(x => x.available);
        out.push({ station: s, available: free && !s.maintenance });
    }
    ok(res, out);
}
catch (e) {
    next(e);
} });
exports.api.post('/availability/hold', auth_1.requireAuth, async (req, res, next) => { try {
    const { stationId, date, start, end } = req.body;
    const hold = await (0, availability_service_1.createHold)(req.user.id, stationId, date, (0, time_1.toMinutes)(start), (0, time_1.toMinutes)(end), env_1.env.holdMinutes);
    req.app.get('io')?.emit('hold:created', { stationId, date });
    ok(res, hold);
}
catch (e) {
    next(e);
} });
exports.api.delete('/availability/hold/:id', auth_1.requireAuth, async (req, res, next) => { try {
    await models_1.BookingHold.updateOne({ _id: req.params.id, userId: req.user.id }, { $set: { status: 'released' } });
    ok(res, { released: true });
}
catch (e) {
    next(e);
} });
exports.api.post('/coupons/validate', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await (0, booking_service_1.validateCoupon)(req.body.code, req.user.id, req.body.subtotal));
}
catch (e) {
    next(e);
} });
exports.api.post('/bookings', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await (0, booking_service_1.createBookingFromHold)(req.user.id, req.body.holdId, req.body);
    await (0, notification_service_1.notify)(req.user.id, 'booking', b.status === 'confirmed' ? 'Booking confirmed' : 'Booking created — payment pending', `Station booking ${b.code} on ${b.date} ${b.start}`, String(b._id));
    req.app.get('io')?.emit('booking:created', { id: b._id });
    ok(res, b);
}
catch (e) {
    next(e);
} });
exports.api.get('/bookings', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await models_1.Booking.find({ userId: req.user.id }).sort({ createdAt: -1 }).populate('stationId parlorId'));
}
catch (e) {
    next(e);
} });
exports.api.get('/bookings/:id', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id }).populate('stationId parlorId');
    if (!b)
        return res.status(404).json({ error: 'NOT_FOUND' });
    const qr = await qrcode_1.default.toDataURL(b.qrToken);
    ok(res, { ...b.toObject(), qrDataUrl: qr });
}
catch (e) {
    next(e);
} });
exports.api.get('/bookings/verify/:token', async (req, res, next) => { try {
    const b = await models_1.Booking.findOne({ qrToken: req.params.token }).populate('stationId');
    if (!b)
        return res.status(404).json({ valid: false });
    ok(res, { valid: ['confirmed', 'checked_in'].includes(b.status), code: b.code, status: b.status, date: b.date, start: b.start, end: b.end, station: b.stationId?.name });
}
catch (e) {
    next(e);
} });
exports.api.post('/bookings/:id/cancel', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await (0, booking_service_1.cancelBooking)(req.user.id, req.params.id, req.body.reason);
    await (0, notification_service_1.notify)(req.user.id, 'cancellation', 'Booking cancelled', `Booking ${b.code} cancelled. Refund status: ${b.cancel?.refundStatus || 'n/a'}`, String(b._id));
    req.app.get('io')?.emit('booking:cancelled', { id: b._id });
    ok(res, b);
}
catch (e) {
    next(e);
} });
exports.api.post('/bookings/:id/reschedule', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await (0, booking_service_1.reschedule)(req.user.id, req.params.id, req.body.date, req.body.start, req.body.stationId);
    await (0, notification_service_1.notify)(req.user.id, 'reschedule', 'Booking rescheduled', `Booking ${b.code} moved to ${b.date} ${b.start}`, String(b._id));
    ok(res, b);
}
catch (e) {
    next(e);
} });
exports.api.post('/payments/create-order', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await models_1.Booking.findOne({ _id: req.body.bookingId, userId: req.user.id });
    if (!b)
        return res.status(404).json({ error: 'NOT_FOUND' });
    if (!env_1.env.razorpayId || !env_1.env.razorpaySecret)
        return res.status(503).json({ error: 'CONFIG_MISSING', message: 'Razorpay keys not configured on server' });
    const rz = new razorpay_1.default({ key_id: env_1.env.razorpayId, key_secret: env_1.env.razorpaySecret });
    const order = await rz.orders.create({ amount: b.total * 100, currency: 'INR', receipt: b.code });
    const pay = await models_1.Payment.create({ bookingId: b._id, userId: req.user.id, providerOrderId: order.id, amount: b.total, status: 'created' });
    ok(res, { order, payment: pay, keyId: env_1.env.razorpayId });
}
catch (e) {
    next(e);
} });
exports.api.post('/payments/verify', auth_1.requireAuth, async (req, res, next) => { try {
    const { orderId, paymentId, signature, bookingId } = req.body;
    if (!(0, booking_service_1.verifyRazorpaySignature)(orderId, paymentId, signature, env_1.env.razorpaySecret))
        return res.status(400).json({ error: 'SIGNATURE_INVALID' });
    const b = await models_1.Booking.findOne({ _id: bookingId, userId: req.user.id });
    b.paymentStatus = 'paid';
    b.status = 'confirmed';
    await b.save();
    await models_1.Payment.updateOne({ providerOrderId: orderId }, { $set: { providerPaymentId: paymentId, status: 'paid' } });
    await (0, notification_service_1.notify)(req.user.id, 'payment', 'Payment successful', `Payment for booking ${b.code} confirmed`, String(b._id));
    ok(res, b);
}
catch (e) {
    next(e);
} });
exports.api.post('/payments/webhook', async (req, res) => { const sig = req.headers['x-razorpay-signature']; const exp = crypto_1.default.createHmac('sha256', env_1.env.razorpayWebhook).update(JSON.stringify(req.body)).digest('hex'); if (env_1.env.razorpayWebhook && sig !== exp)
    return res.status(400).json({ error: 'WEBHOOK_INVALID' }); res.json({ received: true }); });
exports.api.get('/payments/:id', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await models_1.Payment.findById(req.params.id));
}
catch (e) {
    next(e);
} });
exports.api.get('/notifications', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await models_1.Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(100));
}
catch (e) {
    next(e);
} });
exports.api.patch('/notifications/:id/read', auth_1.requireAuth, async (req, res, next) => { try {
    await models_1.Notification.updateOne({ _id: req.params.id, userId: req.user.id }, { $set: { read: true } });
    ok(res, { read: true });
}
catch (e) {
    next(e);
} });
exports.api.patch('/notifications/read-all', auth_1.requireAuth, async (req, res, next) => { try {
    await models_1.Notification.updateMany({ userId: req.user.id }, { $set: { read: true } });
    ok(res, { read: true });
}
catch (e) {
    next(e);
} });
exports.api.get('/profile', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, safe(await models_1.User.findById(req.user.id)));
}
catch (e) {
    next(e);
} });
exports.api.patch('/profile', auth_1.requireAuth, async (req, res, next) => { try {
    const u = await models_1.User.findById(req.user.id);
    Object.assign(u, { name: req.body.name ?? u.name, email: req.body.email ?? u.email, avatar: req.body.avatar ?? u.avatar, pushToken: req.body.pushToken ?? u.pushToken });
    await u.save();
    ok(res, safe(u));
}
catch (e) {
    next(e);
} });
exports.api.get('/support/config', async (_req, res) => ok(res, { email: process.env.SUPPORT_EMAIL || '', whatsapp: process.env.SUPPORT_WHATSAPP || '', faqs: [{ q: 'How do I cancel?', a: 'Open My Bookings → booking → Cancel. Refund follows the parlor cancellation policy shown before you confirm.' }, { q: 'Pay at parlor?', a: 'Available when the parlor enables it — choose it on the payment screen.' }, { q: 'Slot held for how long?', a: `Your station is held for ${env_1.env.holdMinutes} minutes while you pay.` }] }));
