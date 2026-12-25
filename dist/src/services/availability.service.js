"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withLock = withLock;
exports.bufferMinutes = bufferMinutes;
exports.isFree = isFree;
exports.intervalFree = intervalFree;
exports.busyByStation = busyByStation;
exports.slotsFor = slotsFor;
exports.stationsAvailability = stationsAvailability;
exports.resolveExperience = resolveExperience;
exports.validateExperienceForStation = validateExperienceForStation;
exports.createHold = createHold;
exports.expireHolds = expireHolds;
exports.flexibleAvailability = flexibleAvailability;
const models_1 = require("../models");
const time_1 = require("../utils/time");
const experiences_1 = require("../config/experiences");
const experience_service_1 = require("./experience.service");
const flexible_service_1 = require("./flexible.service");
const pricing_1 = require("../utils/pricing");
const time_2 = require("../utils/time");
// In-memory lock serialises hold creation per station+date in a single process; with Mongo replica-set the same check runs inside a transaction (see createHold). Both together prevent double-booking.
const locks = new Map();
function withLock(key, fn) { const prev = locks.get(key) || Promise.resolve(); const run = prev.then(fn, fn); locks.set(key, run.catch(() => { })); return run; }
async function bufferMinutes() {
    const p = await models_1.Parlor.findOne().select('turnaroundBufferMinutes').lean();
    return Math.max(0, p?.turnaroundBufferMinutes || 0);
}
async function isFree(stationId, date, sMin, eMin, ignoreBookingId) {
    const buf = await bufferMinutes();
    const bookings = await models_1.Booking.find({ stationId, date, status: { $in: ['confirmed', 'checked_in', 'pending'] }, ...(ignoreBookingId ? { _id: { $ne: ignoreBookingId } } : {}) });
    if (bookings.some((b) => (0, time_1.overlaps)(sMin - buf, eMin + buf, b.startMin, b.endMin)))
        return false;
    const holds = await models_1.BookingHold.find({ stationId, date, status: 'active' });
    return !holds.some((h) => !(0, time_1.holdExpired)(h.expiresAt) && (0, time_1.overlaps)(sMin - buf, eMin + buf, h.startMin, h.endMin));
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
        models_1.Booking.find({ stationId: { $in: stationIds }, date, status: { $in: ['confirmed', 'checked_in', 'pending'] } }).select('stationId startMin endMin status').lean(),
        models_1.BookingHold.find({ stationId: { $in: stationIds }, date, status: 'active', expiresAt: { $gt: new Date() } }).select('stationId startMin endMin').lean(),
    ]);
    for (const b of bookings)
        out.get(String(b.stationId))?.push({ startMin: b.startMin, endMin: b.endMin, kind: b.status === 'checked_in' ? 'active' : 'reserved', status: b.status });
    for (const h of holds)
        out.get(String(h.stationId))?.push({ startMin: h.startMin, endMin: h.endMin, kind: 'hold', status: 'hold' });
    return out;
}
async function slotsFor(parlorId, stationId, date) {
    const [parlor, busyMap] = await Promise.all([models_1.Parlor.findById(parlorId).select('openTime closeTime slotMinutes closures').lean(), busyByStation([stationId], date)]);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const busy = busyMap.get(String(stationId)) || [];
    const closed = (0, flexible_service_1.closuresForDate)(parlor.closures, date, (0, time_2.toMinutes)(parlor.openTime || '10:00'), (0, time_2.toMinutes)(parlor.closeTime || '22:00'));
    return (0, time_1.generateSlots)(parlor.openTime, parlor.closeTime, parlor.slotMinutes)
        .map(s => {
        const past = (0, time_1.isPastSlot)(date, s.start);
        const isClosed = !intervalFree(closed, s.startMin, s.endMin);
        return { ...s, available: !past && !isClosed && intervalFree(busy, s.startMin, s.endMin), past, closed: isClosed };
    });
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
        models_1.Parlor.findById(parlorId).select('openTime closeTime slotMinutes closures').lean(),
        models_1.GamingStation.find({ parlorId, status: { $ne: 'hidden' } }).populate('consoleTypeId').lean(),
    ]);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const busyMap = await busyByStation(sts.map((s) => String(s._id)), date);
    const nowIst = (0, flexible_service_1.istParts)();
    const isToday = date === nowIst.date;
    const byStart = {};
    for (const r of ranges) {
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
            const closed = (0, flexible_service_1.closuresForDate)(parlor.closures, date, (0, time_2.toMinutes)(parlor.openTime || '10:00'), (0, time_2.toMinutes)(parlor.closeTime || '22:00'));
            const free = (!isToday || r.startMin > nowIst.minutes) && intervalFree(busy, r.startMin, r.endMin) && intervalFree(closed, r.startMin, r.endMin)
                && r.startMin >= (0, time_2.toMinutes)(parlor.openTime || '10:00') && r.endMin <= (0, time_2.toMinutes)(parlor.closeTime || '22:00');
            const stStatus = s.maintenance || s.status === 'maintenance' ? 'maintenance' : s.status;
            const sug = (0, flexible_service_1.suggestedStarts)([...busy, ...closed], r.endMin - r.startMin, isToday ? nowIst.minutes : flexible_service_1.OPEN_MIN, (0, time_2.toMinutes)(parlor.openTime || '10:00'), (0, time_2.toMinutes)(parlor.closeTime || '22:00'));
            return { station: s, stationStatus: stStatus, available: compatible && free && stStatus === 'active', compatible,
                busy: busy.map(b => ({ ...b, start: (0, flexible_service_1.fmtMin)(b.startMin), end: (0, flexible_service_1.fmtMin)(b.endMin) })),
                nextFreeAt: sug.earliestStartMin != null ? (0, flexible_service_1.fmtMin)(sug.earliestStartMin) : null, earliestStartMin: sug.earliestStartMin };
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
    // GTA6 ab console nahi hai — PS5 select karke GTA VI game choose hota hai.
    if (def?.slug === 'gta6' || exp?.slug === 'gta6')
        throw Object.assign(new Error('GTA 6 PS5 ka game hai — pehle PS5 select karo, phir games me GTA VI choose karo'), { status: 422, code: 'EXPERIENCE_UNAVAILABLE' });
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
        if (gameIds.length) {
            // Game ka console assignment (consoleSlugs) authoritative hai —
            // admin Games page se badalta hai, compatibleGameIds purana snapshot hai.
            const gs = await models_1.Game.find({ _id: { $in: gameIds } });
            if (gs.length !== new Set(gameIds.map(String)).size)
                throw Object.assign(new Error('Selected game nahi mila'), { status: 400, code: 'GAME_NOT_FOUND' });
            const key = (0, experiences_1.gameConsoleKey)(exp.slug);
            const wrong = gs.find(g => !(g.consoleSlugs || []).includes(key));
            if (wrong)
                throw Object.assign(new Error(wrong.title + ' is console par available nahi hai'), { status: 400, code: 'GAME_INCOMPATIBLE' });
            const notActive = gs.find(g => g.status !== 'active');
            if (notActive)
                throw Object.assign(new Error(notActive.title + (notActive.status === 'coming_soon' ? ' abhi coming soon hai — booking jald start hogi' : ' abhi available nahi hai')), { status: 422, code: 'GAME_UNAVAILABLE' });
            // Players: game ke set players MAX; user ka count 1..max aur
            // station capacity / experience range ke andar hona chahiye.
            const gameMax = (0, pricing_1.lockedPlayerCount)(gs);
            if (playerCount < 1 || (gameMax != null && playerCount > gameMax))
                throw Object.assign(new Error(`Is game me 1-${gameMax} players ho sakte hain`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
            if (playerCount < (exp.minPlayers || 1) || playerCount > maxP)
                throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${maxP} ke beech hone chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
        }
        else if (playerCount < (exp.minPlayers || 1) || playerCount > maxP)
            throw Object.assign(new Error(`Players ${exp.minPlayers || 1}-${maxP} ke beech hone chahiye`), { status: 422, code: 'PLAYER_COUNT_INVALID' });
    }
    return st;
}
async function createHold(userId, stationId, date, sMin, eMin, holdMinutes, opts = {}) {
    // Physical station slot is the lock unit (never the experience), so two
    // experiences can never double-book the same station at the same time.
    return withLock(`${stationId}:${date}`, async () => {
        const parlor = await models_1.Parlor.findOne().select('openTime closeTime closures').lean();
        if (!opts.skipPastCheck)
            (0, flexible_service_1.validateInterval)(date, sMin, eMin - sMin, new Date(), (0, time_2.toMinutes)(parlor?.openTime || '10:00'), (0, time_2.toMinutes)(parlor?.closeTime || '22:00'));
        else if (eMin > (0, time_2.toMinutes)(parlor?.closeTime || '22:00'))
            throw Object.assign(new Error('Session band hone ke time se pehle khatam hona chahiye — chhota duration chuno'), { status: 422, code: 'ENDS_AFTER_CLOSING' });
        (0, flexible_service_1.assertShopOpen)(parlor?.closures, date, sMin, eMin, (0, time_2.toMinutes)(parlor?.openTime || '10:00'), (0, time_2.toMinutes)(parlor?.closeTime || '22:00'));
        if (!(await isFree(stationId, date, sMin, eMin)))
            throw Object.assign(new Error('Slot already reserved'), { status: 409, code: 'SLOT_TAKEN' });
        const exp = await resolveExperience(opts.experienceSlug || opts.experienceId);
        const playerCount = (0, experiences_1.validatePlayerCount)(opts.quote?.playerCount ?? opts.playerCount ?? 1);
        const st = await validateExperienceForStation(exp, stationId, playerCount, opts.gameIds || []);
        const q = opts.quote || {};
        const holdExpiry = new Date(Math.min(Date.now() + holdMinutes * 60000, Math.max(Date.now() + 120000, (0, flexible_service_1.istToUtc)(date, sMin).getTime())));
        const hold = await models_1.BookingHold.create({ userId, stationId, parlorId: st.parlorId, date, startMin: sMin, endMin: eMin, expiresAt: holdExpiry,
            scheduledStartAt: (0, flexible_service_1.istToUtc)(date, sMin), scheduledEndAt: (0, flexible_service_1.istToUtc)(date, eMin), durationMinutes: eMin - sMin, startMode: (opts.startMode === 'START_NOW' ? 'START_NOW' : 'SCHEDULED'),
            experienceId: exp?._id, experienceSlug: exp ? (0, experiences_1.publicSlugFor)(exp.slug) : undefined, experienceName: exp?.name, experienceNameSnapshot: exp?.name, playerCount, gameIds: opts.gameIds || [],
            // Rate snapshot quote se: console + game extra mila hua total rate,
            // taaki extend bhi usi rate par proportional charge kare.
            pricePerHourPerPersonPaise: q.pricePerHourPerPersonPaise ?? exp?.pricePerHourPerPersonPaise,
            consoleRatePaise: q.consoleRatePaise, gameRatePaise: q.gameRatePaise, gameNameSnapshot: q.gameName,
            durationHours: (eMin - sMin) / 60,
            subtotalPaise: q.subtotalPaise, discountPaise: q.discountPaise || 0, totalPaise: q.totalPaise, couponCode: opts.couponCode });
        await models_1.GamingStation.updateOne({ _id: stationId }, { $inc: { schedulingVersion: 1 } });
        return hold;
    });
}
async function expireHolds(io) { const r = await models_1.BookingHold.updateMany({ status: 'active', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } }); if (r.modifiedCount && io)
    io.emit('hold:expired', { count: r.modifiedCount }); return r.modifiedCount; }
