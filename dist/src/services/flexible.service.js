"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fmtMin = exports.ceilMinute = exports.istToday = exports.DURATIONS_MIN = exports.CLOSE_MIN = exports.OPEN_MIN = void 0;
exports.istParts = istParts;
exports.istToUtc = istToUtc;
exports.mergeBusy = mergeBusy;
exports.freeGaps = freeGaps;
exports.suggestedStarts = suggestedStarts;
exports.fitsAt = fitsAt;
exports.validateInterval = validateInterval;
exports.closuresForDate = closuresForDate;
exports.closureConflict = closureConflict;
exports.assertShopOpen = assertShopOpen;
exports.validateClosureInput = validateClosureInput;
// Flexible Booking V2 — one interval engine for walk-in Start Now and
// online whole-minute starts. Times inside a business day are minutes
// since midnight IST (float for exact walk-in seconds, e.g. 16:37:24 =
// 997.4); scheduledStartAt/scheduledEndAt store the UTC instants.
// Overlap is half-open [start,end): 16:37-17:37 and 17:37-18:37 coexist,
// 17:36 conflicts. Never round an occupied end down.
const time_1 = require("../utils/time");
exports.OPEN_MIN = 10 * 60, exports.CLOSE_MIN = 22 * 60; // dukaan default 10 AM-10 PM
exports.DURATIONS_MIN = [30, 60, 90, 120, 150, 180]; // 30-min increments
function istParts(now = new Date()) {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(now);
    const g = (t) => +(p.find(x => x.type === t)?.value || 0);
    const date = `${g('year')}-${String(g('month')).padStart(2, '0')}-${String(g('day')).padStart(2, '0')}`;
    const minutes = (g('hour') % 24) * 60 + g('minute') + g('second') / 60;
    return { date, minutes, hour: g('hour') % 24, minute: g('minute'), second: g('second') };
}
const istToday = (now = new Date()) => istParts(now).date;
exports.istToday = istToday;
// IST wall date + minutes -> UTC instant (IST = UTC+5:30, no DST).
function istToUtc(date, minutes) {
    return new Date(new Date(`${date}T00:00:00+05:30`).getTime() + minutes * 60000);
}
const ceilMinute = (m) => Math.ceil(m - 1e-9);
exports.ceilMinute = ceilMinute;
const fmtMin = (m) => (0, time_1.toHHMM)(Math.floor(m));
exports.fmtMin = fmtMin;
function mergeBusy(busy) {
    const sorted = [...busy].filter(b => b.endMin > b.startMin).sort((a, b) => a.startMin - b.startMin);
    const out = [];
    for (const b of sorted) {
        const last = out[out.length - 1];
        if (last && b.startMin <= last.endMin)
            last.endMin = Math.max(last.endMin, b.endMin);
        else
            out.push({ ...b });
    }
    return out;
}
// Free gaps inside business hours, not before `floorMin` (now for today).
function freeGaps(busy, floorMin = exports.OPEN_MIN, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    const gaps = [];
    let cur = Math.max(openMin, floorMin);
    for (const b of mergeBusy(busy)) {
        if (b.startMin > cur)
            gaps.push({ startMin: cur, endMin: Math.min(b.startMin, closeMin) });
        cur = Math.max(cur, b.endMin);
        if (cur >= closeMin)
            break;
    }
    if (cur < closeMin)
        gaps.push({ startMin: cur, endMin: closeMin });
    return gaps.filter(g => g.endMin > g.startMin);
}
// Duration-aware: earliest whole-minute start + suggested starts
// (15-min marks + each gap's exact boundary, e.g. 17:37 after a walk-in).
function suggestedStarts(busy, durationMin, floorMin = exports.OPEN_MIN, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    const gaps = freeGaps(busy, floorMin, openMin, closeMin);
    const starts = new Set();
    for (const g of gaps) {
        const first = (0, exports.ceilMinute)(g.startMin);
        if (first + durationMin <= g.endMin)
            starts.add(first);
        for (let m = Math.ceil(g.startMin / 15) * 15; m + durationMin <= g.endMin; m += 15)
            starts.add(m);
    }
    const sorted = [...starts].sort((a, b) => a - b);
    return { gaps, earliestStartMin: sorted.length ? sorted[0] : null,
        suggested: sorted.map(m => ({ startMin: m, start: (0, exports.fmtMin)(m), endMin: m + durationMin, end: (0, exports.fmtMin)(m + durationMin) })) };
}
function fitsAt(busy, startMin, durationMin, bufferMin = 0) {
    return !busy.some(b => (0, time_1.overlaps)(startMin - bufferMin, startMin + durationMin + bufferMin, b.startMin, b.endMin));
}
function validateInterval(date, startMin, durationMin, now = new Date(), openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    const err = (status, code, message) => Object.assign(new Error(message), { status, code });
    if (!exports.DURATIONS_MIN.includes(durationMin))
        throw err(400, 'INVALID_DURATION', 'Duration 30 min ke steps me 30 min se 3 ghante tak ho sakta hai');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
        throw err(400, 'INVALID_DATE', 'Date galat hai');
    const today = (0, exports.istToday)(now);
    if (date < today)
        throw err(422, 'PAST_DATE', 'Purani date par booking nahi ho sakti');
    const horizon = new Date(now.getTime() + 30 * 86400000);
    if (date > (0, exports.istToday)(horizon))
        throw err(422, 'BEYOND_HORIZON', 'Booking sirf 30 din aage tak ho sakti hai');
    if (startMin < openMin)
        throw err(422, 'BEFORE_OPENING', `Parlor ${(0, exports.fmtMin)(openMin)} baje khulta hai`);
    if (startMin + durationMin > closeMin)
        throw err(422, 'ENDS_AFTER_CLOSING', `Session ${(0, exports.fmtMin)(closeMin)} (band hone) se pehle khatam hona chahiye — chhota duration chuno`);
    if (date === today && startMin <= istParts(now).minutes)
        throw err(422, 'START_IN_PAST', 'Ye time nikal gaya — aage ka time chuno');
}
function closuresForDate(closures, date, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    return (closures || []).filter((c) => c && c.date === date)
        .map((c) => ({ date, startMin: c.fullDay ? openMin : Math.max(openMin, +c.startMin || openMin),
        endMin: c.fullDay ? closeMin : Math.min(closeMin, +c.endMin || closeMin), fullDay: !!c.fullDay, reason: c.reason || '' }))
        .filter(c => c.endMin > c.startMin).sort((a, b) => a.startMin - b.startMin);
}
function closureConflict(closures, date, sMin, eMin, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    return closuresForDate(closures, date, openMin, closeMin).find(c => sMin < c.endMin && c.startMin < eMin) || null;
}
function assertShopOpen(closures, date, sMin, eMin, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    const c = closureConflict(closures, date, sMin, eMin, openMin, closeMin);
    if (c)
        throw Object.assign(new Error(c.fullDay ? 'Us date dukaan band hai — dusri date chuno' : `Us time dukaan band hai (${(0, exports.fmtMin)(c.startMin)}–${(0, exports.fmtMin)(c.endMin)}) — dusra time chuno`), { status: 422, code: 'SHOP_CLOSED' });
}
function validateClosureInput(body, openMin = exports.OPEN_MIN, closeMin = exports.CLOSE_MIN) {
    const err = (m) => Object.assign(new Error(m), { status: 400, code: 'INVALID_CLOSURE' });
    const date = String(body?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
        throw err('Date sahi chuno');
    if (date < (0, exports.istToday)())
        throw err('Purani date band nahi ho sakti');
    const fullDay = !!body?.fullDay;
    const startMin = fullDay ? openMin : +body?.startMin, endMin = fullDay ? closeMin : +body?.endMin;
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || startMin < openMin || endMin > closeMin || endMin <= startMin)
        throw err(`Band ka time ${(0, exports.fmtMin)(openMin)}–${(0, exports.fmtMin)(closeMin)} ke andar rakho`);
    return { date, startMin, endMin, fullDay, reason: String(body?.reason || '').slice(0, 120) };
}
