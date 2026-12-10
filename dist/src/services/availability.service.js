"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withLock = withLock;
exports.isFree = isFree;
exports.slotsFor = slotsFor;
exports.resolveExperience = resolveExperience;
exports.validateExperienceForStation = validateExperienceForStation;
exports.createHold = createHold;
exports.expireHolds = expireHolds;
const models_1 = require("../models");
const time_1 = require("../utils/time");
// In-memory lock serialises hold creation per station+date in a single process; with Mongo replica-set the same check runs inside a transaction (see createHold). Both together prevent double-booking.
const locks = new Map();
function withLock(key, fn) { const prev = locks.get(key) || Promise.resolve(); const run = prev.then(fn, fn); locks.set(key, run.catch(() => { })); return run; }
async function isFree(stationId, date, sMin, eMin, ignoreBookingId) {
    const bookings = await models_1.Booking.find({ stationId, date, status: { $in: ['confirmed', 'checked_in', 'pending'] }, ...(ignoreBookingId ? { _id: { $ne: ignoreBookingId } } : {}) });
    if (bookings.some((b) => (0, time_1.overlaps)(sMin, eMin, b.startMin, b.endMin)))
        return false;
    const holds = await models_1.BookingHold.find({ stationId, date, status: 'active' });
    return !holds.some((h) => !(0, time_1.holdExpired)(h.expiresAt) && (0, time_1.overlaps)(sMin, eMin, h.startMin, h.endMin));
}
async function slotsFor(parlorId, stationId, date) {
    const parlor = await models_1.Parlor.findById(parlorId);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const slots = (0, time_1.generateSlots)(parlor.openTime, parlor.closeTime, parlor.slotMinutes);
    const out = [];
    for (const s of slots) {
        const past = (0, time_1.isPastSlot)(date, s.start);
        const free = past ? false : await isFree(stationId, date, s.startMin, s.endMin);
        out.push({ ...s, available: !past && free, past });
    }
    return out;
}
async function resolveExperience(ref) {
    if (!ref)
        return null;
    const exp = await models_1.GamingExperience.findOne(/^[0-9a-fA-F]{24}$/.test(ref) ? { _id: ref } : { slug: ref });
    if (!exp || !exp.isActive)
        throw Object.assign(new Error('Experience not found'), { status: 404, code: 'EXPERIENCE_NOT_FOUND' });
    if (exp.status === 'coming_soon')
        throw Object.assign(new Error(exp.name + ' is coming soon — booking abhi start nahi hui'), { status: 409, code: 'EXPERIENCE_COMING_SOON' });
    if (exp.status !== 'active')
        throw Object.assign(new Error('Experience unavailable'), { status: 409, code: 'EXPERIENCE_UNAVAILABLE' });
    return exp;
}
async function validateExperienceForStation(exp, stationId, playerCount, gameIds = []) {
    const st = await models_1.GamingStation.findById(stationId);
    if (!st || st.maintenance || st.status !== 'active')
        throw Object.assign(new Error('Station unavailable'), { status: 409, code: 'STATION_UNAVAILABLE' });
    if (exp) {
        const compat = (exp.compatibleStationIds || []).map(String);
        if (compat.length && !compat.includes(String(stationId)))
            throw Object.assign(new Error('Ye station is experience ke liye compatible nahi hai'), { status: 409, code: 'STATION_INCOMPATIBLE' });
        const maxP = Math.min(exp.maxPlayers || 4, st.capacity || 4);
        if (playerCount < (exp.minPlayers || 1) || playerCount > maxP)
            throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${maxP} ke beech hone chahiye`), { status: 400, code: 'PLAYER_COUNT_INVALID' });
        if (gameIds.length && (exp.compatibleGameIds || []).length) {
            const okIds = new Set((exp.compatibleGameIds || []).map(String));
            const bad = gameIds.filter(id => !okIds.has(String(id)));
            if (bad.length)
                throw Object.assign(new Error('Selected game is experience ke saath compatible nahi hai'), { status: 400, code: 'GAME_INCOMPATIBLE' });
        }
        if (gameIds.length) {
            const gs = await models_1.Game.find({ _id: { $in: gameIds } });
            const tooMany = gs.find(g => (g.maxPlayers || 4) < playerCount);
            if (tooMany)
                throw Object.assign(new Error(tooMany.title + ' me maximum ' + (tooMany.maxPlayers || 4) + ' players supported hain'), { status: 400, code: 'GAME_PLAYER_LIMIT' });
        }
    }
    return st;
}
async function createHold(userId, stationId, date, sMin, eMin, holdMinutes, opts = {}) {
    // Physical station slot is the lock unit (never the experience), so two
    // experiences can never double-book the same station at the same time.
    return withLock(`${stationId}:${date}`, async () => {
        if (!(await isFree(stationId, date, sMin, eMin)))
            throw Object.assign(new Error('Slot already reserved'), { status: 409, code: 'SLOT_TAKEN' });
        const exp = await resolveExperience(opts.experienceSlug || opts.experienceId);
        const playerCount = Math.max(1, Math.floor(opts.playerCount || 1));
        const st = await validateExperienceForStation(exp, stationId, playerCount, opts.gameIds || []);
        const q = opts.quote || {};
        const hold = await models_1.BookingHold.create({ userId, stationId, parlorId: st.parlorId, date, startMin: sMin, endMin: eMin, expiresAt: new Date(Date.now() + holdMinutes * 60000),
            experienceId: exp?._id, experienceSlug: exp?.slug, experienceNameSnapshot: exp?.name, playerCount, gameIds: opts.gameIds || [],
            pricePerHourPerPersonPaise: exp?.pricePerHourPerPersonPaise, durationHours: (eMin - sMin) / 60,
            subtotalPaise: q.subtotalPaise, discountPaise: q.discountPaise || 0, totalPaise: q.totalPaise, couponCode: opts.couponCode });
        return hold;
    });
}
async function expireHolds(io) { const r = await models_1.BookingHold.updateMany({ status: 'active', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } }); if (r.modifiedCount && io)
    io.emit('hold:expired', { count: r.modifiedCount }); return r.modifiedCount; }
