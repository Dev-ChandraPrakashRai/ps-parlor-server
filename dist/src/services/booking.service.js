"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateCoupon = validateCoupon;
exports.createBookingFromHold = createBookingFromHold;
exports.cancelBooking = cancelBooking;
exports.reschedule = reschedule;
exports.verifyRazorpaySignature = verifyRazorpaySignature;
const crypto_1 = __importDefault(require("crypto"));
const models_1 = require("../models");
const pricing_1 = require("../utils/pricing");
const tokens_1 = require("../utils/tokens");
const availability_service_1 = require("./availability.service");
const time_1 = require("../utils/time");
async function validateCoupon(code, userId, subtotal) { const c = await models_1.Coupon.findOne({ code: code.toUpperCase(), active: true }); if (!c)
    return { valid: false, reason: 'Invalid coupon' }; const now = new Date(); if (c.startsAt && now < c.startsAt)
    return { valid: false, reason: 'Coupon not started' }; if (c.endsAt && now > c.endsAt)
    return { valid: false, reason: 'Coupon expired' }; if (c.totalLimit && c.usedCount >= c.totalLimit)
    return { valid: false, reason: 'Coupon usage limit reached' }; const used = c.usedBy.filter((u) => String(u) === userId).length; if (used >= (c.perUserLimit || 1))
    return { valid: false, reason: 'You have already used this coupon' }; const r = (0, pricing_1.applyCoupon)(subtotal, c); return { ...r, coupon: c }; }
async function createBookingFromHold(userId, holdId, opts) {
    const hold = await models_1.BookingHold.findOne({ _id: holdId, userId, status: 'active' });
    if (!hold)
        throw Object.assign(new Error('Hold not found or expired'), { status: 409, code: 'HOLD_EXPIRED' });
    if (hold.expiresAt < new Date()) {
        hold.status = 'expired';
        await hold.save();
        throw Object.assign(new Error('Hold expired'), { status: 409, code: 'HOLD_EXPIRED' });
    }
    const st = await models_1.GamingStation.findById(hold.stationId);
    const ct = await models_1.ConsoleType.findById(st.consoleTypeId);
    const hours = (hold.endMin - hold.startMin) / 60;
    const priced = (0, pricing_1.priceFor)(hours, ct.pricePerHour, 0);
    let discount = 0, coupon = null;
    if (opts.couponCode) {
        const v = await validateCoupon(opts.couponCode, userId, priced.subtotal);
        if (!v.valid)
            throw Object.assign(new Error(v.reason), { status: 400, code: 'COUPON_INVALID' });
        discount = v.discount || 0;
        coupon = v.coupon;
    }
    const parlor = await models_1.Parlor.findById(hold.parlorId);
    const payAt = !!opts.payAtParlor && parlor.payAtParlor;
    const isUpi = opts.paymentMethod === 'upi';
    const bk = await models_1.Booking.create({ code: (0, tokens_1.bookingCode)(), userId, parlorId: hold.parlorId, stationId: hold.stationId, consoleTypeId: ct._id, date: hold.date, start: fmt(hold.startMin), end: fmt(hold.endMin), startMin: hold.startMin, endMin: hold.endMin, durationHours: hours, gameIds: opts.gameIds || [], source: opts.source || 'app', paymentMethod: opts.paymentMethod || (payAt ? 'counter' : undefined), subtotal: priced.subtotal, tax: 0, discount, total: priced.subtotal - discount, couponCode: coupon?.code, paymentStatus: isUpi ? 'upi_pending' : (payAt ? 'pay_at_parlor' : 'pending'), status: payAt ? 'confirmed' : 'pending', qrToken: (0, tokens_1.qrToken)() });
    hold.status = 'converted';
    await hold.save();
    if (coupon) {
        coupon.usedCount++;
        coupon.usedBy.push(userId);
        await coupon.save();
    }
    return bk;
}
const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
async function cancelBooking(userId, id, reason = '') { const b = await models_1.Booking.findOne({ _id: id, userId }); if (!b)
    throw Object.assign(new Error('Booking not found'), { status: 404 }); if (['cancelled', 'completed'].includes(b.status))
    throw Object.assign(new Error('Cannot cancel this booking'), { status: 400 }); const parlor = await models_1.Parlor.findById(b.parlorId); const start = new Date(`${b.date}T${b.start}:00`); const hrs = (start.getTime() - Date.now()) / 3600000; const fee = hrs >= (parlor?.cancelFreeHours ?? 2) ? 0 : Math.round(b.total * 0.5); const refund = b.paymentStatus === 'paid' ? b.total - fee : 0; b.status = 'cancelled'; b.cancel = { reason, fee, refundAmount: refund, refundStatus: b.paymentStatus === 'paid' ? 'refund_pending' : 'not_eligible', at: new Date() }; await b.save(); return b; }
async function reschedule(userId, id, date, start, stationId) { const b = await models_1.Booking.findOne({ _id: id, userId }); if (!b)
    throw Object.assign(new Error('Booking not found'), { status: 404 }); if (!['confirmed', 'pending'].includes(b.status))
    throw Object.assign(new Error('Reschedule not allowed'), { status: 400 }); const sMin = (0, time_1.toMinutes)(start), eMin = sMin + b.durationHours * 60; const stId = stationId || String(b.stationId); if (!(await (0, availability_service_1.isFree)(stId, date, sMin, eMin, String(b._id))))
    throw Object.assign(new Error('New slot unavailable'), { status: 409, code: 'SLOT_TAKEN' }); b.rescheduleHistory.push({ fromDate: b.date, toDate: date, fromStart: b.start, toStart: start, at: new Date() }); b.date = date; b.start = start; b.end = fmt(eMin); b.startMin = sMin; b.endMin = eMin; b.stationId = stId; await b.save(); return b; }
function verifyRazorpaySignature(orderId, paymentId, signature, secret) { const body = orderId + '|' + paymentId; const exp = crypto_1.default.createHmac('sha256', secret).update(body).digest('hex'); return crypto_1.default.timingSafeEqual(Buffer.from(exp), Buffer.from(signature)); }
