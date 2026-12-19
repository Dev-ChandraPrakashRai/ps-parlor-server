"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const mongoose_1 = __importDefault(require("mongoose"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const models_1 = require("../src/models");
const payment_service_1 = require("../src/services/payment.service");
const connect_service_1 = require("../src/services/connect.service");
let mongod, parlor, user, station;
let seq = 0;
async function mkBooking(total = 120) {
    seq++;
    return models_1.Booking.create({ code: 'PSBTS' + seq, userId: user._id, parlorId: parlor._id, stationId: station._id,
        date: '2026-12-20', start: '10:00', end: '11:00', startMin: 600, endMin: 660, total, totalPaise: total * 100,
        paymentStatus: 'upi_pending', status: 'pending', qrToken: 'tok-ts-' + seq });
}
(0, vitest_1.beforeAll)(async () => {
    mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
    await mongoose_1.default.connect(mongod.getUri());
    parlor = await models_1.Parlor.create({ name: 'NOVYX', address: 'Varanasi', lat: 25, lng: 82, upiId: 'paytm.s4fqh7j@pty',
        paymentConfig: { paymentMode: 'merchant_intent', recipientVpa: 'paytm.s4fqh7j@pty', registeredName: 'Chandra Prakash Rai',
            providerName: 'Paytm', merchantIntentEnabled: true, verifiedMerchantConfiguration: true, autoConfirmMode: 'BOTH_SIDES' } });
    user = await models_1.User.create({ name: 'Test', phone: '9999999999', passwordHash: 'x' });
    const ct = await models_1.ConsoleType.create({ name: 'PS5', slug: 'ps5ts', pricePerHour: 120 });
    station = await models_1.GamingStation.create({ parlorId: parlor._id, name: 'S1', consoleTypeId: ct._id });
});
(0, vitest_1.afterAll)(async () => { await mongoose_1.default.disconnect(); await mongod.stop(); });
(0, vitest_1.describe)('unique paise + two-sided auto-confirm', () => {
    (0, vitest_1.it)('allocator: same base gets different offsets, no collision', async () => {
        const b1 = await mkBooking(), b2 = await mkBooking();
        const a1 = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b1, parlor)).attempt;
        const a2 = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b2, parlor)).attempt;
        (0, vitest_1.expect)(a1.baseAmountPaise).toBe(12000);
        (0, vitest_1.expect)(a1.uniqueOffsetPaise).toBeGreaterThanOrEqual(1);
        (0, vitest_1.expect)(a2.uniqueOffsetPaise).not.toBe(a1.uniqueOffsetPaise);
        (0, vitest_1.expect)(a1.amountPaise).toBe(12000 + a1.uniqueOffsetPaise);
        (0, vitest_1.expect)(await (0, payment_service_1.allocateUniquePaise)(12000)).not.toBe(a1.uniqueOffsetPaise);
    });
    (0, vitest_1.it)('both sides: claim + exact credit auto-confirms; duplicate event no double', async () => {
        const b = await mkBooking(70);
        const a = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor)).attempt;
        // credit pehle, claim baad me (BOTH_SIDES: credit alone confirm nahi)
        const ev = { eventId: 'ev-ts-1', amountPaise: a.amountPaise, receivingAccountId: 'paytm.s4fqh7j@pty',
            receivingAccount: 'paytm.s4fqh7j@pty', reference: '123456789012', observedAt: new Date().toISOString(), sourceApp: 'paytm' };
        await (0, connect_service_1.ingestEvidence)(ev, null);
        (0, vitest_1.expect)((await models_1.Booking.findById(b._id)).paymentStatus).not.toBe('paid');
        await (0, payment_service_1.claimUpiPayment)(b, parlor, undefined, new Date(), '9012');
        const r = await (0, connect_service_1.tryTwoSidedAutoConfirm)({ bookingId: b._id });
        (0, vitest_1.expect)(r.confirmed).toBe(true);
        const fresh = await models_1.Booking.findById(b._id);
        (0, vitest_1.expect)(fresh.paymentStatus).toBe('paid');
        (0, vitest_1.expect)(fresh.status).toBe('confirmed');
        (0, vitest_1.expect)(fresh.autoConfirmedBy).toBe('AUTO_BOTH_SIDES');
        const dup = await (0, connect_service_1.ingestEvidence)(ev, null);
        (0, vitest_1.expect)(dup.duplicate).toBe(true);
        (0, vitest_1.expect)(await models_1.PaymentObservation.countDocuments({ eventId: 'ev-ts-1' })).toBe(1);
    });
    (0, vitest_1.it)('wrong paise (base amount) does not auto-confirm', async () => {
        const b = await mkBooking(70);
        const a = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor)).attempt;
        await (0, payment_service_1.claimUpiPayment)(b, parlor, undefined, new Date());
        await (0, connect_service_1.ingestEvidence)({ eventId: 'ev-ts-2', amountPaise: 7000, receivingAccountId: 'paytm.s4fqh7j@pty',
            receivingAccount: 'paytm.s4fqh7j@pty', observedAt: new Date().toISOString(), sourceApp: 'paytm' }, null);
        const r = await (0, connect_service_1.tryTwoSidedAutoConfirm)({ bookingId: b._id });
        (0, vitest_1.expect)(r.confirmed).toBe(false);
        (0, vitest_1.expect)((await models_1.Booking.findById(b._id)).paymentStatus).not.toBe('paid');
        (0, vitest_1.expect)(a.amountPaise).not.toBe(7000);
    });
    (0, vitest_1.it)('UTR last4 mismatch -> NEEDS_REVIEW, not paid', async () => {
        const b = await mkBooking(70);
        const a = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor)).attempt;
        await (0, payment_service_1.claimUpiPayment)(b, parlor, undefined, new Date(), '1111');
        await (0, connect_service_1.ingestEvidence)({ eventId: 'ev-ts-3', amountPaise: a.amountPaise, receivingAccountId: 'paytm.s4fqh7j@pty',
            receivingAccount: 'paytm.s4fqh7j@pty', reference: '999999999999', observedAt: new Date().toISOString(), sourceApp: 'paytm' }, null);
        const fresh = await models_1.Booking.findById(b._id);
        (0, vitest_1.expect)(fresh.paymentStatus).not.toBe('paid');
        const obs = await models_1.PaymentObservation.findOne({ eventId: 'ev-ts-3' });
        (0, vitest_1.expect)(obs.matchStatus).toBe('REVIEW_REQUIRED');
    });
    (0, vitest_1.it)('MANUAL_ONLY never auto-confirms', async () => {
        parlor.paymentConfig.autoConfirmMode = 'MANUAL_ONLY';
        await parlor.save();
        const b = await mkBooking(70);
        const a = (await (0, payment_service_1.getOrCreatePaymentAttempt)(b, parlor)).attempt;
        await (0, payment_service_1.claimUpiPayment)(b, parlor, undefined, new Date());
        await (0, connect_service_1.ingestEvidence)({ eventId: 'ev-ts-4', amountPaise: a.amountPaise, receivingAccountId: 'paytm.s4fqh7j@pty',
            receivingAccount: 'paytm.s4fqh7j@pty', observedAt: new Date().toISOString(), sourceApp: 'paytm' }, null);
        (0, vitest_1.expect)((await models_1.Booking.findById(b._id)).paymentStatus).not.toBe('paid');
        parlor.paymentConfig.autoConfirmMode = 'BOTH_SIDES';
        await parlor.save();
    });
});
