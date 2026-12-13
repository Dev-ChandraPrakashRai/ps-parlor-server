"use strict";
// Payment provider abstraction for NOVYX.
//
// Two providers exist:
//  - manual_upi: the current, supported flow (QR scan + UTR claim + admin
//    verification). No network, no gateway ids.
//  - youpi:      optional YouPI gateway session (MANUAL_UPI) created
//    server-side when explicitly enabled+configured. Gateway state is
//    evidence only — it never marks a booking paid by itself; admin
//    verification (payment.service verifyPayment) remains the only path.
//
// Money is integer paise everywhere; providers format the wire amount from
// paise with exactly 2 decimals.
Object.defineProperty(exports, "__esModule", { value: true });
exports.PaymentProviderError = void 0;
exports.paiseToAmountString = paiseToAmountString;
class PaymentProviderError extends Error {
    code;
    status; // gateway HTTP status when known
    retryable;
    constructor(code, message, opts = {}) {
        super(message);
        this.name = 'PaymentProviderError';
        this.code = code;
        this.status = opts.status;
        this.retryable = opts.retryable ?? (code === 'TIMEOUT' || code === 'NETWORK' ||
            (code === 'HTTP_ERROR' && (opts.status ?? 0) >= 500));
    }
}
exports.PaymentProviderError = PaymentProviderError;
// Integer paise -> "123.45" wire string. Throws on non-integer/non-positive.
function paiseToAmountString(amountPaise) {
    if (!Number.isInteger(amountPaise) || amountPaise <= 0)
        throw new PaymentProviderError('INVALID_INPUT', 'amountPaise must be a positive integer');
    return (amountPaise / 100).toFixed(2);
}
