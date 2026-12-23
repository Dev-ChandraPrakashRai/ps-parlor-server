"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const pricing_1 = require("../src/utils/pricing");
const admin_booking_service_1 = require("../src/services/admin-booking.service");
const flexible_service_1 = require("../src/services/flexible.service");
(0, vitest_1.describe)('console + game price model', () => {
    (0, vitest_1.it)('GTA6: PS5 120 + game extra 30 = 150/hr/person', () => {
        const extra = (0, pricing_1.gameExtraPerHour)([{ title: 'GTA VI', pricePerHour: 30 }]);
        (0, vitest_1.expect)(extra).toBe(30);
        const q = (0, pricing_1.quotePaise)((120 + extra) * 100, 1, 1);
        (0, vitest_1.expect)(q.totalPaise).toBe(15000);
    });
    (0, vitest_1.it)('game price 0/unset = sirf console rate (PS4 70)', () => {
        (0, vitest_1.expect)((0, pricing_1.gameExtraPerHour)([{ title: 'GTA V' }])).toBe(0);
        (0, vitest_1.expect)((0, pricing_1.gameExtraPerHour)([{ title: 'X', pricePerHour: 0 }])).toBe(0);
        (0, vitest_1.expect)((0, pricing_1.quotePaise)(7000, 2, 2).totalPaise).toBe(28000);
    });
    (0, vitest_1.it)('duration 30-min steps: 1.5hr x 150 x 2 players = 450', () => {
        (0, vitest_1.expect)((0, pricing_1.quotePaise)(15000, 1.5, 2).totalPaise).toBe(45000);
        (0, vitest_1.expect)((0, pricing_1.quotePaise)(7000, 0.5, 1).totalPaise).toBe(3500);
    });
    (0, vitest_1.it)('valid durations 0.5..3 step 0.5 only', () => {
        for (const h of [0.5, 1, 1.5, 2, 2.5, 3])
            (0, vitest_1.expect)((0, pricing_1.isValidDurationHours)(h)).toBe(true);
        for (const h of [0, 0.25, 3.5, 4])
            (0, vitest_1.expect)((0, pricing_1.isValidDurationHours)(h)).toBe(false);
        (0, vitest_1.expect)(flexible_service_1.DURATIONS_MIN).toEqual([30, 60, 90, 120, 150, 180]);
    });
});
(0, vitest_1.describe)('extend 30-min increments', () => {
    const gtaBooking = { total: 150, extraDue: 0, paymentStatus: 'paid', pricePerHourPerPersonPaise: 15000, playerCount: 1, durationHours: 1 };
    (0, vitest_1.it)('30min extend = aadha price (150 ka 75)', () => {
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)(gtaBooking, 0.5)).toBe(75);
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)(gtaBooking, 1)).toBe(150);
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)(gtaBooking, 1.5)).toBe(225);
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)(gtaBooking, 2)).toBe(300);
    });
    (0, vitest_1.it)('PS4 70, 2 players, 30min = 70', () => {
        (0, vitest_1.expect)((0, admin_booking_service_1.extraChargeFor)({ pricePerHourPerPersonPaise: 7000, playerCount: 2 }, 0.5)).toBe(70);
    });
    (0, vitest_1.it)('resolveExtendMinutes: minutes + legacy hours, invalid reject', () => {
        (0, vitest_1.expect)((0, pricing_1.resolveExtendMinutes)(30)).toBe(30);
        (0, vitest_1.expect)((0, pricing_1.resolveExtendMinutes)(90)).toBe(90);
        (0, vitest_1.expect)((0, pricing_1.resolveExtendMinutes)(undefined, 0.5)).toBe(30);
        (0, vitest_1.expect)((0, pricing_1.resolveExtendMinutes)(undefined, 2)).toBe(120);
        (0, vitest_1.expect)(() => (0, pricing_1.resolveExtendMinutes)(45)).toThrow();
        (0, vitest_1.expect)(() => (0, pricing_1.resolveExtendMinutes)(undefined, 3)).toThrow();
        (0, vitest_1.expect)(() => (0, pricing_1.resolveExtendMinutes)()).toThrow();
    });
    (0, vitest_1.it)('30min extend conflict: agli booking 30min baad hai to 1hr extend block, 30min ok', () => {
        const others = [{ _id: 'x', startMin: 690, endMin: 750, start: '11:30', code: 'NEXT' }];
        // current end 11:00 (660): +30 -> 690 touching, allowed
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'me', 660, 690)).toBeNull();
        // +60 -> 720 overlaps next booking
        (0, vitest_1.expect)((0, admin_booking_service_1.findExtendConflict)(others, 'me', 660, 720)?.code).toBe('NEXT');
    });
});
const mongoose_1 = __importDefault(require("mongoose"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const vitest_2 = require("vitest");
const models_1 = require("../src/models");
const booking_service_1 = require("../src/services/booking.service");
const availability_service_1 = require("../src/services/availability.service");
const admin_booking_service_2 = require("../src/services/admin-booking.service");
(0, vitest_1.describe)('console+games E2E (in-memory)', () => {
    let mongod, parlor, station, user, gta, fc, date;
    (0, vitest_2.beforeAll)(async () => {
        mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        parlor = await models_1.Parlor.create({ name: 'NOVYX', address: 'x', lat: 1, lng: 1, openTime: '10:00', closeTime: '23:00', gta6Rate: 150 });
        const ct = await models_1.ConsoleType.create({ name: 'PS5', slug: 'ps5', pricePerHour: 120 });
        station = await models_1.GamingStation.create({ parlorId: parlor._id, consoleTypeId: ct._id, name: 'PS5-01', capacity: 4 });
        await models_1.GamingExperience.create({ name: 'PS5', slug: 'ps5', pricePerHourPerPersonPaise: 12000, consoleSlug: 'ps5', status: 'active' });
        await models_1.GamingExperience.create({ name: 'GTA 6 Special', slug: 'gta6', pricePerHourPerPersonPaise: 15000, consoleSlug: 'ps5', status: 'active' });
        gta = await models_1.Game.create({ title: 'GTA VI', slug: 'gta6', consoleSlugs: ['ps5'], pricePerHour: 30, status: 'active', players: 1 });
        fc = await models_1.Game.create({ title: 'FC 26', consoleSlugs: ['ps5'], pricePerHour: 0, status: 'active', players: 2 });
        user = await models_1.User.create({ name: 'Test', phone: '9000000002', passwordHash: 'x' });
        date = new Date(Date.now() + 2 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    }, 60000);
    (0, vitest_2.afterAll)(async () => { await mongoose_1.default.disconnect(); await mongod?.stop(); });
    (0, vitest_1.it)('quote PS5+GTA VI 1.5hr 1 player = 225, breakup 120+30', async () => {
        const q = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1.5, playerCount: 1, gameIds: [String(gta._id)] });
        (0, vitest_1.expect)(q.consoleRatePerHour).toBe(120);
        (0, vitest_1.expect)(q.gameRatePerHour).toBe(30);
        (0, vitest_1.expect)(q.ratePerHour).toBe(150);
        (0, vitest_1.expect)(q.total).toBe(225);
        (0, vitest_1.expect)(q.gameName).toBe('GTA VI');
    });
    (0, vitest_1.it)('players fix nahi, game ke set players MAX: 1..max select, zyada reject', async () => {
        // FC 26 max 2: 1 player select ho sakta hai, total 1 ka
        const q1 = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 1, gameIds: [String(fc._id)] });
        (0, vitest_1.expect)(q1.playerCount).toBe(1);
        (0, vitest_1.expect)(q1.total).toBe(120);
        // 2 players = max, total 2 ka
        const q2 = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 2, gameIds: [String(fc._id)] });
        (0, vitest_1.expect)(q2.playerCount).toBe(2);
        (0, vitest_1.expect)(q2.total).toBe(240);
        // max se zyada reject (FC max 2 par 3, GTA max 1 par 4)
        await (0, vitest_1.expect)((0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 3, gameIds: [String(fc._id)] }))
            .rejects.toMatchObject({ code: 'PLAYER_COUNT_INVALID' });
        await (0, vitest_1.expect)((0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 4, gameIds: [String(gta._id)] }))
            .rejects.toMatchObject({ code: 'PLAYER_COUNT_INVALID' });
    });
    (0, vitest_1.it)('quote included game = sirf console rate; gta6 console select reject', async () => {
        const q = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 2, gameIds: [String(fc._id)] });
        (0, vitest_1.expect)(q.total).toBe(240);
        await (0, vitest_1.expect)((0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'gta6', durationHours: 1, playerCount: 1 }))
            .rejects.toMatchObject({ code: 'EXPERIENCE_UNAVAILABLE' });
    });
    (0, vitest_1.it)('hold->booking snapshot + 30min extend aadha (75), conflict par Slot book hai', async () => {
        const q = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 1, gameIds: [String(gta._id)] });
        const hold = await (0, availability_service_1.createHold)(String(user._id), String(station._id), date, 600, 660, 10, { experienceSlug: 'ps5', playerCount: 1, gameIds: [String(gta._id)], quote: q });
        const bk = await (0, booking_service_1.createBookingFromHold)(String(user._id), String(hold._id), { gameIds: [String(gta._id)], paymentMethod: 'counter', adminWalkin: true });
        (0, vitest_1.expect)(bk.total).toBe(150);
        (0, vitest_1.expect)(bk.consoleRatePaise).toBe(12000);
        (0, vitest_1.expect)(bk.gameRatePaise).toBe(3000);
        (0, vitest_1.expect)(bk.gameNameSnapshot).toBe('GTA VI');
        bk.status = 'checked_in';
        bk.paymentStatus = 'paid';
        await bk.save();
        // agli booking 11:30 par: +30 ok (touching), phir +30 conflict
        await models_1.Booking.create({ code: 'NEXT1', userId: user._id, parlorId: parlor._id, stationId: station._id, date, start: '11:30', end: '12:30', startMin: 690, endMin: 750, durationHours: 1, total: 120, status: 'confirmed', paymentStatus: 'paid', qrToken: 'next-qr-token' });
        const r = await (0, admin_booking_service_2.extendBooking)(String(bk._id), { extraMinutes: 30 }, 'user', 'ext-1');
        (0, vitest_1.expect)(r.extraCharge).toBe(75);
        (0, vitest_1.expect)(r.booking.end).toBe('11:30');
        (0, vitest_1.expect)(r.amountDue).toBe(75);
        await (0, vitest_1.expect)((0, admin_booking_service_2.extendBooking)(String(bk._id), { extraMinutes: 30 }, 'user', 'ext-2'))
            .rejects.toMatchObject({ code: 'EXTEND_CONFLICT' });
        // idempotent dobara wahi key: charge 0, end wahi
        const again = await (0, admin_booking_service_2.extendBooking)(String(bk._id), { extraMinutes: 30 }, 'user', 'ext-1');
        (0, vitest_1.expect)(again.idempotent).toBe(true);
        (0, vitest_1.expect)(again.extraCharge).toBe(0);
    });
});
(0, vitest_1.describe)('game players max helper', () => {
    (0, vitest_1.it)('players field 1-4 clamp, legacy multiplayer parse', () => {
        (0, vitest_1.expect)((0, pricing_1.gamePlayersOf)({ players: 3 })).toBe(3);
        (0, vitest_1.expect)((0, pricing_1.gamePlayersOf)({ players: 9 })).toBe(4);
        (0, vitest_1.expect)((0, pricing_1.gamePlayersOf)({ multiplayer: '1-2 players' })).toBe(2);
        (0, vitest_1.expect)((0, pricing_1.gamePlayersOf)({ multiplayer: '1 players' })).toBe(1);
        (0, vitest_1.expect)((0, pricing_1.gamePlayersOf)({})).toBe(1);
        (0, vitest_1.expect)((0, pricing_1.lockedPlayerCount)([{ players: 2 }])).toBe(2);
        (0, vitest_1.expect)((0, pricing_1.lockedPlayerCount)([])).toBeNull();
    });
});
