"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.api = void 0;
const express_1 = require("express");
const password_1 = require("../utils/password");
const qrcode_1 = __importDefault(require("qrcode"));
const zod_1 = require("zod");
const models_1 = require("../models");
const review_service_1 = require("../services/review.service");
const auth_1 = require("../middleware/auth");
const tokens_1 = require("../utils/tokens");
const env_1 = require("../config/env");
const availability_service_1 = require("../services/availability.service");
const booking_service_1 = require("../services/booking.service");
const notification_service_1 = require("../services/notification.service");
const time_1 = require("../utils/time");
const experience_service_1 = require("../services/experience.service");
const experiences_1 = require("../config/experiences");
const google_user_service_1 = require("../services/google-user.service");
const walkin_service_1 = require("../services/walkin.service");
const push_service_1 = require("../services/push.service");
const connect_service_1 = require("../services/connect.service"); // admin PWA push, fire-and-forget, no phone/UTR in payload
const admin_booking_service_1 = require("../services/admin-booking.service");
const pricing_1 = require("../utils/pricing");
const payment_service_1 = require("../services/payment.service");
const gateway_service_1 = require("../services/gateway.service");
exports.api = (0, express_1.Router)();
const ok = (res, d) => res.json({ data: d });
const pub = (res, sec = 60) => res.set('Cache-Control', `public, max-age=${sec}, stale-while-revalidate=${sec * 5}`);
const reg = zod_1.z.object({ name: zod_1.z.string().min(2), phone: zod_1.z.string().regex(/^[6-9]\d{9}$/), email: zod_1.z.string().email().optional().or(zod_1.z.literal('')), password: zod_1.z.string().min(8) });
exports.api.post('/auth/register', async (req, res, next) => { try {
    const b = reg.parse(req.body);
    if (await models_1.User.findOne({ phone: b.phone }))
        return res.status(409).json({ error: 'PHONE_EXISTS' });
    const u = await models_1.User.create({ name: b.name, phone: b.phone, phoneSet: true, email: b.email ? (0, google_user_service_1.normalizeEmail)(b.email) : undefined, passwordHash: await (0, password_1.hashPassword)(b.password) });
    ok(res, { user: safe(u), access: (0, tokens_1.accessToken)(u._id, u.role), refresh: (0, tokens_1.refreshToken)(u._id) });
}
catch (e) {
    next(e);
} });
const safe = (u) => ({ id: u._id, name: u.name, phone: u.phone, email: u.email, age: u.age, phoneSet: !!u.phoneSet, avatar: u.avatar, role: u.role });
const authOut = (res, u) => ok(res, { user: safe(u), access: (0, tokens_1.accessToken)(u._id, u.role), refresh: (0, tokens_1.refreshToken)(u._id) });
exports.api.get('/config/public', async (_req, res, next) => { try {
    pub(res, 15);
    const p = await models_1.Parlor.findOne().select('upiId name reviewUrl paymentConfig openTime closeTime').lean();
    const gw = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
    ok(res, { googleClientId: env_1.env.googleClientId || null, upiId: p?.upiId || null, parlorName: p?.name || 'NOVYX', reviewUrl: p?.reviewUrl || '', gateway: (0, gateway_service_1.publicGateway)(gw), whatsappConfigured: !!(env_1.env.whatsappToken && env_1.env.whatsappPhoneId), emailOtpConfigured: !!(env_1.env.smtpUser && env_1.env.smtpPass), counterWalkinOnly: true, openTime: p?.openTime || '10:00', closeTime: p?.closeTime || '22:00' });
}
catch (e) {
    next(e);
} });
// Private feedback — Google review NAHI hai. /review page se optional form,
// admin Alerts me saaf label ke sath jata hai. Review gating nahi: Google
// review page har star par khulta hai, ye form usse bilkul alag hai.
const feedbackHits = new Map();
exports.api.post('/review/feedback', async (req, res, next) => {
    try {
        const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
        const now = Date.now();
        const hits = (feedbackHits.get(ip) || []).filter(t => now - t < 3600000);
        if (hits.length >= 10)
            return res.status(429).json({ error: 'TOO_MANY', message: 'Bahut zyada feedback bhej diye — kuch der baad try karo' });
        hits.push(now);
        feedbackHits.set(ip, hits);
        const f = (0, review_service_1.sanitizeFeedback)(req.body || {});
        await models_1.AdminAlert.create({ type: 'review_feedback', severity: f.stars <= 2 ? 'warning' : 'info',
            title: `Private feedback (Google review nahi) — ${f.stars} star`,
            body: [f.message || '(koi message nahi)', f.name ? `Naam: ${f.name}` : '', f.phone ? `Phone: ${f.phone}` : ''].filter(Boolean).join('\n') });
        ok(res, { sent: true });
    }
    catch (e) {
        next(e);
    }
});
exports.api.get('/config/walkin', async (req, res, next) => { try {
    const p = await models_1.Parlor.findOne().select('+walkinCode');
    ok(res, { valid: (0, walkin_service_1.isValidWalkinCode)(p, String(req.query.code || '')) });
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/email-otp/request', async (req, res, next) => { try {
    const email = (0, google_user_service_1.normalizeEmail)(zod_1.z.string().email().parse(String(req.body.email || '').trim()));
    if (!env_1.env.smtpUser || !env_1.env.smtpPass)
        return res.status(503).json({ error: 'CONFIG_MISSING', message: 'Email OTP is not configured on the server yet (needs a free Gmail App Password in SMTP_USER/SMTP_PASS). Use password login or Demo login to test.' });
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await models_1.Otp.create({ email, codeHash: await (0, password_1.hashPassword)(code), expiresAt: new Date(Date.now() + 10 * 60000), purpose: 'email-login' });
    const nodemailer = require('nodemailer');
    const t = nodemailer.createTransport({ service: 'gmail', auth: { user: env_1.env.smtpUser, pass: env_1.env.smtpPass } });
    await t.sendMail({ from: `"NOVYX" <${env_1.env.smtpUser}>`, to: email, subject: 'Your NOVYX login OTP', text: `Your OTP is ${code}. It is valid for 10 minutes. Do not share it.` });
    ok(res, { sent: true, expiresInSec: 600 });
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/email-otp/verify', async (req, res, next) => { try {
    const email = (0, google_user_service_1.normalizeEmail)(zod_1.z.string().email().parse(String(req.body.email || '').trim()));
    const o = await models_1.Otp.findOne({ email, purpose: 'email-login' }).sort({ createdAt: -1 });
    if (!o || o.expiresAt < new Date() || !(await (0, password_1.verifyPassword)(String(req.body.otp || ''), o.codeHash)))
        return res.status(400).json({ error: 'OTP_INVALID', message: 'OTP is wrong or expired' });
    await models_1.Otp.deleteMany({ email, purpose: 'email-login' });
    const u = await (0, google_user_service_1.findOrCreateEmailUser)(email, req.body.name, req.body.age ? +req.body.age : undefined);
    authOut(res, u);
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/google', async (req, res, next) => { try {
    if (!env_1.env.googleClientId)
        return res.status(503).json({ error: 'CONFIG_MISSING', message: 'Google login is not configured on the server yet (needs a free Google OAuth Client ID in GOOGLE_CLIENT_ID). Use Email OTP, password login or Demo login to test.' });
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(req.body.idToken || ''))}`);
    if (!r.ok)
        return res.status(401).json({ error: 'GOOGLE_TOKEN_INVALID' });
    const info = await r.json();
    if (info.aud !== env_1.env.googleClientId)
        return res.status(401).json({ error: 'GOOGLE_AUD_MISMATCH' });
    if (!info.email || info.email_verified !== 'true')
        return res.status(401).json({ error: 'GOOGLE_EMAIL_UNVERIFIED' });
    const u = await (0, google_user_service_1.findOrCreateEmailUser)(info.email, info.name, req.body.age ? +req.body.age : undefined, info.picture, info.sub);
    authOut(res, u);
}
catch (e) {
    next(e);
} });
exports.api.post('/auth/login', async (req, res, next) => { try {
    const { identifier, password } = req.body;
    const u = await models_1.User.findOne({ $or: [{ phone: identifier }, { email: identifier }] });
    if (!u || !(await (0, password_1.verifyPassword)(password || '', u.passwordHash)))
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
    await models_1.Otp.create({ phone: req.body.phone, codeHash: await (0, password_1.hashPassword)(code), expiresAt: new Date(Date.now() + 5 * 60000), purpose: 'login' }); // Provider send would go here using SMS_PROVIDER_KEY; code is never returned to client in production.
    res.json({ data: { sent: true, expiresInSec: 300 } });
});
exports.api.post('/auth/forgot-password', async (req, res) => { const u = await models_1.User.findOne({ $or: [{ phone: req.body.identifier }, { email: req.body.identifier }] }); if (!u)
    return ok(res, { sent: true }); if (!env_1.env.smsKey)
    return res.status(503).json({ error: 'CONFIG_MISSING', message: 'OTP provider not configured' }); const code = String(Math.floor(100000 + Math.random() * 900000)); await models_1.Otp.create({ phone: u.phone, codeHash: await (0, password_1.hashPassword)(code), expiresAt: new Date(Date.now() + 10 * 60000), purpose: 'reset' }); ok(res, { sent: true }); });
exports.api.post('/auth/reset-password', async (req, res, next) => { try {
    const o = await models_1.Otp.findOne({ phone: req.body.phone, purpose: 'reset' }).sort({ createdAt: -1 });
    if (!o || o.expiresAt < new Date() || !(await (0, password_1.verifyPassword)(req.body.otp, o.codeHash)))
        return res.status(400).json({ error: 'OTP_INVALID' });
    const u = await models_1.User.findOne({ phone: req.body.phone });
    u.passwordHash = await (0, password_1.hashPassword)(zod_1.z.string().min(8).parse(req.body.password));
    await u.save();
    ok(res, { reset: true });
}
catch (e) {
    next(e);
} });
exports.api.get('/parlors', async (_req, res, next) => { try {
    pub(res, 60);
    ok(res, await models_1.Parlor.find({ status: 'active' }).select('-paymentConfig -walkinCode').lean());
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
    ok(res, await models_1.Game.find({ status: { $in: ['active', 'coming_soon'] } }).lean());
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
exports.api.get('/experiences', async (_req, res, next) => { try {
    pub(res, 10);
    ok(res, await (0, experience_service_1.listExperiences)());
}
catch (e) {
    next(e);
} });
exports.api.post('/bookings/quote', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await (0, booking_service_1.quoteBooking)(req.user.id, req.body || {}));
}
catch (e) {
    next(e);
} });
exports.api.get('/games', async (req, res, next) => { try {
    const q = { status: { $in: ['active', 'coming_soon'] } };
    if (req.query.q)
        q.title = new RegExp(String(req.query.q), 'i');
    if (req.query.genre)
        q.genre = req.query.genre;
    if (req.query.console)
        q.consoleSlugs = req.query.console;
    pub(res, 120);
    ok(res, (await models_1.Game.find(q).lean()).map((g) => ({ ...g, players: (0, pricing_1.gamePlayersOf)(g) })));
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
    pub(res, 60);
    ok(res, await models_1.Coupon.find({ active: true, endsAt: { $gte: new Date() } }).lean());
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
// One batched computation for any number of start times (see
// stationsAvailability): the booking page used to fire one request per
// start hour, each costing hundreds of sequential DB queries.
async function availabilityQuery(q) {
    const ref = q.experienceSlug || q.experienceId;
    let exp = null;
    if (ref) {
        exp = await models_1.GamingExperience.findOne(/^[0-9a-fA-F]{24}$/.test(String(ref)) ? { _id: ref } : { slug: (0, experiences_1.dbSlugFor)(String(ref)) });
        if (!exp)
            throw Object.assign(new Error('EXPERIENCE_NOT_FOUND'), { status: 404 });
    }
    return { parlorId: q.parlorId, date: q.date, exp, players: Math.max(1, Math.floor(+q.playerCount || 1)),
        wantedGames: q.gameIds ? String(q.gameIds).split(',').filter(Boolean) : [] };
}
exports.api.get('/availability/stations', auth_1.requireAuth, async (req, res, next) => {
    try {
        const { start, end } = req.query;
        const byStart = await (0, availability_service_1.stationsAvailability)({ ...await availabilityQuery(req.query),
            ranges: [{ start: String(start), startMin: (0, time_1.toMinutes)(String(start)), endMin: (0, time_1.toMinutes)(String(end)) }] });
        ok(res, byStart[String(start)] || []);
    }
    catch (e) {
        next(e);
    }
});
exports.api.get('/availability/day', auth_1.requireAuth, async (req, res, next) => {
    try {
        const { starts, duration } = req.query;
        const durMin = Math.max(1, Math.round((+duration || 1) * 60));
        const ranges = String(starts || '').split(',').filter(Boolean).map((start) => ({ start, startMin: (0, time_1.toMinutes)(start), endMin: (0, time_1.toMinutes)(start) + durMin }));
        ok(res, await (0, availability_service_1.stationsAvailability)({ ...await availabilityQuery(req.query), ranges }));
    }
    catch (e) {
        next(e);
    }
});
exports.api.get('/availability/flexible', auth_1.requireAuth, async (req, res, next) => {
    try {
        const q = req.query;
        const durMin = [30, 60, 90, 120, 150, 180].includes(+q.durationMinutes) ? +q.durationMinutes : Math.round((+q.duration || 1) * 60);
        ok(res, await (0, availability_service_1.flexibleAvailability)({ ...await availabilityQuery(q), durationMin: durMin, stationId: q.stationId || undefined }));
    }
    catch (e) {
        next(e);
    }
});
exports.api.post('/availability/hold', auth_1.requireAuth, async (req, res, next) => {
    try {
        const { stationId, date, start, end, experienceId, gameIds, couponCode } = req.body || {};
        let { experienceSlug } = req.body || {};
        const players = (0, experiences_1.validatePlayerCount)(req.body?.playerCount ?? 1);
        if (!/^\d{2}:\d{2}$/.test(String(start)) || !/^\d{2}:\d{2}$/.test(String(end)))
            return res.status(400).json({ error: 'INVALID_TIME', message: 'Start time poore minute me chuno (jaise 17:37)' });
        const hours = ((0, time_1.toMinutes)(end) - (0, time_1.toMinutes)(start)) / 60;
        if (![0.5, 1, 1.5, 2, 2.5, 3].includes(hours))
            return res.status(400).json({ error: 'INVALID_DURATION', message: 'Duration 30 min ke steps me 30 min se 3 ghante tak ho sakta hai' });
        // No experience chosen -> derive from the station's console (ps5/ps4) so
        // pricing is always per-person: rate x hours x playerCount - coupon.
        if (!experienceId && !experienceSlug) {
            const st = await models_1.GamingStation.findById(stationId).populate('consoleTypeId');
            experienceSlug = st?.consoleTypeId?.slug;
        }
        const quote = await (0, booking_service_1.quoteBooking)(req.user.id, { experienceId, experienceSlug, durationHours: hours, playerCount: players, couponCode, gameIds: gameIds || [] });
        const hold = await (0, availability_service_1.createHold)(req.user.id, stationId, date, (0, time_1.toMinutes)(start), (0, time_1.toMinutes)(end), env_1.env.holdMinutes, { experienceId, experienceSlug, playerCount: quote.playerCount, gameIds: gameIds || [], quote, couponCode: quote?.couponCode || undefined });
        req.app.get('io')?.emit('hold:created', { stationId, date });
        ok(res, { ...hold.toObject(), quote });
    }
    catch (e) {
        next(e);
    }
});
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
    const { adminWalkin: _strip, ...bookingOpts } = req.body || {};
    const b = await (0, booking_service_1.createBookingFromHold)(req.user.id, req.body.holdId, bookingOpts);
    (0, notification_service_1.notify)(req.user.id, 'booking', b.status === 'confirmed' ? 'Booking confirmed' : 'Booking created — payment pending', `Station booking ${b.code} on ${b.date} ${b.start}`, String(b._id)).catch(() => { });
    (0, push_service_1.notifyAdminPush)({ title: 'Nayi booking aayi', body: `${b.code} · ${b.date} ${b.start}–${b.end} · ₹${b.total} · ${b.paymentStatus}`, url: '/admin/', tag: `booking-${b._id}` });
    req.app.get('io')?.emit('booking:created', { id: b._id });
    ok(res, b);
}
catch (e) {
    next(e);
} });
exports.api.get('/bookings', auth_1.requireAuth, async (req, res, next) => { try {
    ok(res, await models_1.Booking.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(100).populate('stationId parlorId gameIds consoleTypeId').lean());
}
catch (e) {
    next(e);
} });
exports.api.get('/bookings/:id', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id }).populate('stationId parlorId gameIds consoleTypeId');
    if (!b)
        return res.status(404).json({ error: 'NOT_FOUND' });
    let qr = '';
    try {
        const svg = await qrcode_1.default.toString(b.qrToken, { type: 'svg', margin: 1, width: 320 });
        qr = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    }
    catch {
        qr = '';
    }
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
exports.api.post('/bookings/:id/extend', auth_1.requireAuth, async (req, res, next) => {
    try {
        const own = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id }).select('_id');
        if (!own)
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Booking nahi mili' });
        const r = await (0, admin_booking_service_1.extendBooking)(req.params.id, { extraMinutes: req.body?.extraMinutes, extraHours: req.body?.extraHours }, 'user', String(req.body?.idempotencyKey || ''));
        (0, push_service_1.notifyAdminPush)({ title: 'Booking extend hui', body: `${r.booking.code} · naya end ${r.booking.end} · extra ₹${r.extraCharge} · due ₹${r.amountDue}`, url: '/admin/', tag: `extend-${r.booking._id}` });
        ok(res, { ...r, booking: r.booking });
    }
    catch (e) {
        if (e?.status && e?.code)
            return res.status(e.status).json({ error: e.code, message: e.message });
        next(e);
    }
});
exports.api.post('/bookings/:id/cancel', auth_1.requireAuth, async (req, res, next) => { try {
    const b = await (0, booking_service_1.cancelBooking)(req.user.id, req.params.id, req.body.reason);
    await (0, notification_service_1.notify)(req.user.id, 'cancellation', 'Booking cancelled', `Booking ${b.code} cancelled. Refund status: ${b.cancel?.refundStatus || 'n/a'}`, String(b._id));
    (0, push_service_1.notifyAdminPush)({ title: 'Booking cancel hui', body: `${b.code} · ${b.date} ${b.start}–${b.end} · refund ₹${b.cancel?.refundAmount || 0}`, url: '/admin/', tag: `cancelled-${b._id}` });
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
// ── Razorpay checkout (keys admin config me encrypted; secret server-only) ──
exports.api.post('/bookings/:id/razorpay-order', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.razorpayConfig)(parlor);
        // 2026-12-19: KYC reject ke baad test-mode checkout poori tarah band —
        // test payment se booking bina asli paisa confirm ho sakti thi. Live
        // keys aane par hi gateway khulega; tab tak sirf apna UPI system.
        if (!cfg || cfg.mode === 'test')
            return res.status(503).json({ error: 'GATEWAY_DISABLED', message: 'Razorpay band hai — QR se pay karo' });
        const { attempt, expired } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (expired)
            return res.status(410).json({ error: 'ATTEMPT_EXPIRED', message: 'Payment window khatam — dobara booking karo' });
        if (!attempt.gatewayOrderId) {
            const order = await (0, gateway_service_1.createRazorpayOrder)(cfg, { amountPaise: attempt.amountPaise, bookingCode: b.code, attemptId: String(attempt._id) });
            attempt.paymentProvider = 'razorpay';
            attempt.paymentMethod = 'RAZORPAY';
            attempt.gatewayOrderId = order.id;
            attempt.gatewayStatus = 'CREATED';
            attempt.gatewayUpdatedAt = new Date();
            await attempt.save();
            if (!(await models_1.Payment.findOne({ providerOrderId: order.id })))
                await models_1.Payment.create({ bookingId: b._id, userId: req.user.id, provider: 'razorpay', providerOrderId: order.id, amount: attempt.amountPaise / 100, status: 'created', method: 'Razorpay', kind: 'collection', channel: 'online', idempotencyKey: `razorpay-order:${order.id}` });
        }
        const customer = await models_1.User.findById(req.user.id).select('name email phone phoneSet').lean();
        ok(res, { keyId: cfg.keyId, mode: cfg.mode, orderId: attempt.gatewayOrderId, amountPaise: attempt.amountPaise, currency: 'INR', booking: (0, payment_service_1.bookingSummary)(b),
            customer: { name: customer?.name || '', email: customer?.email || '', contact: customer?.phoneSet ? customer.phone : '' } });
    }
    catch (e) {
        next(e);
    }
});
exports.api.post('/bookings/:id/razorpay-verify', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.razorpayConfig)(parlor);
        if (!cfg)
            return res.status(503).json({ error: 'GATEWAY_DISABLED' });
        const orderId = String(req.body?.razorpay_order_id || req.body?.orderId || '');
        const paymentId = String(req.body?.razorpay_payment_id || req.body?.paymentId || '');
        const signature = String(req.body?.razorpay_signature || req.body?.signature || '');
        if (!(0, gateway_service_1.verifyRazorpayCheckout)(orderId, paymentId, signature, cfg.secret))
            return res.status(400).json({ error: 'SIGNATURE_INVALID', message: 'Payment verify nahi hua — dobara pay mat karo, status check karo' });
        const { attempt } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (!attempt || attempt.gatewayOrderId !== orderId)
            return res.status(400).json({ error: 'ORDER_MISMATCH' });
        const pay = await (0, gateway_service_1.fetchRazorpayPayment)(cfg, paymentId);
        if (pay.order_id !== orderId || Math.round(pay.amount) !== Math.round(attempt.amountPaise) || !['captured', 'authorized'].includes(pay.status))
            return res.status(422).json({ error: 'PAYMENT_NOT_CAPTURED', message: 'Payment abhi confirm nahi hua — dobara pay mat karo' });
        attempt.gatewayPaymentId = paymentId;
        attempt.gatewayStatus = 'PAID';
        attempt.gatewayUpdatedAt = new Date();
        attempt.transactionReference = paymentId;
        await attempt.save();
        await (0, payment_service_1.verifyPayment)(b, attempt, { verifiedBy: 'gateway:razorpay' });
        await models_1.Payment.updateOne({ providerOrderId: orderId }, { $set: { providerPaymentId: paymentId, status: 'paid', transactionReference: paymentId, occurredAt: new Date() } });
        (0, push_service_1.notifyAdminPush)({ title: 'Razorpay payment ho gaya', body: `${b.code} · ₹${b.total} · booking confirm`, url: '/admin/', tag: `rzp-${b._id}` });
        ok(res, { paid: true, booking: (0, payment_service_1.bookingSummary)(b) });
    }
    catch (e) {
        next(e);
    }
});
// ── JaduPe checkout (Bearer token admin config me encrypted, server-only) ──
// Docs me webhook signature nahi: confirm sirf server status-check par.
exports.api.post('/bookings/:id/jadupe-order', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.jadupeConfig)(parlor);
        if (!cfg)
            return res.status(503).json({ error: 'GATEWAY_DISABLED', message: 'JaduPe band hai — QR se pay karo' });
        const { attempt, expired } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (expired)
            return res.status(410).json({ error: 'ATTEMPT_EXPIRED', message: 'Payment window khatam — dobara booking karo' });
        if (attempt.paymentProvider === 'jadupe' && attempt.gatewayOrderId && attempt.gatewayCheckoutUrl)
            return ok(res, { provider: 'jadupe', txnId: attempt.gatewayOrderId, paymentLink: attempt.gatewayCheckoutUrl, amountPaise: attempt.amountPaise, booking: (0, payment_service_1.bookingSummary)(b) });
        const customer = await models_1.User.findById(req.user.id).select('name email phone phoneSet').lean();
        const site = (env_1.env.siteUrl || 'https://novyx.novyx-gaming.workers.dev').replace(/\/$/, '');
        const txn = await (0, gateway_service_1.createJadupeTransaction)(cfg.token, { amountPaise: attempt.amountPaise,
            name: customer?.name || '', email: customer?.email || '', mobile: customer?.phoneSet ? customer.phone : '',
            redirectUrl: `${site}/payment/return?booking=${b._id}` });
        attempt.paymentProvider = 'jadupe';
        attempt.paymentMethod = 'JADUPE';
        attempt.gatewayOrderId = txn.txnId;
        attempt.gatewayCheckoutUrl = txn.paymentLink;
        attempt.providerOrderId = txn.txnId;
        attempt.merchantOrderId = b.code;
        attempt.expectedAmountPaise = attempt.amountPaise;
        attempt.holdExpiresAt = attempt.expiresAt;
        attempt.specStatus = 'PAYMENT_INITIATED';
        attempt.gatewayStatus = 'CREATED';
        attempt.gatewayUpdatedAt = new Date();
        await attempt.save();
        if (!(await models_1.Payment.findOne({ providerOrderId: txn.txnId })))
            await models_1.Payment.create({ bookingId: b._id, userId: req.user.id, provider: 'jadupe', providerOrderId: txn.txnId, amount: attempt.amountPaise / 100, status: 'created', method: 'JaduPe', kind: 'collection', channel: 'online', idempotencyKey: `jadupe-order:${txn.txnId}` });
        ok(res, { provider: 'jadupe', txnId: txn.txnId, paymentLink: txn.paymentLink, amountPaise: attempt.amountPaise, booking: (0, payment_service_1.bookingSummary)(b) });
    }
    catch (e) {
        next(e);
    }
});
// Dusre UPI apps gateway ke ANDAR hi: official docs (PDF + Postman,
// 2026-12-21) me sirf 3 API hain aur type ka sirf "any" example hai —
// app-wise type enum documented NAHI hai. Lekin check-payment-status ka
// asal response transaction ke saath app-specific provider links deta hai:
// phonepe_query_url (phonepe://native?data=... p2p checkout) aur
// paytm_query_url (paytmmp://cash_wallet?...&featuretype=money_transfer).
// Hosted payment page bhi yahi links use karta hai (GPay ke liye wahan
// bhi sirf QR share/scan hai, deep link nahi). Generic upi://pay intent
// (query_url) package-wise kholne par payer app "merchant not accepting"
// deta hai (owner phone test 2026-12-21) — isliye generic intent buttons
// NAHI diye jate. Yahan sirf provider ke diye app links verbatim jate
// hain, usi gateway transaction se jude, confirm webhook trigger +
// status-check (exact amount + txn) se hi hota hai.
exports.api.post('/bookings/:id/jadupe-app-links', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.jadupeConfig)(parlor);
        if (!cfg)
            return res.status(503).json({ error: 'GATEWAY_DISABLED', message: 'JaduPe band hai — QR se pay karo' });
        const { attempt, expired } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (expired)
            return res.status(410).json({ error: 'ATTEMPT_EXPIRED', message: 'Payment window khatam — dobara booking karo' });
        if (!(attempt.paymentProvider === 'jadupe' && attempt.gatewayOrderId)) {
            const customer = await models_1.User.findById(req.user.id).select('name email phone phoneSet').lean();
            const site = (env_1.env.siteUrl || 'https://novyx.novyx-gaming.workers.dev').replace(/\/$/, '');
            const txn = await (0, gateway_service_1.createJadupeTransaction)(cfg.token, { amountPaise: attempt.amountPaise,
                name: customer?.name || '', email: customer?.email || '', mobile: customer?.phoneSet ? customer.phone : '',
                redirectUrl: `${site}/payment/return?booking=${b._id}` });
            attempt.paymentProvider = 'jadupe';
            attempt.paymentMethod = 'JADUPE';
            attempt.gatewayOrderId = txn.txnId;
            attempt.gatewayCheckoutUrl = txn.paymentLink;
            attempt.providerOrderId = txn.txnId;
            attempt.merchantOrderId = b.code;
            attempt.expectedAmountPaise = attempt.amountPaise;
            attempt.holdExpiresAt = attempt.expiresAt;
            attempt.specStatus = 'PAYMENT_INITIATED';
            attempt.gatewayStatus = 'CREATED';
            attempt.gatewayUpdatedAt = new Date();
            await attempt.save();
            if (!(await models_1.Payment.findOne({ providerOrderId: txn.txnId })))
                await models_1.Payment.create({ bookingId: b._id, userId: req.user.id, provider: 'jadupe', providerOrderId: txn.txnId, amount: attempt.amountPaise / 100, status: 'created', method: 'JaduPe', kind: 'collection', channel: 'online', idempotencyKey: `jadupe-order:${txn.txnId}` });
        }
        const txn = await (0, gateway_service_1.checkJadupeStatus)(cfg.token, attempt.gatewayOrderId);
        const queryUrl = String(txn.query_url || '');
        const m = queryUrl.match(/^upi:\/\/pay\?(.+)$/i);
        const am = m ? new URLSearchParams(m[1]).get('am') : null;
        if (!m || Math.round(parseFloat(String(am)) * 100) !== Math.round(attempt.amountPaise))
            return ok(res, { provider: 'jadupe', txnId: attempt.gatewayOrderId, appLinks: null, amountPaise: attempt.amountPaise, message: 'App link nahi mila — Pay Now ya QR se pay karo' });
        // Provider ke app-specific links, sirf expected scheme wale hi pass karo.
        const phonepeUrl = String(txn.phonepe_query_url || '');
        const paytmUrl = String(txn.paytm_query_url || '');
        const appLinks = {
            phonepe: phonepeUrl.startsWith('phonepe://native?') ? phonepeUrl : null,
            paytm: paytmUrl.startsWith('paytmmp://cash_wallet?') ? paytmUrl : null,
        };
        res.set('Cache-Control', 'no-store');
        ok(res, { provider: 'jadupe', txnId: attempt.gatewayOrderId, appLinks, paymentLink: attempt.gatewayCheckoutUrl || '', amountPaise: attempt.amountPaise });
    }
    catch (e) {
        next(e);
    }
});
// NOVYX PAY V3.0 — SDK checkout PRIMARY working route hai (owner confirm
// 2026-12-21: "sdk integrate kia the bs wo kaam kia tha"). Official SDK
// (jadupe.com/sdk/checkout.js) ko token browser me chahiye; token sirf
// authenticated booking owner ko, no-store, is endpoint se milta hai —
// public config me kabhi nahi. Amount/payload server banata hai, browser
// amount badal nahi sakta (confirm status API + exact amount par hi).
exports.api.post('/bookings/:id/jadupe-sdk-session', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.jadupeConfig)(parlor);
        if (!cfg)
            return res.status(503).json({ error: 'GATEWAY_DISABLED', message: 'JaduPe band hai — QR se pay karo' });
        const { attempt, expired } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (expired)
            return res.status(410).json({ error: 'ATTEMPT_EXPIRED', message: 'Payment window khatam — dobara booking karo' });
        attempt.paymentProvider = 'jadupe';
        attempt.paymentMethod = 'JADUPE';
        attempt.merchantOrderId = b.code;
        attempt.expectedAmountPaise = attempt.amountPaise;
        attempt.holdExpiresAt = attempt.expiresAt;
        attempt.specStatus = 'PAYMENT_INITIATED';
        attempt.gatewayUpdatedAt = new Date();
        await attempt.save();
        const customer = await models_1.User.findById(req.user.id).select('name email phone phoneSet').lean();
        const site = (env_1.env.siteUrl || 'https://novyx.novyx-gaming.workers.dev').replace(/\/$/, '');
        res.set('Cache-Control', 'no-store');
        ok(res, { provider: 'jadupe', token: cfg.token, amountPaise: attempt.amountPaise, payload: {
                type: 'any', user_name: customer?.name || 'Customer',
                user_email: customer?.email || 'customer@novyx.in',
                user_mobile: String(customer?.phoneSet ? customer.phone : '').replace(/\D/g, '').slice(-10) || '9999999999',
                amount: Math.round(attempt.amountPaise) / 100,
                redirect_url: `${site}/payment/return?booking=${b._id}`
            } });
    }
    catch (e) {
        next(e);
    }
});
// SDK se txn id mile to register karo (sirf khali/same txn par — dusra txn
// overwrite nahi hoga); confirm phir bhi status-check se hi.
exports.api.post('/bookings/:id/jadupe-register-txn', auth_1.requireAuth, async (req, res, next) => {
    try {
        const txnId = String(req.body?.txnId || '').trim().slice(0, 120);
        if (!txnId)
            return res.status(400).json({ error: 'TXN_REQUIRED' });
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { paid: true, alreadyPaid: true });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const { attempt } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (attempt.gatewayOrderId && attempt.gatewayOrderId !== txnId)
            return ok(res, { registered: false, reason: 'attempt par pehle se dusra txn hai' });
        attempt.paymentProvider = 'jadupe';
        attempt.paymentMethod = 'JADUPE';
        attempt.gatewayOrderId = txnId;
        attempt.providerOrderId = txnId;
        attempt.gatewayStatus = 'CREATED';
        attempt.gatewayUpdatedAt = new Date();
        await attempt.save();
        if (!(await models_1.Payment.findOne({ providerOrderId: txnId })))
            await models_1.Payment.create({ bookingId: b._id, userId: req.user.id, provider: 'jadupe', providerOrderId: txnId, amount: attempt.amountPaise / 100, status: 'created', method: 'JaduPe', kind: 'collection', channel: 'online', idempotencyKey: `jadupe-order:${txnId}` });
        ok(res, { registered: true, txnId });
    }
    catch (e) {
        next(e);
    }
});
exports.api.post('/bookings/:id/payment-method', auth_1.requireAuth, async (req, res, next) => {
    try {
        const app = String(req.body?.app || '').toLowerCase();
        if (!['phonepe', 'gpay', 'paytm', 'bhim', 'navi', 'amazonpay', 'cred', 'whatsapp', 'other', 'qr'].includes(app))
            return res.status(400).json({ error: 'INVALID_APP' });
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const { attempt } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (attempt && attempt.status === 'awaiting_payment') {
            attempt.selectedPaymentMethod = app;
            if (attempt.paymentProvider === 'jadupe')
                attempt.specStatus = 'PAYMENT_INITIATED';
            await attempt.save();
        }
        ok(res, { recorded: true, app });
    }
    catch (e) {
        next(e);
    }
});
exports.api.post('/bookings/:id/jadupe-verify', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        if (b.paymentStatus === 'paid')
            return ok(res, { paid: true, alreadyPaid: true, booking: (0, payment_service_1.bookingSummary)(b) });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, gateway_service_1.jadupeConfig)(parlor);
        if (!cfg)
            return res.status(503).json({ error: 'GATEWAY_DISABLED' });
        const { attempt } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (!attempt || attempt.paymentProvider !== 'jadupe' || !attempt.gatewayOrderId)
            return ok(res, { paid: false, status: 'waiting', message: 'Payment verify ho raha hai — dobara pay mat karo', booking: (0, payment_service_1.bookingSummary)(b) });
        const txn = await (0, gateway_service_1.checkJadupeStatus)(cfg.token, attempt.gatewayOrderId);
        attempt.gatewayStatus = String(txn.status || 'UNKNOWN').toUpperCase();
        attempt.gatewayUpdatedAt = new Date();
        attempt.providerStatus = String(txn.status || '');
        attempt.providerOrderId = attempt.gatewayOrderId;
        if (attempt.status === 'awaiting_payment')
            attempt.specStatus = 'VERIFICATION_PENDING';
        if (!(0, gateway_service_1.jadupePaymentConfirmed)(txn, attempt.amountPaise, attempt.gatewayOrderId)) {
            await attempt.save();
            return ok(res, { paid: false, status: txn.status || 'ongoing', message: 'Payment abhi confirm nahi hua — dobara pay mat karo, thodi der me check karo', booking: (0, payment_service_1.bookingSummary)(b) });
        }
        attempt.gatewayStatus = 'PAID';
        attempt.gatewayPaymentId = attempt.gatewayOrderId;
        attempt.providerPaymentId = attempt.gatewayOrderId;
        attempt.receivedAmountPaise = attempt.amountPaise;
        attempt.transactionReference = attempt.gatewayOrderId;
        await attempt.save();
        await (0, payment_service_1.verifyPayment)(b, attempt, { verifiedBy: 'gateway:jadupe' });
        await models_1.Payment.updateOne({ providerOrderId: attempt.gatewayOrderId }, { $set: { providerPaymentId: attempt.gatewayOrderId, status: 'paid', transactionReference: attempt.gatewayOrderId, occurredAt: new Date() } });
        (0, push_service_1.notifyAdminPush)({ title: 'JaduPe payment ho gaya', body: `${b.code} · ₹${b.total} · booking confirm`, url: '/admin/', tag: `jdp-${b._id}` });
        ok(res, { paid: true, booking: (0, payment_service_1.bookingSummary)(b) });
    }
    catch (e) {
        next(e);
    }
});
// ── UPI payment engine (manual QR + UTR claim; see PAYMENT-ENGINE.md) ──────
// Personal recipient VPA => intent links unsupported (payer-app risk policy);
// intentUri har mode me; tr/url/orgid/sign kabhi nahi, mc sirf genuine QR wala.
exports.api.get('/payments/upi-details', async (_req, res, next) => {
    try {
        const p = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const cfg = (0, payment_service_1.resolvePaymentConfig)(p);
        if (!cfg.recipientVpa)
            return res.status(503).json({ error: 'CONFIG_MISSING', message: 'UPI ID is not set yet. Admin can set it in Admin > Settings.' });
        ok(res, { upiId: cfg.recipientVpa, upiName: cfg.registeredName, parlorName: p.name,
            paymentMode: cfg.paymentMode, recipientVpa: cfg.recipientVpa, registeredName: cfg.registeredName,
            providerName: cfg.providerName, merchantIntentEnabled: cfg.merchantIntentEnabled,
            verifiedMerchantConfiguration: cfg.verifiedMerchantConfiguration, intentSupported: cfg.intentSupported,
            merchantQrAsset: cfg.merchantQrAsset, staticQr: cfg.staticQr, gateway: (0, gateway_service_1.publicGateway)(p) });
    }
    catch (e) {
        next(e);
    }
});
exports.api.post('/bookings/:id/payment-attempt', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id }).populate('stationId consoleTypeId');
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const parlor = await models_1.Parlor.findOne().select('+paymentConfig.gatewaySecretEnc');
        const { attempt, config, expired } = await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor);
        if (expired)
            return res.status(410).json({ error: 'ATTEMPT_EXPIRED',
                message: 'Payment window khatam ho gaya — slot release ho gaya hai. Agar payment ho gaya hai to UTR submit karo, parlor verify karega.',
                data: { attempt, booking: (0, payment_service_1.bookingSummary)(b), serverNow: new Date().toISOString() } });
        const amountPaise = attempt?.amountPaise ?? (0, payment_service_1.amountPaiseOf)(b);
        const upiQ = (attempt?.recipientVpaSnapshot || config.recipientVpa) ? (0, payment_service_1.buildUpiQueries)({ pa: attempt?.recipientVpaSnapshot || config.recipientVpa,
            pn: (config.intentSupported && config.providerName) ? config.providerName
                : (attempt?.recipientNameSnapshot || config.registeredName || parlor?.name || 'NOVYX'),
            amountPaise, tn: b.code, mc: config.merchantMcc }) : null;
        const qrUri = upiQ?.upiUri ?? null;
        ok(res, { attempt, booking: (0, payment_service_1.bookingSummary)(b),
            payment: { ...config, amount: amountPaise / 100, amountPaise, payableAmountStr: (amountPaise / 100).toFixed(2), baseAmountPaise: attempt?.baseAmountPaise ?? null, uniqueOffsetPaise: attempt?.uniqueOffsetPaise ?? 0, qrUri,
                intentUri: qrUri, intentUriNoAmount: upiQ?.upiUriNoAmount ?? null, upiUri: qrUri, upiUriNoAmount: upiQ?.upiUriNoAmount ?? null,
                withAmountQuery: upiQ?.withAmountQuery ?? null, withoutAmountQuery: upiQ?.withoutAmountQuery ?? null,
                staticQr: config.staticQr, merchantQrAsset: config.merchantQrAsset, gateway: (0, gateway_service_1.publicGateway)(parlor) },
            serverNow: new Date().toISOString() });
    }
    catch (e) {
        next(e);
    }
});
exports.api.get('/bookings/:id/payment-status', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const { attempt, serverNow, expiresAt } = await (0, payment_service_1.paymentStatusFor)(b);
        // Navi Connect evidence flag: detected != paid; admin verification decides.
        const detected = await (0, connect_service_1.paymentDetectedFor)(b).catch(() => ({ paymentDetected: false, detectedAt: null, detectionStatus: null }));
        ok(res, { bookingStatus: b.status, paymentStatus: b.paymentStatus, attempt, serverNow, expiresAt, specState: (0, gateway_service_1.specStateOf)(attempt, b), ...detected,
            booking: { id: String(b._id), code: b.code, total: b.total, status: b.status, paymentStatus: b.paymentStatus } });
    }
    catch (e) {
        next(e);
    }
});
// Manual claim: UTR optional (12-digit if given), duplicate-proof, Pending Verification; never marks paid.
exports.api.post('/bookings/:id/upi-paid', auth_1.requireAuth, async (req, res, next) => {
    try {
        const b = await models_1.Booking.findOne({ _id: req.params.id, userId: req.user.id });
        if (!b)
            return res.status(404).json({ error: 'NOT_FOUND' });
        const parlor = await models_1.Parlor.findOne();
        const { attempt, idempotent } = await (0, payment_service_1.claimUpiPayment)(b, parlor, req.body?.transactionReference, new Date(), req.body?.utrLast4);
        const auto = await (0, connect_service_1.tryTwoSidedAutoConfirm)({ bookingId: b._id }).catch(() => null);
        const fresh = auto?.confirmed ? await models_1.Booking.findById(b._id) : b;
        ok(res, { ...fresh.toObject(), attempt, idempotent, autoConfirmed: !!auto?.confirmed, autoConfirmReason: auto?.reason || null });
    }
    catch (e) {
        next(e);
    }
});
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
    if (req.body.phone != null) {
        const phone = String(req.body.phone).replace(/\D/g, '').slice(-10);
        if (!/^[6-9]\d{9}$/.test(phone))
            return res.status(400).json({ error: 'INVALID_PHONE', message: 'Valid 10-digit mobile number dalo' });
        const dup = await models_1.User.findOne({ phone, _id: { $ne: u._id } });
        if (dup)
            return res.status(409).json({ error: 'PHONE_EXISTS', message: 'Ye number pehle se kisi account pe hai' });
        u.phone = phone;
        u.phoneSet = true;
    }
    Object.assign(u, { name: req.body.name ?? u.name, email: req.body.email ?? u.email, age: req.body.age != null ? +req.body.age : u.age, avatar: req.body.avatar ?? u.avatar, pushToken: req.body.pushToken ?? u.pushToken });
    await u.save();
    ok(res, safe(u));
}
catch (e) {
    next(e);
} });
exports.api.get('/support/config', async (_req, res) => ok(res, { email: process.env.SUPPORT_EMAIL || '', whatsapp: process.env.SUPPORT_WHATSAPP || '', faqs: [{ q: 'How do I cancel?', a: 'Open My Bookings → booking → Cancel. Refund follows the parlor cancellation policy shown before you confirm.' }, { q: 'Pay at parlor?', a: 'Available when the parlor enables it — choose it on the payment screen.' }, { q: 'Slot held for how long?', a: `Your station is held for ${env_1.env.holdMinutes} minutes while you pay.` }] }));
