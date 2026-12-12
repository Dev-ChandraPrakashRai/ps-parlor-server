"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withLock = withLock;
exports.isFree = isFree;
exports.intervalFree = intervalFree;
exports.busyByStation = busyByStation;
exports.slotsFor = slotsFor;
exports.stationsAvailability = stationsAvailability;
exports.resolveExperience = resolveExperience;
exports.validateExperienceForStation = validateExperienceForStation;
exports.createHold = createHold;
exports.expireHolds = expireHolds;
const models_1 = require("../models");
const time_1 = require("../utils/time");
const experiences_1 = require("../config/experiences");
const experience_service_1 = require("./experience.service");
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
function intervalFree(busy, sMin, eMin) {
    return !busy.some(b => (0, time_1.overlaps)(sMin, eMin, b.startMin, b.endMin));
}
// All busy intervals for many stations on one date in TWO queries total.
// The old path ran 2 sequential queries per slot per station (and the user
// app called it once per start hour), i.e. thousands of Atlas round-trips
// per booking-page load — the ~22s station loading seen live 2026-12-10.
async function busyByStation(stationIds, date) {
    const out = new Map(stationIds.map(id => [String(id), []]));
    if (!stationIds.length)
        return out;
    const [bookings, holds] = await Promise.all([
        models_1.Booking.find({ stationId: { $in: stationIds }, date, status: { $in: ['confirmed', 'checked_in', 'pending'] } }).select('stationId startMin endMin').lean(),
        models_1.BookingHold.find({ stationId: { $in: stationIds }, date, status: 'active', expiresAt: { $gt: new Date() } }).select('stationId startMin endMin').lean(),
    ]);
    for (const b of [...bookings, ...holds])
        out.get(String(b.stationId))?.push({ startMin: b.startMin, endMin: b.endMin });
    return out;
}
async function slotsFor(parlorId, stationId, date) {
    const [parlor, busyMap] = await Promise.all([models_1.Parlor.findById(parlorId), busyByStation([stationId], date)]);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const busy = busyMap.get(String(stationId)) || [];
    return (0, time_1.generateSlots)(parlor.openTime, parlor.closeTime, parlor.slotMinutes)
        .map(s => { const past = (0, time_1.isPastSlot)(date, s.start); return { ...s, available: !past && intervalFree(busy, s.startMin, s.endMin), past }; });
}
// Availability rows for every station across several start times, computed
// from one batched busy-interval fetch. Same row shape and same semantics
// as the old per-range /availability/stations loop: a range is free when
// every generated slot inside it is neither past nor busy.
async function stationsAvailability(opts) {
    const { parlorId, date, ranges, exp } = opts;
    const players = opts.players || 1;
    const wantedGames = opts.wantedGames || [];
    const [parlor, sts] = await Promise.all([
        models_1.Parlor.findById(parlorId),
        models_1.GamingStation.find({ parlorId, status: { $ne: 'hidden' } }).populate('consoleTypeId'),
    ]);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const busyMap = await busyByStation(sts.map((s) => String(s._id)), date);
    const daySlots = (0, time_1.generateSlots)(parlor.openTime, parlor.closeTime, parlor.slotMinutes)
        .map(s => ({ ...s, past: (0, time_1.isPastSlot)(date, s.start) }));
    const byStart = {};
    for (const r of ranges) {
        const inRange = daySlots.filter(x => x.startMin >= r.startMin && x.endMin <= r.endMin);
        byStart[r.start] = sts.map((s) => {
            let compatible = true;
            if (exp) {
                if (!(0, experience_service_1.stationSupportsExperience)(exp.slug, s, exp))
                    compatible = false;
                if (players > Math.min(exp.maxPlayers || 4, s.capacity || 4))
                    compatible = false;
                if (wantedGames.length && (exp.compatibleGameIds || []).length) {
                    const okIds = new Set((exp.compatibleGameIds || []).map(String));
                    if (wantedGames.some(id => !okIds.has(id)))
                        compatible = false;
                }
            }
            const busy = busyMap.get(String(s._id)) || [];
            const free = inRange.every(x => !x.past && intervalFree(busy, x.startMin, x.endMin));
            const stStatus = s.maintenance || s.status === 'maintenance' ? 'maintenance' : s.status;
            return { station: s, stationStatus: stStatus, available: compatible && free && stStatus === 'active', compatible };
        });
    }
    return byStart;
}
async function resolveExperience(ref) {
    if (!ref)
        return null;
    const exp = await models_1.GamingExperience.findOne(/^[0-9a-fA-F]{24}$/.test(ref) ? { _id: ref } : { slug: (0, experiences_1.dbSlugFor)(ref) });
    const def = (0, experiences_1.defFor)(ref);
    if (!exp && !def)
        throw Object.assign(new Error('Experience not found'), { status: 404, code: 'EXPERIENCE_NOT_FOUND' });
    // Owner status control: only 'active' is bookable. coming_soon and hidden
    // (incl. legacy inactive/isActive=false) reject hold/quote/booking alike.
    const status = (0, experiences_1.resolveExperienceStatus)(exp, def || { status: 'active' });
    if (status !== 'active')
        throw Object.assign(new Error((exp?.name || def?.name) + ' ' + (status === 'hidden' ? 'abhi available nahi hai' : status === 'maintenance' ? 'maintenance me hai — booking kuch der band hai' : 'is coming soon — booking abhi start nahi hui')), { status: 422, code: 'EXPERIENCE_UNAVAILABLE' });
    if (!exp)
        throw Object.assign(new Error('Experience not found'), { status: 404, code: 'EXPERIENCE_NOT_FOUND' });
    return exp;
}
async function validateExperienceForStation(exp, stationId, playerCount, gameIds = []) {
    const st = await models_1.GamingStation.findById(stationId).populate('consoleTypeId');
    if (!st || st.maintenance || st.status !== 'active')
        throw Object.assign(new Error('Station unavailable'), { status: 409, code: 'STATION_UNAVAILABLE' });
    (0, experiences_1.validatePlayerCount)(playerCount);
    if (exp) {
        // PS5 experience -> PS5 station, PS4 -> PS4 station, Steering Wheel ->
        // PS5 station with the steering-wheel equipment flag (Station 1).
        if (!(0, experience_service_1.stationSupportsExperience)(exp.slug, st, exp))
            throw Object.assign(new Error('Ye station is experience ke liye compatible nahi hai'), { status: 422, code: 'STATION_INCOMPATIBLE' });
        const maxP = Math.min(exp.maxPlayers || 4, st.capacity || 4);
        if (playerCount < (exp.minPlayers || 1) || playerCount > maxP)
            throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${maxP} ke beech hone chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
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
        const playerCount = (0, experiences_1.validatePlayerCount)(opts.playerCount ?? 1);
        const st = await validateExperienceForStation(exp, stationId, playerCount, opts.gameIds || []);
        const q = opts.quote || {};
        const hold = await models_1.BookingHold.create({ userId, stationId, parlorId: st.parlorId, date, startMin: sMin, endMin: eMin, expiresAt: new Date(Date.now() + holdMinutes * 60000),
            experienceId: exp?._id, experienceSlug: exp ? (0, experiences_1.publicSlugFor)(exp.slug) : undefined, experienceName: exp?.name, experienceNameSnapshot: exp?.name, playerCount, gameIds: opts.gameIds || [],
            pricePerHourPerPersonPaise: exp?.pricePerHourPerPersonPaise, durationHours: (eMin - sMin) / 60,
            subtotalPaise: q.subtotalPaise, discountPaise: q.discountPaise || 0, totalPaise: q.totalPaise, couponCode: opts.couponCode });
        return hold;
    });
}
async function expireHolds(io) { const r = await models_1.BookingHold.updateMany({ status: 'active', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } }); if (r.modifiedCount && io)
    io.emit('hold:expired', { count: r.modifiedCount }); return r.modifiedCount; }
