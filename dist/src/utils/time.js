"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.overlaps = void 0;
exports.toMinutes = toMinutes;
exports.toHHMM = toHHMM;
exports.generateSlots = generateSlots;
exports.isPastSlot = isPastSlot;
exports.holdExpired = holdExpired;
const overlaps = (aS, aE, bS, bE) => aS < bE && bS < aE; // minutes-since-midnight / epoch-minutes both work
exports.overlaps = overlaps;
function toMinutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }
function toHHMM(min) { return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
function generateSlots(open, close, slotMinutes = 60) { const out = []; for (let s = toMinutes(open); s + slotMinutes <= toMinutes(close); s += slotMinutes)
    out.push({ start: toHHMM(s), end: toHHMM(s + slotMinutes), startMin: s, endMin: s + slotMinutes }); return out; }
function isPastSlot(dateISO, start, now = new Date()) { const d = new Date(`${dateISO}T${start}:00`); return d.getTime() <= now.getTime(); }
function holdExpired(expiresAt, now = new Date()) { return expiresAt.getTime() <= now.getTime(); }
