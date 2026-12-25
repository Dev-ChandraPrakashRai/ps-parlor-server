"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateCoupon = validateCoupon;
exports.quoteBooking = quoteBooking;
exports.createBookingFromHold = createBookingFromHold;
exports.cancelBooking = cancelBooking;
exports.reschedule = reschedule;
exports.verifyRazorpaySignature = verifyRazorpaySignature;
const crypto_1 = __importDefault(require("crypto"));
const models_1 = require("../models");
const pricing_1 = require("../utils/pricing");
const availability_service_1 = require("./availability.service");
const experience_service_1 = require("./experience.service");
const experiences_1 = require("../config/experiences");
const tokens_1 = require("../utils/tokens");
const availability_service_2 = require("./availability.service");
const time_1 = require("../utils/time");
const walkin_service_1 = require("./walkin.service");
const flexible_service_1 = require("./flexible.service");
async function validateCoupon(code, userId, subtotal) { const c = await models_1.Coupon.findOne({ code: code.toUpperCase(), active: true }); if (!c)
    return { valid: false, reason: 'Invalid coupon' }; const now = new Date(); if (c.startsAt && now < c.startsAt)
    return { valid: false, reason: 'Coupon not started' }; if (c.endsAt && now > c.endsAt)
    return { valid: false, reason: 'Coupon expired' }; if (c.totalLimit && c.usedCount >= c.totalLimit)
    return { valid: false, reason: 'Coupon usage limit reached' }; const used = c.usedBy.filter((u) => String(u) === userId).length; if (used >= (c.perUserLimit || 1))
    return { valid: false, reason: 'You have already used this coupon' }; const r = (0, pricing_1.applyCoupon)(subtotal, c); return { ...r, coupon: c }; }