// Flexible V2: per-station busy intervals, free gaps, suggested whole-minute
// starts (15-min marks + exact gap boundaries like 17:37) for a duration.
async function flexibleAvailability(opts) {
    const { parlorId, date, durationMin, exp } = opts;
    const players = opts.players || 1;
    const wantedGames = opts.wantedGames || [];
    const [parlor, stsAll] = await Promise.all([
        models_1.Parlor.findById(parlorId).select('openTime closeTime slotMinutes closures').lean(),
        models_1.GamingStation.find({ parlorId, status: { $ne: 'hidden' } }).populate('consoleTypeId').lean(),
    ]);
    if (!parlor)
        throw Object.assign(new Error('Parlor not found'), { status: 404 });
    const sts = opts.stationId ? stsAll.filter((s) => String(s._id) === String(opts.stationId)) : stsAll;
    const busyMap = await busyByStation(sts.map((s) => String(s._id)), date);
    const nowIst = (0, flexible_service_1.istParts)();
    const isToday = date === nowIst.date;
    const openMin = (0, time_2.toMinutes)(parlor.openTime || '10:00'), closeMin = (0, time_2.toMinutes)(parlor.closeTime || '22:00');
    const closed = (0, flexible_service_1.closuresForDate)(parlor.closures, date, openMin, closeMin);
    const floor = isToday ? Math.max(openMin, nowIst.minutes) : openMin;
    const stations = sts.map((s) => {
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
        const busy = [...(busyMap.get(String(s._id)) || []), ...closed.map(c => ({ startMin: c.startMin, endMin: c.endMin, kind: 'closed' }))]
            .sort((a, b) => a.startMin - b.startMin);
        const stStatus = s.maintenance || s.status === 'maintenance' ? 'maintenance' : s.status;
        const sug = (0, flexible_service_1.suggestedStarts)(busy, durationMin, floor, openMin, closeMin);
        const activeNow = busy.find(b => isToday && b.startMin <= nowIst.minutes && nowIst.minutes < b.endMin);
        const nextBusy = busy.find(b => b.startMin > (isToday ? nowIst.minutes : openMin));
        const freeForMin = activeNow ? 0 : Math.max(0, Math.floor((nextBusy ? nextBusy.startMin : closeMin) - (isToday ? nowIst.minutes : openMin)));
        return { station: s, stationStatus: stStatus, compatible,
            availableNow: compatible && stStatus === 'active' && !activeNow && freeForMin >= durationMin,
            busy: busy.map(b => ({ ...b, start: (0, flexible_service_1.fmtMin)(b.startMin), end: (0, flexible_service_1.fmtMin)(b.endMin) })),
            gaps: sug.gaps.map(g => ({ ...g, start: (0, flexible_service_1.fmtMin)(g.startMin), end: (0, flexible_service_1.fmtMin)(g.endMin) })),
            earliestStartMin: sug.earliestStartMin, earliestStart: sug.earliestStartMin != null ? (0, flexible_service_1.fmtMin)(sug.earliestStartMin) : null,
            suggestedStarts: sug.suggested, freeForMinutes: freeForMin,
            freeAt: activeNow ? (0, flexible_service_1.fmtMin)(activeNow.endMin) : null,
            nextReservationAt: nextBusy ? (0, flexible_service_1.fmtMin)(nextBusy.startMin) : null };
    });
    const eligible = stations.filter((x) => x.compatible && x.stationStatus === 'active' && x.earliestStartMin != null)
        .sort((a, b) => a.earliestStartMin - b.earliestStartMin);
    return { date, timezone: 'Asia/Kolkata', serverNow: new Date().toISOString(), durationMinutes: durationMin,
        openTime: parlor.openTime || '10:00', closeTime: parlor.closeTime || '22:00',
        closures: closed.map(c => ({ ...c, start: (0, flexible_service_1.fmtMin)(c.startMin), end: (0, flexible_service_1.fmtMin)(c.endMin) })), stations,
        earliest: eligible.length ? { stationId: String(eligible[0].station._id), startMin: eligible[0].earliestStartMin, start: eligible[0].earliestStart } : null };
}
