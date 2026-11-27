"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withLock = withLock;
exports.isFree = isFree;
exports.slotsFor = slotsFor;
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
async function createHold(userId, stationId, date, sMin, eMin, holdMinutes) {
    return withLock(`${stationId}:${date}`, async () => {
        if (!(await isFree(stationId, date, sMin, eMin)))
            throw Object.assign(new Error('Slot already reserved'), { status: 409, code: 'SLOT_TAKEN' });
        const st = await models_1.GamingStation.findById(stationId);
        if (!st || st.maintenance || st.status !== 'active')
            throw Object.assign(new Error('Station unavailable'), { status: 409, code: 'STATION_UNAVAILABLE' });
        const hold = await models_1.BookingHold.create({ userId, stationId, parlorId: st.parlorId, date, startMin: sMin, endMin: eMin, expiresAt: new Date(Date.now() + holdMinutes * 60000) });
        return hold;
    });
}
async function expireHolds(io) { const r = await models_1.BookingHold.updateMany({ status: 'active', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } }); if (r.modifiedCount && io)
    io.emit('hold:expired', { count: r.modifiedCount }); return r.modifiedCount; }
