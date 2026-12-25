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
const booking_service_1 = require("../src/services/booking.service");
const admin_booking_service_1 = require("../src/services/admin-booking.service");
const models_1 = require("../src/models");
(0, vitest_1.describe)('flexible engine (pure)', () => {
    const busy = [{ startMin: 16 * 60 + 37, endMin: 17 * 60 + 37 }];
    (0, vitest_1.it)('17:37 allowed, 17:36 conflict, 17:00 conflict', () => {
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(busy, 17 * 60 + 37, 60)).toBe(true);
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(busy, 17 * 60 + 36, 60)).toBe(false);
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(busy, 17 * 60, 60)).toBe(false);
    });
    (0, vitest_1.it)('suggested starts include exact gap boundary 17:37 + 15-min marks', () => {
        const s = (0, flexible_service_1.suggestedStarts)(busy, 60, 16 * 60 + 37);
        (0, vitest_1.expect)(s.suggested.map(x => x.start)).toContain('17:37');
        (0, vitest_1.expect)(s.suggested.map(x => x.start)).toContain('17:45');
        (0, vitest_1.expect)(s.earliestStartMin).toBe(17 * 60 + 37);
    });
    (0, vitest_1.it)('seconds never round down: 16:37:24 end -> next online 17:38', () => {
        const b = [{ startMin: 997.4, endMin: 1057.4 }];
        (0, vitest_1.expect)((0, flexible_service_1.ceilMinute)(1057.4)).toBe(1058);
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(b, 1057, 60)).toBe(false);
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(b, 1058, 60)).toBe(true);
        (0, vitest_1.expect)((0, flexible_service_1.suggestedStarts)(b, 60, 997.4).earliestStartMin).toBe(1058);
    });
    (0, vitest_1.it)('53-min gap cannot fit 1h', () => {
        const b = [{ startMin: 17 * 60 + 30, endMin: 18 * 60 + 30 }];
        (0, vitest_1.expect)((0, flexible_service_1.suggestedStarts)(b, 60, 16 * 60 + 37).suggested.map(x => x.start)).not.toContain('16:37');
        (0, vitest_1.expect)((0, flexible_service_1.fitsAt)(b, 16 * 60 + 37, 60)).toBe(false);
    });
    (0, vitest_1.it)('closing 10 PM: 21:00-22:00 ok, 8 PM 3hr aur 21:15+1h rejected', () => {
        const future = new Date(Date.now() + 86400000);
        const d = future.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateInterval)(d, 21 * 60, 60)).not.toThrow();
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateInterval)(d, 20 * 60, 180)).toThrowError(/band hone/);
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateInterval)(d, 21 * 60 + 15, 60)).toThrowError(/band hone/);
        (0, vitest_1.expect)(() => (0, flexible_service_1.validateInterval)(d, 9 * 60 + 30, 60)).toThrowError(/khulta/);
    });
    (0, vitest_1.it)('IST to UTC conversion', () => {
        (0, vitest_1.expect)((0, flexible_service_1.istToUtc)('2026-12-15', 16 * 60 + 37).toISOString()).toBe('2026-12-15T11:07:00.000Z');
    });
});
(0, vitest_1.describe)('flexible booking E2E (in-memory)', () => {
    let mongod, parlor, station, station2, user, date;
    (0, vitest_1.beforeAll)(async () => {
        mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
        await mongoose_1.default.connect(mongod.getUri());
        parlor = await models_1.Parlor.create({ name: 'NOVYX', address: 'x', lat: 1, lng: 1, openTime: '10:00', closeTime: '22:00' });
        const ct = await models_1.ConsoleType.create({ name: 'PS5', slug: 'ps5', pricePerHour: 120 });
        station = await models_1.GamingStation.create({ parlorId: parlor._id, consoleTypeId: ct._id, name: 'PS5-01', capacity: 4 });
        station2 = await models_1.GamingStation.create({ parlorId: parlor._id, consoleTypeId: ct._id, name: 'PS5-02', capacity: 4 });
        await models_1.GamingExperience.create({ name: 'PS5', slug: 'ps5', pricePerHourPerPersonPaise: 12000, consoleSlug: 'ps5', status: 'active', compatibleStationIds: [station._id, station2._id] });
        user = await models_1.User.create({ name: 'Walk Guest', phone: '9000000001', passwordHash: 'x' });
        date = new Date(Date.now() + 2 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    }, 60000);
    (0, vitest_1.afterAll)(async () => { await mongoose_1.default.disconnect(); await mongod?.stop(); });
    (0, vitest_1.it)('16:37 walk-in 1h -> booked till 17:37, next 17:37 ok, overlap reject, price ₹120', async () => {
        const quote = await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 1 });
        (0, vitest_1.expect)(quote.total).toBe(120);
        const hold = await (0, availability_service_1.createHold)(String(user._id), String(station._id), date, 997, 1057, 10, { experienceSlug: 'ps5', playerCount: 1, quote, startMode: 'START_NOW' });
        const bk = await (0, booking_service_1.createBookingFromHold)(String(user._id), String(hold._id), { adminWalkin: true, payAtParlor: true });
        bk.source = 'walkin';
        bk.status = 'checked_in';
        bk.paymentStatus = 'paid';
        await bk.save();
        (0, vitest_1.expect)(bk.start).toBe('16:37');
        (0, vitest_1.expect)(bk.end).toBe('17:37');
        (0, vitest_1.expect)(bk.total).toBe(120);
        (0, vitest_1.expect)(bk.scheduledStartAt.toISOString()).toBe((0, flexible_service_1.istToUtc)(date, 997).toISOString());
        const flex = await (0, availability_service_1.flexibleAvailability)({ parlorId: String(parlor._id), date, durationMin: 60, players: 1 });
        const row = flex.stations.find((x) => String(x.station._id) === String(station._id));
        (0, vitest_1.expect)(row.busy[0]).toMatchObject({ start: '16:37', end: '17:37' });
        (0, vitest_1.expect)(row.suggestedStarts.map((x) => x.start)).toContain('17:37');
        (0, vitest_1.expect)(await (0, availability_service_1.isFree)(String(station._id), date, 1057, 1117)).toBe(true);
        (0, vitest_1.expect)(await (0, availability_service_1.isFree)(String(station._id), date, 1056, 1116)).toBe(false);
        await (0, vitest_1.expect)((0, availability_service_1.createHold)(String(user._id), String(station._id), date, 1020, 1080, 10, { experienceSlug: 'ps5', playerCount: 1, quote }))
            .rejects.toMatchObject({ code: 'SLOT_TAKEN' });
        // same time different station allowed
        const h2 = await (0, availability_service_1.createHold)(String(user._id), String(station2._id), date, 997, 1057, 10, { experienceSlug: 'ps5', playerCount: 2, quote: await (0, booking_service_1.quoteBooking)(String(user._id), { experienceSlug: 'ps5', durationHours: 1, playerCount: 2 }) });
        (0, vitest_1.expect)(h2).toBeTruthy();
        // extend into nothing ok, then end-early frees
        const ext = await (0, admin_booking_service_1.extendBooking)(String(bk._id), 1);
        (0, vitest_1.expect)(ext.booking.end).toBe('18:37');
        (0, vitest_1.expect)(ext.extraCharge).toBe(120);
        const ended = await (0, admin_booking_service_1.endEarly)(String(bk._id));
        (0, vitest_1.expect)(ended.booking.status).toBe('completed');
        (0, vitest_1.expect)(ended.booking.releasedAt).toBeTruthy();
        const again = await (0, admin_booking_service_1.endEarly)(String(bk._id));
        (0, vitest_1.expect)(again.alreadyCompleted).toBe(true);
    });
});
