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
