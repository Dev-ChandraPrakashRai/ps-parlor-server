"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extendLabel = void 0;
exports.istTodayStr = istTodayStr;
exports.istNowMinutes = istNowMinutes;
exports.findBookingDoc = findBookingDoc;
exports.paymentDueOf = paymentDueOf;
exports.extraChargeFor = extraChargeFor;
exports.findExtendConflict = findExtendConflict;
exports.markPaidAndActivate = markPaidAndActivate;
exports.activateBooking = activateBooking;
exports.extendBooking = extendBooking;
exports.endEarly = endEarly;
const mongoose_1 = require("mongoose");
const models_1 = require("../models");
const availability_service_1 = require("./availability.service");
const time_1 = require("../utils/time");
const notification_service_1 = require("./notification.service");
const flexible_service_1 = require("./flexible.service");
const time_2 = require("../utils/time");
const models_2 = require("../models");
const payment_service_1 = require("./payment.service");
const pricing_1 = require("../utils/pricing");
// Admin counter operations (Admin Blueprint): mark-paid-and-activate,
// activate, extend. All money is rupees, dates are Asia/Kolkata wall dates
// (booking.date 'YYYY-MM-DD' + startMin/endMin), matching the rest of the app.
//
// Payment-due model: booking.extraDue is ONLY the amount still owed beyond
// money already collected (set when a PAID booking is extended). For a
// never-paid booking the due amount is the full total. Extending a paid
// booking flips paymentStatus paid -> pay_at_parlor (extra due at counter),
// so the existing complete/collect guards keep working; collecting it via
// mark-paid-and-activate charges extraDue (not the full total again) and
// flips paymentStatus back to paid.
function istTodayStr(now = new Date()) {
    return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
function istNowMinutes(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
    const h = +(parts.find(p => p.type === 'hour')?.value || 0) % 24;
    const m = +(parts.find(p => p.type === 'minute')?.value || 0);
    return h * 60 + m;
}
async function findBookingDoc(id) {
    if (mongoose_1.Types.ObjectId.isValid(id)) {
        const b = await models_1.Booking.findById(id);
        if (b)
            return b;
    }
    return models_1.Booking.findOne({ code: String(id).toUpperCase() });
}
const err = (status, code, message, bookingId) => Object.assign(new Error(message), { status, code, bookingId });
function paymentDueOf(b) {
    if (b.paymentStatus === 'paid')
        return 0;
    if ((b.extraDue || 0) > 0)
        return b.extraDue;
    return b.total || 0;
}
// Snapshot rate first (pricePerHourPerPersonPaise is frozen at booking time,
// so a later admin rate edit never reprices an extension); fall back to the
// booking's own total/duration/players approximation for legacy rows.
function extraChargeFor(b, extraHours) {
    const players = Math.max(1, b.playerCount || 1);
    let ratePerPersonHour = 0;
    if (b.pricePerHourPerPersonPaise > 0)
        ratePerPersonHour = b.pricePerHourPerPersonPaise / 100;
    else if (b.total > 0 && b.durationHours > 0)
        ratePerPersonHour = b.total / b.durationHours / players;
    return Math.round(ratePerPersonHour * players * extraHours);
}
// First booking overlapping the EXTENDED interval [oldEndMin, newEndMin).
// Touching intervals (next starts exactly at newEndMin) do not conflict.
function findExtendConflict(bookings, selfId, oldEndMin, newEndMin) {
    const hits = bookings
        .filter((o) => String(o._id) !== String(selfId) && (0, time_1.overlaps)(oldEndMin, newEndMin, o.startMin, o.endMin))
        .sort((a, b) => a.startMin - b.startMin);
    return hits[0] || null;
}
function assertActivatable(b, today) {
    if (b.status === 'cancelled')
        throw err(422, 'BOOKING_CANCELLED', 'Ye booking cancel ho chuki hai', String(b._id));
    if (b.status === 'completed')
        throw err(422, 'BOOKING_COMPLETED', 'Ye booking pehle hi complete ho chuki hai', String(b._id));
    if (b.status === 'expired' || b.status === 'payment_failed')
        throw err(422, 'BOOKING_EXPIRED', 'Ye booking expire ho chuki hai', String(b._id));
    if (b.date !== today)
        throw err(422, 'NOT_TODAY', `Ye booking ${b.date} ki hai, aaj ki nahi`, String(b._id));
}
// POST /bookings/:id/mark-paid-and-activate — one booking save does both:
// collect (upi_pending/pay_at_parlor/pending -> paid + Payment record) and
// activate (confirmed/pending -> checked_in). Idempotent: already paid ->
// no second Payment record; already checked_in -> alreadyActive (but a
// counter due from an extension is still collected).
async function markPaidAndActivate(id, opts = {}) {
    const first = await findBookingDoc(id);
    if (!first)
        throw err(404, 'NOT_FOUND', 'Booking nahi mili');
    return (0, availability_service_1.withLock)(`booking:${first._id}`, async () => {
        const b = await models_1.Booking.findById(first._id);
        const alreadyActive = b.status === 'checked_in';
        // An already-active session may collect its extension due even if the
        // clock crossed midnight; every other state must be today's booking.
        if (!alreadyActive)
            assertActivatable(b, istTodayStr());
        if (!['confirmed', 'pending', 'checked_in'].includes(b.status))
            throw err(422, 'CANNOT_ACTIVATE', `${b.status} booking activate nahi ho sakti`, String(b._id));
        const ref = String(opts.transactionReference || '').trim();
        const wasPaid = b.paymentStatus === 'paid';
        let collected = 0;
        if (!wasPaid) {
            if (!['upi_pending', 'pay_at_parlor', 'pending'].includes(b.paymentStatus))
                throw err(422, 'PAYMENT_NOT_COLLECTABLE', `Payment status ${b.paymentStatus} hai — collect nahi ho sakta`, String(b._id));
            if (ref) {
                const dup = await models_1.Payment.findOne({ transactionReference: ref, kind: 'collection', status: 'paid', bookingId: { $ne: b._id } });
                if (dup)
                    throw err(409, 'DUPLICATE_REFERENCE', 'This UPI reference is already recorded for another payment', String(b._id));
            }
            const due = paymentDueOf(b);
            collected = opts.amount != null ? +opts.amount : due;
            if (!(collected > 0))
                throw err(400, 'INVALID_AMOUNT', 'amount 0 se zyada hona chahiye', String(b._id));
        }
        const activatedNow = !alreadyActive;
        if (!wasPaid) {
            b.paymentStatus = 'paid';
            if (ref)
                b.paymentReference = ref;
            b.extraDue = 0;
        }
        if (activatedNow) {
            b.status = 'checked_in';
            b.checkedInAt = new Date();
            b.actualStartAt = b.actualStartAt || new Date();
        }
        b.version = (b.version || 1) + 1;
        await b.save(); // single save: paid + activated together
        if (!wasPaid) {
            // Idempotency key makes a retry after a crash between save and
            // Payment.create safe: same booking+total+due never double-records.
            const idempotencyKey = `mark-paid-activate:${b._id}:${b.total || 0}:${collected}`;
            const existing = await models_1.Payment.findOne({ idempotencyKey });
            if (!existing)
                await models_1.Payment.create({
                    bookingId: b._id, userId: b.userId,
                    provider: b.paymentMethod === 'upi' ? 'upi' : 'manual',
                    method: opts.method || (b.paymentMethod === 'upi' ? 'UPI' : 'Cash'),
                    kind: 'collection', channel: b.source === 'walkin' ? 'counter' : 'online',
                    transactionReference: ref || undefined, occurredAt: new Date(),
                    amount: collected, status: 'paid', idempotencyKey,
                    meta: { via: 'mark-paid-and-activate' },
                });
            await (0, payment_service_1.syncAttemptVerified)(b, ref || undefined).catch(() => { });
            await (0, notification_service_1.notify)(String(b.userId), 'payment', 'Payment confirmed', `Payment for booking ${b.code} is confirmed. Your slot is booked!`, String(b._id)).catch(() => { });
        }
        if (activatedNow)
            await (0, notification_service_1.notify)(String(b.userId), 'checkin', 'Slot activated', `Your slot for booking ${b.code} is now active till ${b.end}`, String(b._id)).catch(() => { });
        return { booking: b, activated: activatedNow, alreadyActive, paid: true,
            paymentDue: false, amountDue: 0, collected,
            message: alreadyActive ? 'Slot pehle se active hai' : 'Payment mil gaya, slot active ho gaya' };
    });
}
// POST /bookings/:id/activate — activate without collecting. Paid bookings
// activate clean; pay_at_parlor (counter due) also activates for flexibility
// but reports paymentDue/amountDue so the admin UI keeps showing the due.
// Unverified UPI / unpaid pending still block (same rule as qr-activate).
async function activateBooking(id) {
    const first = await findBookingDoc(id);
    if (!first)
        throw err(404, 'NOT_FOUND', 'Booking nahi mili');
    return (0, availability_service_1.withLock)(`booking:${first._id}`, async () => {
        const b = await models_1.Booking.findById(first._id);
        const due = paymentDueOf(b);
        if (b.status === 'checked_in')
            return { booking: b, activated: false, alreadyActive: true, paymentDue: due > 0, amountDue: due, message: 'Slot pehle se active hai' };
        assertActivatable(b, istTodayStr());
        if (b.paymentStatus === 'upi_pending' || b.paymentStatus === 'pending')
            throw err(422, 'PAYMENT_PENDING', 'Payment verify nahi hua — pehle Mark Paid karo, phir activate hoga', String(b._id));
        if (b.paymentStatus !== 'paid' && b.paymentStatus !== 'pay_at_parlor')
            throw err(422, 'PAYMENT_PENDING', `Payment status ${b.paymentStatus} hai — activate nahi ho sakta`, String(b._id));
        if (b.status !== 'confirmed' && b.status !== 'pending')
            throw err(422, 'CANNOT_ACTIVATE', `${b.status} booking activate nahi ho sakti`, String(b._id));
        b.status = 'checked_in';
        b.checkedInAt = new Date();
        b.actualStartAt = b.actualStartAt || new Date();
        b.version = (b.version || 1) + 1;
        await b.save();
        await (0, notification_service_1.notify)(String(b.userId), 'checkin', 'Slot activated', `Your slot for booking ${b.code} is now active till ${b.end}`, String(b._id)).catch(() => { });
        return { booking: b, activated: true, alreadyActive: false, paymentDue: due > 0, amountDue: due, message: 'Slot active ho gaya' };
    });
}
const extendLabel = (minutes) => minutes === 30 ? '30 min' : minutes === 60 ? '1 hr' : minutes === 90 ? '1 hr 30 min' : '2 hr';
exports.extendLabel = extendLabel;
// POST /bookings/:id/extend {extraMinutes:30|60|90|120} (legacy extraHours
// 0.5/1/1.5/2 bhi chalta hai) — checked_in/confirmed only. Charge hourly
// total (console+game snapshot rate) ka proportional hissa: 30 min = aadha.
// Conflict = same station, same date, overlapping confirmed/checked_in/
// pending booking (or a live hold) inside the extended interval -> 409.
async function extendBooking(id, extra, actor = 'admin', idempotencyKey = '') {
    const extraMinutes = (extra && typeof extra === 'object')
        ? (0, pricing_1.resolveExtendMinutes)(extra.extraMinutes, extra.extraHours)
        : (0, pricing_1.resolveExtendMinutes)(undefined, extra);
    const extraHours = extraMinutes / 60;
    const first = await findBookingDoc(id);
    if (!first)
        throw err(404, 'NOT_FOUND', 'Booking nahi mili');
    // Same lock key as createHold, so an extension and a new hold for this
    // station+date can never race into a double-booking.
    return (0, availability_service_1.withLock)(`${first.stationId}:${first.date}`, async () => {
        const b = await models_1.Booking.findById(first._id);
        if (idempotencyKey && (b.extensions || []).some((e) => e.idempotencyKey === idempotencyKey)) {
            const due = paymentDueOf(b);
            return { booking: b, extraCharge: 0, extraDue: due, amountDue: due, paidAmount: Math.max(0, (b.total || 0) - due), paymentDue: due > 0, idempotent: true, message: 'Session pehle hi extend ho chuka hai' };
        }
        if (!['checked_in', 'confirmed'].includes(b.status))
            throw err(422, 'CANNOT_EXTEND', `${b.status} booking extend nahi ho sakti`, String(b._id));
        if (b.paymentStatus === 'upi_pending')
            throw err(422, 'PAYMENT_PENDING', 'Pehle payment verify karo, phir extend hoga', String(b._id));
        const oldEndMin = b.endMin, newEndMin = oldEndMin + extraMinutes;
        const parlor = await models_1.Parlor.findById(b.parlorId).select('openTime closeTime closures').lean();
        const closeMin = (0, time_2.toMinutes)(parlor?.closeTime || '22:00');
        if (newEndMin > closeMin)
            throw err(422, 'ENDS_AFTER_CLOSING', `Extend nahi ho sakta — dukaan ${(0, flexible_service_1.fmtMin)(closeMin)} baje band hoti hai`, String(b._id));
        try {
            (0, flexible_service_1.assertShopOpen)(parlor?.closures, b.date, oldEndMin, newEndMin, (0, time_2.toMinutes)(parlor?.openTime || '10:00'), closeMin);
        }
        catch (e) {
            throw err(422, e.code || 'SHOP_CLOSED', e.message, String(b._id));
        }
        const others = await models_1.Booking.find({
            stationId: b.stationId, date: b.date, _id: { $ne: b._id },
            status: { $in: ['confirmed', 'checked_in', 'pending'] },
        }).sort({ startMin: 1 });
        const conflict = findExtendConflict(others, String(b._id), oldEndMin, newEndMin);
        if (conflict) {
            const e = err(409, 'EXTEND_CONFLICT', `Slot book hai — ${conflict.start} par agli booking hai. Khali slot me extend karein`, String(b._id));
            e.nextBookingId = String(conflict._id);
            throw e;
        }
        const holds = await models_1.BookingHold.find({ stationId: b.stationId, date: b.date, status: 'active', expiresAt: { $gt: new Date() } });
        const holdConflict = holds.find((h) => (0, time_1.overlaps)(oldEndMin, newEndMin, h.startMin, h.endMin));
        if (holdConflict)
            throw err(409, 'EXTEND_CONFLICT', 'Slot book hai — is time par koi customer booking kar raha hai. Khali slot me extend karein', String(b._id));
        const extraCharge = extraChargeFor(b, extraHours);
        const wasPaid = b.paymentStatus === 'paid';
        b.endMin = newEndMin;
        b.end = (0, time_1.toHHMM)(newEndMin);
        b.durationHours = (b.durationHours || (newEndMin - b.startMin) / 60 - extraHours) + extraHours;
        b.total = (b.total || 0) + extraCharge;
        if (b.totalPaise != null)
            b.totalPaise += extraCharge * 100;
        if (b.subtotal != null)
            b.subtotal += extraCharge;
        if (b.subtotalPaise != null)
            b.subtotalPaise += extraCharge * 100;
        b.scheduledEndAt = (0, flexible_service_1.istToUtc)(b.date, newEndMin);
        b.durationMinutes = (b.durationMinutes || oldEndMin - b.startMin) + extraMinutes;
        b.extensions = [...(b.extensions || []), { extraHours, extraCharge, at: new Date(), originalEndMin: oldEndMin, newEndMin, minutes: extraMinutes, actor, idempotencyKey: idempotencyKey || undefined }];
        if ((wasPaid || (b.extraDue || 0) > 0) && extraCharge > 0) {
            // Already-paid session: the extra is due at the counter. Flipping to
            // pay_at_parlor keeps complete/collect guards honest; extraDue tracks
            // exactly how much beyond the collected money is owed.
            b.paymentStatus = 'pay_at_parlor';
            b.extraDue = (b.extraDue || 0) + extraCharge;
        }
        b.version = (b.version || 1) + 1;
        await b.save();
        await (0, notification_service_1.notify)(String(b.userId), 'booking', 'Session extended', `Booking ${b.code} extended by ${(0, exports.extendLabel)(extraMinutes)} till ${b.end}. Extra charge ₹${extraCharge}.`, String(b._id)).catch(() => { });
        const due = paymentDueOf(b);
        return { booking: b, extraCharge, extraMinutes, extraDue: due, amountDue: due, paidAmount: Math.max(0, (b.total || 0) - due), paymentDue: due > 0,
            message: `Session ${(0, exports.extendLabel)(extraMinutes)} badh gaya — naya end ${b.end}` };
    });
}
// POST /bookings/:id/end-early — record actual end, release remaining time
// immediately (effective endMin shrinks), no automatic refund. Idempotent.
async function endEarly(id) {
    const first = await findBookingDoc(id);
    if (!first)
        throw err(404, 'NOT_FOUND', 'Booking nahi mili');
    return (0, availability_service_1.withLock)(`${first.stationId}:${first.date}`, async () => {
        const b = await models_1.Booking.findById(first._id);
        if (b.status === 'completed')
            return { booking: b, alreadyCompleted: true, message: 'Session pehle hi complete hai' };
        if (!['checked_in', 'confirmed'].includes(b.status))
            throw err(422, 'CANNOT_END_EARLY', `${b.status} booking end nahi ho sakti`, String(b._id));
        const now = new Date();
        const ist = (0, flexible_service_1.istParts)(now);
        b.status = 'completed';
        b.actualEndAt = now;
        b.releasedAt = now;
        if (b.date === ist.date && ist.minutes < b.endMin) {
            b.endMin = Math.max(b.startMin, ist.minutes);
            b.end = (0, flexible_service_1.fmtMin)(b.endMin);
        }
        b.version = (b.version || 1) + 1;
        await b.save();
        await models_2.GamingStation.updateOne({ _id: b.stationId }, { $inc: { schedulingVersion: 1 } });
        await (0, notification_service_1.notify)(String(b.userId), 'booking', 'Session complete', `Booking ${b.code} session khatam ho gaya. Dhanyavaad!`, String(b._id)).catch(() => { });
        return { booking: b, alreadyCompleted: false, message: 'Session end ho gaya — station ab khaali hai' };
    });
}
