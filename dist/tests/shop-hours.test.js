"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const mongoose_1 = __importDefault(require("mongoose"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const flexible_service_1 = require("../src/services/flexible.service");
const availability_service_1 = require("../src/services/availability.service");
const admin_booking_service_1 = require("../src/services/admin-booking.service");
const models_1 = require("../src/models");
const d = '2099-01-10';
(0, vitest_1.describe)('shop hours pure', () => {
    (0, vitest_1.it)('default 10 AM-10 PM', () => { (0, vitest_1.expect)(flexible_service_1.OPEN_MIN).toBe(600); (0, vitest_1.expect)(flexible_service_1.CLOSE_MIN).toBe(1320); });
    (0, vitest_1.it)('full-day closure blocks any interval, dusri date free', () => {
        const cs = [{ date: d, startMin: 600, endMin: 1320, fullDay: true }];
        (0, vitest_1.expect)(() => (0, flexible_service_1.assertShopOpen)(cs, d, 600, 660)).toThrowError(/band hai/);
        (0, vitest_1.expect)(() => (0, flexible_service_1.assertShopOpen)(cs, '2099-01-11', 600, 660)).not.toThrow();
    });
    (0, vitest_1.it)('temporary closure: overlap block, touching allowed', () => {
        const cs = [{ date: d, startMin: 780, endMin: 840 }]; // 1-2 PM band
        (0, vitest_1.expect)(() => (0, flexible_service_1.assertShopOpen)(cs, d, 750, 810)).toThrowError(/band hai/);
        (0, vitest_1.expect)(() => (0, flexible_service_1.assertShopOpen)(cs, d, 720, 780)).not.toThrow();
        (0, vitest_1.expect)(() => (0, flexible_service_1.assertShopOpen)(cs, d, 840, 900)).not.toThrow();
    });
    (0, vitest_1.it)('suggested starts closure skip karte hain aur 10 PM se pehle khatam', () => {
        const closed = (0, flexible_service_1.closuresForDate)([{ date: d, startMin: 780, endMin: 840 }], d);
        const s = (0, flexible_service_1.suggestedStarts)(closed, 60, 600);
        (0, vitest_1.expect)(s.suggested.some(x => x.startMin < 840 && x.endMin > 780)).toBe(false);
        (0, vitest_1.expect)(s.suggested.every(x => x.endMin <= 1320)).toBe(true);
        (0, vitest_1.expect)(s.suggested.map(x => x.start)).toContain('14:00');
    });
    (0, vitest_1.it)('closure input validation', () => {
        (0, vitest_1.expect)((0, flexible_service_1.validateClosureInput)({ date: d, fullDay: true })).toMatchObject({ startMin: 600, endMin: 1320, fullDay: true });
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateClosureInput)({ date: d, startMin: 900, endMin: 840 })).toThrowError(/andar/);
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateClosureInput)({ date: '2020-01-01', fullDay: true })).toThrowError(/Purani/);
    });
});
(0, vitest_1.describe)('shop hours E2E (in-memory)', () => {
    let mongod, parlor, station, user, date;
    (0, vitest_1.beforeAll)(async () => {
        mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        date = new Date(Date.now() + 2 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        parlor = await models_1.Parlor.create({ name: 'NOVYX', address: 'x', lat: 1, lng: 1, openTime: '10:00', closeTime: '22:00',
            closures: [{ date, startMin: 780, endMin: 840, fullDay: false }] });
        const ct = await models_1.ConsoleType.create({ name: 'PS5', slug: 'ps5', pricePerHour: 120 });
        station = await models_1.GamingStation.create({ parlorId: parlor._id, consoleTypeId: ct._id, name: 'PS5-01', capacity: 4 });
        await models_1.GamingExperience.create({ name: 'PS5', slug: 'ps5', pricePerHourPerPersonPaise: 12000, consoleSlug: 'ps5', status: 'active', compatibleStationIds: [station._id] });
        user = await models_1.User.create({ name: 'Guest', phone: '9000000002', passwordHash: 'x' });
    }, 60000);
    (0, vitest_1.afterAll)(async () => { await mongoose_1.default.disconnect(); await mongod?.stop(); });
    (0, vitest_1.it)('hold closure overlap par SHOP_CLOSED, 8 PM 3hr closing cross block', async () => {
        await (0, vitest_1.expect)((0, availability_service_1.createHold)(String(user._id), String(station._id), date, 750, 810, 10, { experienceSlug: 'ps5', playerCount: 1 }))
            .rejects.toMatchObject({ code: 'SHOP_CLOSED' });
        await (0, vitest_1.expect)((0, availability_service_1.createHold)(String(user._id), String(station._id), date, 1200, 1380, 10, { experienceSlug: 'ps5', playerCount: 1 }))
            .rejects.toMatchObject({ code: 'ENDS_AFTER_CLOSING' });
        const hold = await (0, availability_service_1.createHold)(String(user._id), String(station._id), date, 840, 900, 10, { experienceSlug: 'ps5', playerCount: 1 });
        (0, vitest_1.expect)(hold.startMin).toBe(840);
    });
    (0, vitest_1.it)('flexible availability closures + closeTime 22:00 deta hai', async () => {
        const flex = await (0, availability_service_1.flexibleAvailability)({ parlorId: String(parlor._id), date, durationMin: 60 });
        (0, vitest_1.expect)(flex.closeTime).toBe('22:00');
        (0, vitest_1.expect)(flex.closures).toHaveLength(1);
        (0, vitest_1.expect)(flex.stations[0].busy.some((b) => b.kind === 'closed')).toBe(true);
        (0, vitest_1.expect)(flex.stations[0].suggestedStarts.every((x) => x.endMin <= 1320)).toBe(true);
    });
    (0, vitest_1.it)('extend closure/closing cross block', async () => {
        const b = await models_1.Booking.create({ code: 'PSBTEST1', qrToken: 't1', userId: user._id, parlorId: parlor._id, stationId: station._id,
            date, start: '12:00', end: '13:00', startMin: 720, endMin: 780, durationHours: 1, total: 120,
            status: 'checked_in', paymentStatus: 'paid', playerCount: 1, pricePerHourPerPersonPaise: 12000 });
        await (0, vitest_1.expect)((0, admin_booking_service_1.extendBooking)(String(b._id), { extraMinutes: 60 })).rejects.toMatchObject({ code: 'SHOP_CLOSED' });
        const b2 = await models_1.Booking.create({ code: 'PSBTEST2', qrToken: 't2', userId: user._id, parlorId: parlor._id, stationId: station._id,
            date, start: '20:00', end: '21:30', startMin: 1200, endMin: 1290, durationHours: 1.5, total: 180,
            status: 'checked_in', paymentStatus: 'paid', playerCount: 1, pricePerHourPerPersonPaise: 12000 });
        await (0, vitest_1.expect)((0, admin_booking_service_1.extendBooking)(String(b2._id), { extraMinutes: 60 })).rejects.toMatchObject({ code: 'ENDS_AFTER_CLOSING' });
    });
});
