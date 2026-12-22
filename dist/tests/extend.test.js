"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const admin_booking_service_1 = require("../src/services/admin-booking.service");
const payment_service_1 = require("../src/services/payment.service");
(0, vitest_1.describe)('extend calculation ₹11 + 2hr', () => {
    const b = { total: 33, extraDue: 22, paymentStatus: 'pay_at_parlor', pricePerHourPerPersonPaise: 1100, playerCount: 1, durationHours: 3 };
    (0, vitest_1.it)('paid 11 unpaid 22 total 33', () => {
        (0, vitest_1.expect)((0, admin_booking_service_1.paymentDueOf)(b)).toBe(22);
        (0, vitest_1.expect)(b.total - (0, admin_booking_service_1.paymentDueOf)(b)).toBe(11);
        (0, vitest_1.expect)((0, payment_service_1.amountPaiseOf)(b)).toBe(2200);
    });
    (0, vitest_1.it)('extra charge 2hr = 22', () => (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)({ ...b, total: 11, durationHours: 1 }, 2)).toBe(22));
    (0, vitest_1.it)('conflict next slot, touching allowed', () => {
        const others = [{ _id: 'x', startMin: 720, endMin: 780, start: '12:00', code: 'PSB2' }];
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'me', 660, 780)?.code).toBe('PSB2');
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'me', 660, 720)).toBeNull();
    });
});
