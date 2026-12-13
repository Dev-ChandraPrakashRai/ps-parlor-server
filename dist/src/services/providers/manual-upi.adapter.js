"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.manualUpiAdapter = exports.ManualUpiAdapter = void 0;
const payment_provider_interface_1 = require("./payment-provider.interface");
// Manual UPI provider = current NOVYX behaviour, unchanged: the route builds
// the QR URI from the attempt's recipient snapshot (buildUpiUri in
// payment.service), the customer scans + pays, submits the UTR, and an admin
// verifies. This adapter makes no network call and invents no gateway ids;
// it exists so the creation hook has one uniform provider seam and so the
// manual path is the explicit fallback whenever YouPI is disabled or fails.
class ManualUpiAdapter {
    name = 'manual_upi';
    isEnabled() { return true; }
    async createPayment(input) {
        if (!input.attemptId || !input.bookingId)
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_INPUT', 'attemptId and bookingId are required');
        (0, payment_provider_interface_1.paiseToAmountString)(input.amountPaise); // validates positive integer paise
        if (input.currency !== 'INR' || input.method !== 'MANUAL_UPI')
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_INPUT', 'only INR / MANUAL_UPI is supported');
        return {
            provider: 'manual_upi',
            gatewayStatus: 'MANUAL',
            amountPaise: input.amountPaise,
            currency: 'INR',
            paymentMethod: 'MANUAL_UPI',
        };
    }
}
exports.ManualUpiAdapter = ManualUpiAdapter;
exports.manualUpiAdapter = new ManualUpiAdapter();
