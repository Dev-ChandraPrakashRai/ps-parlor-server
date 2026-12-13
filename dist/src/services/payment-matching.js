"use strict";
// Observer-evidence matching (pure function, no I/O).
//
// An "observation" is a credit alert seen outside the gateway (bank SMS /
// email / statement line) that some future observer might feed in. Observer
// ingestion itself is NOT implemented here and is disabled by default
// (PAYMENT_OBSERVER_ENABLED=false) — no SMS/Gmail/APK code exists in this
// layer. This module only decides, deterministically, what a piece of
// evidence may do to existing payment attempts:
//
//   single strong candidate -> attach as evidence, attempt goes to
//                              verification_pending (admin still verifies;
//                              evidence NEVER marks a booking paid)
//   zero / multiple / late  -> reconciliation_required (human decides)
//   no plausible candidate  -> no_match
//
// Amount alone NEVER matches: exact amount in paise AND the exact receiving
// account AND the observation time inside the attempt window are all
// required. A UTR, when present, must not contradict the candidate's claimed
// reference, and an exact UTR match is the strongest signal.
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchObserverEvidence = matchObserverEvidence;
const normAccount = (v) => String(v || '').trim().toLowerCase();
const normUtr = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, '');
const toMs = (v) => v instanceof Date ? v.getTime() : new Date(v).getTime();
const ELIGIBLE = new Set(['awaiting_payment', 'verification_pending', 'reconciliation_required']);
function matchObserverEvidence(evidence, candidates, opts = {}) {
    const reasons = [];
    const none = (outcome, ids, utrMatched = false, matchStatus = outcome === 'no_match' ? 'UNMATCHED' : 'REVIEW_REQUIRED') => ({
        outcome, matchStatus, candidateId: null, candidateIds: ids, utrMatched,
        verificationStatus: null, markBookingPaid: false, reasons
    });
    const amountPaise = evidence?.amountPaise;
    const account = normAccount(evidence?.receivingAccount);
    const observedMs = toMs(evidence?.observedAt);
    const utr = normUtr(evidence?.utr);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0 || !account || !Number.isFinite(observedMs)) {
        reasons.push('evidence must carry positive integer amountPaise, receivingAccount and observedAt');
        return none('no_match', []);
    }
    const windowBeforeMs = opts.windowBeforeMs ?? 2 * 60 * 1000;
    const windowAfterExpiryMs = opts.windowAfterExpiryMs ?? 30 * 60 * 1000;
    const defaultWindowMs = opts.defaultWindowMs ?? 10 * 60 * 1000;
    const plausible = [];
    const lateOrClosed = [];
    for (const c of candidates || []) {
        // Exact amount + exact receiving account are both mandatory.
        if (c.amountPaise !== amountPaise)
            continue;
        const candAccounts = [c.receivingAccount, c.recipientVpaSnapshot, c.receivingAccountId,
            ...(c.accountAliases || [])].map(normAccount).filter(Boolean);
        if (!candAccounts.includes(account))
            continue;
        const createdMs = toMs(c.createdAt);
        if (!Number.isFinite(createdMs))
            continue;
        const expiresMs = c.expiresAt ? toMs(c.expiresAt) : createdMs + defaultWindowMs;
        if (observedMs < createdMs - windowBeforeMs)
            continue; // before window
        if (observedMs > expiresMs + windowAfterExpiryMs)
            continue; // too late to attribute
        const claimedUtr = normUtr(c.transactionReference);
        const refs = [claimedUtr, ...(c.references || []).map(normUtr)].filter(Boolean);
        if (utr && claimedUtr && claimedUtr !== utr && !refs.includes(utr))
            continue; // contradicts claim
        if (ELIGIBLE.has(c.status) && observedMs <= expiresMs)
            plausible.push(c);
        else
            lateOrClosed.push(c); // expired/rejected/verified/... or after expiry
    }
    // Exact UTR match among plausible candidates wins outright.
    if (utr) {
        const utrHits = plausible.filter(c => [normUtr(c.transactionReference), ...(c.references || []).map(normUtr)].includes(utr));
        if (utrHits.length === 1) {
            reasons.push('exact amount + receiving account + time window + UTR match');
            return { outcome: 'evidence_attach_pending', matchStatus: 'EVIDENCE_MATCHED', candidateId: String(utrHits[0].id),
                candidateIds: plausible.map(c => String(c.id)), utrMatched: true,
                verificationStatus: 'verification_pending', markBookingPaid: false, reasons };
        }
        if (utrHits.length > 1) {
            reasons.push('UTR matches multiple attempts — human reconciliation required');
            return none('reconciliation_required', utrHits.map(c => String(c.id)), true, 'AMBIGUOUS');
        }
    }
    if (plausible.length === 1) {
        reasons.push(utr
            ? 'single candidate by exact amount + receiving account + time window; evidence UTR attached for admin verification'
            : 'single candidate by exact amount + receiving account + time window (no UTR in evidence)');
        return { outcome: 'evidence_attach_pending', matchStatus: 'POSSIBLE_MATCH', candidateId: String(plausible[0].id),
            candidateIds: [String(plausible[0].id)], utrMatched: false,
            verificationStatus: 'verification_pending', markBookingPaid: false, reasons };
    }
    if (plausible.length > 1) {
        reasons.push(`${plausible.length} attempts match amount + account + window — ambiguous, amount alone never confirms`);
        return none('reconciliation_required', plausible.map(c => String(c.id)), false, 'AMBIGUOUS');
    }
    if (lateOrClosed.length > 0) {
        const utrHit = !!utr && lateOrClosed.some(c => [normUtr(c.transactionReference), ...(c.references || []).map(normUtr)].includes(utr));
        reasons.push(utrHit
            ? 'evidence UTR matches a closed/expired attempt — reconciliation required'
            : 'only expired/closed attempts match amount + account + window — reconciliation required');
        return none('reconciliation_required', lateOrClosed.map(c => String(c.id)), utrHit);
    }
    reasons.push('no attempt matches exact amount + receiving account + time window');
    return none('no_match', []);
}
