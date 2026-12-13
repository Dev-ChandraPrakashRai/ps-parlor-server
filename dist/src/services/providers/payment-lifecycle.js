"use strict";
// Conservative mapping from gateway (YouPI) lifecycle states to NOVYX
// PaymentAttempt state. Pure function, no DB, no booking access.
//
// Hard rules:
//  - A gateway event NEVER marks a booking paid (markBookingPaid is always
//    false). Only admin verification does that (payment.service).
//  - OBSERVED_SUCCESS is observer evidence, not bank settlement: the attempt
//    moves to verification_pending with evidence_observed attached.
//  - MANUAL_REVIEW needs a human: verification_pending + reconciliation.
//  - SUCCESS / RECONCILED are still only claims to verify locally.
//  - FAILED / CANCELLED do not kill the attempt: the manual QR + UTR claim
//    path stays open (gatewayStatus + failureReason record what happened).
//  - Verified / refunded attempts are never downgraded by a late or
//    out-of-order gateway event; rejected/expired attempts that later show
//    money evidence go to reconciliation_required, not back to normal flow.
Object.defineProperty(exports, "__esModule", { value: true });
exports.GATEWAY_WEBHOOK_EVENTS = exports.GATEWAY_STATUSES = void 0;
exports.normalizeGatewayStatus = normalizeGatewayStatus;
exports.isGatewayStatus = isGatewayStatus;
exports.isGatewayWebhookEvent = isGatewayWebhookEvent;
exports.mapGatewayStatus = mapGatewayStatus;
exports.GATEWAY_STATUSES = [
    'INITIATED', 'QUEUED', 'ACTIVE', 'PROCESSING',
    'OBSERVED_SUCCESS', 'RECONCILED', 'MANUAL_REVIEW', 'SUCCESS',
    'FAILED', 'EXPIRED', 'CANCELLED',
];
// Events YouPI dispatches as webhooks (public terminal outcomes).
exports.GATEWAY_WEBHOOK_EVENTS = [
    'OBSERVED_SUCCESS', 'RECONCILED', 'MANUAL_REVIEW', 'SUCCESS',
    'FAILED', 'EXPIRED', 'CANCELLED',
];
const TERMINAL = new Set(exports.GATEWAY_WEBHOOK_EVENTS);
const MONEY_EVIDENCE = new Set(['OBSERVED_SUCCESS', 'SUCCESS', 'RECONCILED', 'MANUAL_REVIEW']);
function normalizeGatewayStatus(raw) {
    return String(raw || '').trim().toUpperCase();
}
function isGatewayStatus(raw) {
    return exports.GATEWAY_STATUSES.includes(normalizeGatewayStatus(raw));
}
function isGatewayWebhookEvent(raw) {
    return exports.GATEWAY_WEBHOOK_EVENTS.includes(normalizeGatewayStatus(raw));
}
function mapGatewayStatus(rawGatewayStatus, currentAttemptStatus) {
    const gatewayStatus = normalizeGatewayStatus(rawGatewayStatus);
    const current = (currentAttemptStatus || 'awaiting_payment');
    const base = { gatewayStatus, known: isGatewayStatus(gatewayStatus),
        terminal: TERMINAL.has(gatewayStatus), markBookingPaid: false };
    if (!base.known)
        return { ...base, attemptStatus: null, verificationStatus: null,
            reconciliationStatus: null, evidence: 'none',
            reason: `unknown gateway status '${gatewayStatus || '(empty)'}' — recorded only, no state change` };
    // Locally final states win over any late/out-of-order gateway event.
    if (current === 'verified' || current === 'refunded')
        return { ...base, attemptStatus: null, verificationStatus: null,
            reconciliationStatus: null,
            evidence: MONEY_EVIDENCE.has(gatewayStatus) ? 'observed' : 'none',
            reason: `attempt already ${current} locally — gateway event recorded, no downgrade` };
    if (MONEY_EVIDENCE.has(gatewayStatus)) {
        const evidence = gatewayStatus === 'OBSERVED_SUCCESS' ? 'observed'
            : gatewayStatus === 'RECONCILED' ? 'reconciled'
                : gatewayStatus === 'MANUAL_REVIEW' ? 'manual_review'
                    : 'gateway_success';
        const verificationStatus = gatewayStatus === 'OBSERVED_SUCCESS' ? 'evidence_observed' : 'verification_pending';
        // Money showing up after expiry/rejection is a reconciliation case
        // (slot may be gone), never a silent revive.
        if (current === 'expired' || current === 'rejected')
            return { ...base, attemptStatus: 'reconciliation_required', verificationStatus,
                reconciliationStatus: 'required', evidence,
                reason: `gateway ${gatewayStatus} after attempt ${current} — reconciliation required, booking not paid` };
        if (gatewayStatus === 'MANUAL_REVIEW')
            return { ...base,
                attemptStatus: current === 'reconciliation_required' ? 'reconciliation_required' : 'verification_pending',
                verificationStatus, reconciliationStatus: 'required', evidence,
                reason: 'gateway MANUAL_REVIEW — human verification required, booking not paid' };
        return { ...base,
            attemptStatus: current === 'reconciliation_required' ? 'reconciliation_required' : 'verification_pending',
            verificationStatus,
            reconciliationStatus: current === 'reconciliation_required' ? 'required' : 'pending',
            evidence,
            reason: gatewayStatus === 'OBSERVED_SUCCESS'
                ? 'observer evidence attached — pending admin verification, booking not paid'
                : `gateway ${gatewayStatus} is a claim to verify locally — booking not paid` };
    }
    if (gatewayStatus === 'EXPIRED') {
        if (current === 'awaiting_payment')
            return { ...base, attemptStatus: 'expired', verificationStatus: 'unverified',
                reconciliationStatus: 'none', evidence: 'none',
                reason: 'gateway session expired before any claim' };
        return { ...base, attemptStatus: null, verificationStatus: null,
            reconciliationStatus: null, evidence: 'none',
            reason: `gateway EXPIRED but attempt is ${current} — claim/reconciliation path unchanged` };
    }
    if (gatewayStatus === 'FAILED' || gatewayStatus === 'CANCELLED')
        return { ...base, attemptStatus: null, verificationStatus: null,
            reconciliationStatus: null, evidence: 'none',
            reason: `gateway ${gatewayStatus} recorded — manual QR / UTR claim path stays open` };
    // INITIATED / QUEUED / ACTIVE / PROCESSING: in-flight, nothing to verify yet.
    return { ...base, attemptStatus: null, verificationStatus: null,
        reconciliationStatus: null, evidence: 'none',
        reason: `gateway ${gatewayStatus} — payment in flight, no local state change` };
}