async function quoteBooking(userId, opts) {
    const exp = await (0, availability_service_1.resolveExperience)(opts.experienceSlug || opts.experienceId);
    if (!exp)
        throw Object.assign(new Error('Experience required'), { status: 400, code: 'EXPERIENCE_REQUIRED' });
    const hours = +opts.durationHours || 0;
    let players = (0, experiences_1.validatePlayerCount)(opts.playerCount ?? 1);
    if (!(0, pricing_1.isValidDurationHours)(hours))
        throw Object.assign(new Error('Duration 30 min ke steps me 30 min se 3 ghante tak ho sakta hai'), { status: 400, code: 'DURATION_INVALID' });
    if (players < (exp.minPlayers || 1) || players > (exp.maxPlayers || 4))
        throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${exp.maxPlayers || 4} ke beech hone chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
    // Live console rate: PS5/PS4 from console price, wheel from parlor rate.
    // Game extra (admin Games page) uske upar judta hai — server hi price
    // decide karta hai, browser ka bheja amount kabhi trust nahi hota.
    const consoleRatePaise = await (0, experience_service_1.ratePaiseFor)(exp.slug);
    const gameIds = [...(opts.gameIds || []), ...(opts.gameId ? [opts.gameId] : [])].filter(Boolean);
    let games = [];
    if (gameIds.length) {
        games = await models_1.Game.find({ _id: { $in: gameIds } }).lean();
        if (games.length !== new Set(gameIds.map(String)).size)
            throw Object.assign(new Error('Selected game nahi mila'), { status: 400, code: 'GAME_NOT_FOUND' });
        const key = (0, experiences_1.gameConsoleKey)(exp.slug);
        const wrong = games.find((g) => !(g.consoleSlugs || []).includes(key));
        if (wrong)
            throw Object.assign(new Error(wrong.title + ' is console par available nahi hai'), { status: 400, code: 'GAME_INCOMPATIBLE' });
        const notActive = games.find((g) => g.status !== 'active');
        if (notActive)
            throw Object.assign(new Error(notActive.title + (notActive.status === 'coming_soon' ? ' abhi coming soon hai — booking jald start hogi' : ' abhi available nahi hai')), { status: 422, code: 'GAME_UNAVAILABLE' });
        // Players: game ke set players MAX hain; user 1..max chun sakta hai.
        const maxP = (0, pricing_1.maxGamePlayers)(games);
        if (maxP != null && (players < 1 || players > maxP))
            throw Object.assign(new Error(`Is game me 1-${maxP} players ho sakte hain`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
        if (players < (exp.minPlayers || 1) || players > (exp.maxPlayers || 4))
            throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${exp.maxPlayers || 4} ke beech hone chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
    }
    const gameRatePaise = Math.round((0, pricing_1.gameExtraPerHour)(games) * 100);
    const ratePaise = consoleRatePaise + gameRatePaise;
    let coupon = null;
    if (opts.couponCode) {
        const subtotalRupees = ratePaise * hours * players / 100;
        const v = await validateCoupon(opts.couponCode, userId, subtotalRupees);
        if (!v.valid)
            throw Object.assign(new Error(v.reason), { status: 400, code: 'COUPON_INVALID' });
        coupon = v.coupon;
    }
    const q = (0, pricing_1.quotePaise)(ratePaise, hours, players, coupon);
    if (!q.valid)
        throw Object.assign(new Error(q.reason), { status: 400, code: 'COUPON_INVALID' });
    return { experienceId: String(exp._id), experienceSlug: (0, experiences_1.publicSlugFor)(exp.slug), experienceName: exp.name, consoleRatePaise, consoleRatePerHour: consoleRatePaise / 100, gameRatePaise, gameRatePerHour: gameRatePaise / 100, gameId: games[0] ? String(games[0]._id) : null, gameIds: games.map((g) => String(g._id)), gameName: games.map((g) => g.title).join(', ') || null, pricePerHourPerPersonPaise: ratePaise, ratePerHour: ratePaise / 100, ratePerPersonPerHour: ratePaise / 100, durationHours: hours, playerCount: players, subtotalPaise: q.subtotalPaise, discountPaise: q.discountPaise, totalPaise: q.totalPaise, subtotal: q.subtotalPaise / 100, discount: q.discountPaise / 100, total: q.totalPaise / 100, couponCode: coupon?.code || null };
}
async function createBookingFromHold(userId, holdId, opts) {
    if (opts.idempotencyKey) {
        const existing = await models_1.Booking.findOne({ idempotencyKey: opts.idempotencyKey, userId });
        if (existing)
            return existing;
    }
    const hold = await models_1.BookingHold.findOne({ _id: holdId, userId, status: 'active' });
    if (!hold)
        throw Object.assign(new Error('Hold not found or expired'), { status: 409, code: 'HOLD_EXPIRED' });
    if (hold.expiresAt < new Date()) {
        hold.status = 'expired';
        await hold.save();
        throw Object.assign(new Error('Hold expired'), { status: 409, code: 'HOLD_EXPIRED' });
    }
    // Duplicate guard: same user, same date, overlapping time par pehle se
    // pending/confirmed booking hai to wahi return karo — payment page error
    // par dobara book karne se dusri booking (dusra station) nahi banegi.
    const dup = opts.adminWalkin ? null : await models_1.Booking.findOne({ userId, date: hold.date, status: { $in: ['pending', 'confirmed', 'checked_in'] }, startMin: { $lt: hold.endMin }, endMin: { $gt: hold.startMin } });
    if (dup) {
        hold.status = 'released';
        await hold.save();
        return dup;
    }
    const st = await models_1.GamingStation.findById(hold.stationId);
    const ct = await models_1.ConsoleType.findById(st.consoleTypeId);
    const hours = (hold.endMin - hold.startMin) / 60;
    // NOVYX: playerCount/experienceSlug may arrive on the booking body;
    // absent values fall back to the hold. A change re-quotes (and re-validates
    // station compatibility) instead of silently keeping the hold snapshot.
    let wantPlayers = opts.playerCount != null ? (0, experiences_1.validatePlayerCount)(opts.playerCount) : (hold.playerCount || 1);
    const wantSlug = opts.experienceSlug || opts.experienceId || hold.experienceSlug;
    const wantGameIds = (opts.gameIds || hold.gameIds || []).map(String);
    const holdGameIds = (hold.gameIds || []).map(String);
    const gamesChanged = wantGameIds.length !== holdGameIds.length || wantGameIds.some((id) => !holdGameIds.includes(id));
    // Players fix nahi: user ka count 1..game-max re-quote/validate me check hota hai.
    if (wantSlug && (wantPlayers !== (hold.playerCount || 1) || gamesChanged || (0, experiences_1.publicSlugFor)(String(wantSlug)) !== (0, experiences_1.publicSlugFor)(String(hold.experienceSlug || '')) || hold.totalPaise == null || (opts.couponCode && opts.couponCode.toUpperCase() !== (hold.couponCode || '').toUpperCase()))) {
        const exp = await (0, availability_service_1.resolveExperience)(String(wantSlug));
        await (0, availability_service_1.validateExperienceForStation)(exp, String(hold.stationId), wantPlayers, wantGameIds);
        const q = await quoteBooking(userId, { experienceSlug: exp.slug, durationHours: hours, playerCount: wantPlayers, couponCode: opts.couponCode || hold.couponCode, gameIds: wantGameIds });
        hold.experienceId = exp._id;
        hold.experienceSlug = q.experienceSlug;
        hold.experienceName = q.experienceName;
        hold.experienceNameSnapshot = q.experienceName;
        hold.playerCount = wantPlayers;
        hold.pricePerHourPerPersonPaise = q.pricePerHourPerPersonPaise;
        hold.consoleRatePaise = q.consoleRatePaise;
        hold.gameRatePaise = q.gameRatePaise;
        hold.gameNameSnapshot = q.gameName || undefined;
        hold.gameIds = wantGameIds;
        hold.subtotalPaise = q.subtotalPaise;
        hold.discountPaise = q.discountPaise;
        hold.totalPaise = q.totalPaise;
        hold.couponCode = q.couponCode || undefined;
        await hold.save();
    }
    // Holds carry an immutable per-person quote snapshot; the booking is priced
    // from that snapshot, never re-priced. Legacy holds without a snapshot fall
    // back to console per-hour pricing.
    const hasQuote = hold.totalPaise != null && hold.subtotalPaise != null;
    const priced = hasQuote ? { subtotal: hold.subtotalPaise / 100, tax: 0, total: hold.totalPaise / 100 } : (0, pricing_1.priceFor)(hours, ct.pricePerHour * (hold.playerCount || 1), 0);
    let discount = hasQuote ? (hold.discountPaise || 0) / 100 : 0, coupon = null;
    const couponCode = opts.couponCode || hold.couponCode;
    if (couponCode) {
        const v = await validateCoupon(couponCode, userId, priced.subtotal);
        if (!v.valid)
            throw Object.assign(new Error(v.reason), { status: 400, code: 'COUPON_INVALID' });
        if (!hasQuote)
            discount = v.discount || 0;
        coupon = v.coupon;
    }
    const parlor = await models_1.Parlor.findById(hold.parlorId).select('+walkinCode');
    (0, flexible_service_1.assertShopOpen)(parlor?.closures, hold.date, hold.startMin, hold.endMin, (0, time_1.toMinutes)(parlor?.openTime || '10:00'), (0, time_1.toMinutes)(parlor?.closeTime || '22:00'));
    // Anti fake-booking: Pay at Counter only for walk-in customers who
    // scanned the parlor QR (?walkin=<code>). Online users must pay UPI.
    const counterRequested = opts.paymentMethod === 'counter' || !!opts.payAtParlor;
    if (counterRequested && !opts.adminWalkin && !(0, walkin_service_1.isValidWalkinCode)(parlor, opts.walkinCode))
        throw Object.assign(new Error('Pay at Counter sirf parlor me Walk-in QR scan karne par milta hai. Online booking ke liye UPI se pay karo.'), { status: 403, code: 'COUNTER_WALKIN_ONLY' });
    const payAt = counterRequested && parlor.payAtParlor;
    const isUpi = opts.paymentMethod === 'upi';
    const bk = await models_1.Booking.create({ code: (0, tokens_1.bookingCode)(), userId, parlorId: hold.parlorId, stationId: hold.stationId, consoleTypeId: ct._id, date: hold.date, start: fmt(hold.startMin), end: fmt(hold.endMin), startMin: hold.startMin, endMin: hold.endMin, durationHours: hours, gameIds: opts.gameIds || hold.gameIds || [], gameNameSnapshot: hold.gameNameSnapshot, consoleRatePaise: hold.consoleRatePaise, gameRatePaise: hold.gameRatePaise, source: (opts.source || 'app'), paymentMethod: opts.paymentMethod || (payAt ? 'counter' : undefined), experienceId: hold.experienceId, experienceSlug: hold.experienceSlug ? (0, experiences_1.publicSlugFor)(hold.experienceSlug) : undefined, experienceName: hold.experienceName || hold.experienceNameSnapshot, experienceNameSnapshot: hold.experienceNameSnapshot, playerCount: hold.playerCount || 1, pricePerHourPerPersonPaise: hold.pricePerHourPerPersonPaise, subtotalPaise: hasQuote ? hold.subtotalPaise : Math.round(priced.subtotal * 100), discountPaise: Math.round(discount * 100), totalPaise: hasQuote ? hold.totalPaise : Math.round((priced.subtotal - discount) * 100), idempotencyKey: opts.idempotencyKey || undefined, subtotal: priced.subtotal, tax: 0, discount, total: priced.subtotal - discount, couponCode: coupon?.code, paymentStatus: isUpi ? 'upi_pending' : (payAt ? 'pay_at_parlor' : 'pending'), status: payAt ? 'confirmed' : 'pending', qrToken: (0, tokens_1.qrToken)(), scheduledStartAt: hold.scheduledStartAt || (0, flexible_service_1.istToUtc)(hold.date, hold.startMin), scheduledEndAt: hold.scheduledEndAt || (0, flexible_service_1.istToUtc)(hold.date, hold.endMin), durationMinutes: hold.endMin - hold.startMin, startMode: hold.startMode || 'SCHEDULED' });
    hold.status = 'converted';
    await hold.save();
    if (coupon) {
        coupon.usedCount++;
        coupon.usedBy.push(userId);
        await coupon.save();
    }
    return bk;
}
const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
async function cancelBooking(userId, id, reason = '') { const b = await models_1.Booking.findOne({ _id: id, userId }); if (!b)
    throw Object.assign(new Error('Booking not found'), { status: 404 }); if (['cancelled', 'completed'].includes(b.status))
    throw Object.assign(new Error('Cannot cancel this booking'), { status: 400 }); const parlor = await models_1.Parlor.findById(b.parlorId); const start = new Date(`${b.date}T${b.start}:00`); const hrs = (start.getTime() - Date.now()) / 3600000; const fee = hrs >= (parlor?.cancelFreeHours ?? 2) ? 0 : Math.round(b.total * 0.5); const refund = b.paymentStatus === 'paid' ? b.total - fee : 0; b.status = 'cancelled'; b.cancel = { reason, fee, refundAmount: refund, refundStatus: b.paymentStatus === 'paid' ? 'refund_pending' : 'not_eligible', at: new Date() }; await b.save(); return b; }
async function reschedule(userId, id, date, start, stationId) { const b = await models_1.Booking.findOne({ _id: id, userId }); if (!b)
    throw Object.assign(new Error('Booking not found'), { status: 404 }); if (!['confirmed', 'pending'].includes(b.status))
    throw Object.assign(new Error('Reschedule not allowed'), { status: 400 }); const sMin = (0, time_1.toMinutes)(start), eMin = sMin + (b.durationMinutes || b.durationHours * 60); const parlor = await models_1.Parlor.findById(b.parlorId).select('openTime closeTime closures').lean(); (0, flexible_service_1.validateInterval)(date, sMin, eMin - sMin, new Date(), (0, time_1.toMinutes)(parlor?.openTime || '10:00'), (0, time_1.toMinutes)(parlor?.closeTime || '22:00')); (0, flexible_service_1.assertShopOpen)(parlor?.closures, date, sMin, eMin, (0, time_1.toMinutes)(parlor?.openTime || '10:00'), (0, time_1.toMinutes)(parlor?.closeTime || '22:00')); const stId = stationId || String(b.stationId); if (!(await (0, availability_service_2.isFree)(stId, date, sMin, eMin, String(b._id))))
    throw Object.assign(new Error('New slot unavailable'), { status: 409, code: 'SLOT_TAKEN' }); b.rescheduleHistory.push({ fromDate: b.date, toDate: date, fromStart: b.start, toStart: start, at: new Date() }); b.date = date; b.start = start; b.end = fmt(eMin); b.startMin = sMin; b.endMin = eMin; b.stationId = stId; b.scheduledStartAt = (0, flexible_service_1.istToUtc)(date, sMin); b.scheduledEndAt = (0, flexible_service_1.istToUtc)(date, eMin); b.durationMinutes = eMin - sMin; await b.save(); return b; }
function verifyRazorpaySignature(orderId, paymentId, signature, secret) { const body = orderId + '|' + paymentId; const exp = crypto_1.default.createHmac('sha256', secret).update(body).digest('hex'); return crypto_1.default.timingSafeEqual(Buffer.from(exp), Buffer.from(signature)); }
