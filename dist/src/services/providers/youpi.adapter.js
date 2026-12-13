"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.YouPiAdapter = void 0;
exports.youPiConfigFromEnv = youPiConfigFromEnv;
const env_1 = require("../../config/env");
const payment_provider_interface_1 = require("./payment-provider.interface");
const payment_lifecycle_1 = require("./payment-lifecycle");
function youPiConfigFromEnv() {
    return {
        enabled: env_1.env.youpiEnabled,
        apiUrl: env_1.env.youpiApiUrl,
        merchantId: env_1.env.youpiMerchantId,
        apiKey: env_1.env.youpiApiKey,
        returnOrigin: env_1.env.paymentReturnOrigin,
    };
}
const DEFAULT_TIMEOUT_MS = 8000;
function parseHttpUrl(raw, what) {
    let u;
    try {
        u = new URL(raw);
    }
    catch {
        throw new payment_provider_interface_1.PaymentProviderError('CONFIG_MISSING', `${what} is not a valid URL`);
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:')
        throw new payment_provider_interface_1.PaymentProviderError('CONFIG_MISSING', `${what} must be http(s)`);
    if (u.username || u.password)
        throw new payment_provider_interface_1.PaymentProviderError('CONFIG_MISSING', `${what} must not contain credentials`);
    return u;
}
const isLocalHost = (h) => h === 'localhost' || h === '127.0.0.1' || h === '::1';
class YouPiAdapter {
    name = 'youpi';
    cfg;
    constructor(cfg = youPiConfigFromEnv()) {
        this.cfg = { ...cfg, apiUrl: String(cfg.apiUrl || '').trim().replace(/\/+$/, '') };
    }
    isEnabled() {
        return !!(this.cfg.enabled && this.cfg.apiUrl && this.cfg.merchantId && this.cfg.apiKey);
    }
    // Return URL from server config only: origin root of PAYMENT_RETURN_ORIGIN
    // (or SITE_URL). Any path in the configured value is dropped so a stray
    // deep link can never become an open redirect target.
    returnUrl() {
        const u = parseHttpUrl(this.cfg.returnOrigin, 'PAYMENT_RETURN_ORIGIN/SITE_URL');
        if (u.protocol !== 'https:' && !isLocalHost(u.hostname))
            throw new payment_provider_interface_1.PaymentProviderError('CONFIG_MISSING', 'PAYMENT_RETURN_ORIGIN/SITE_URL must be https (http only for localhost)');
        return u.origin + '/';
    }
    validateCheckoutUrl(raw, apiOrigin, returnOrigin) {
        if (typeof raw !== 'string' || !raw.trim())
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_RESPONSE', 'checkoutUrl missing in gateway response');
        let u;
        try {
            u = new URL(raw.trim());
        }
        catch {
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_RESPONSE', 'checkoutUrl is not a valid URL');
        }
        if (u.username || u.password)
            throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', 'checkoutUrl must not contain credentials');
        // https anywhere, or exactly a configured origin (gateway / return) —
        // the latter only matters for local http development gateways.
        if (u.protocol === 'https:' || u.origin === apiOrigin || u.origin === returnOrigin)
            return u.href;
        throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', `checkoutUrl origin ${u.origin} is not https or a configured origin`);
    }
    async createPayment(input) {
        if (!this.isEnabled())
            throw new payment_provider_interface_1.PaymentProviderError('DISABLED', 'YouPI is disabled (needs YOUPI_ENABLED=true plus YOUPI_API_URL, YOUPI_MERCHANT_ID, YOUPI_API_KEY, YOUPI_WEBHOOK_SECRET)');
        if (!input.attemptId || !input.bookingId)
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_INPUT', 'attemptId and bookingId are required');
        if (input.currency !== 'INR' || input.method !== 'MANUAL_UPI')
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_INPUT', 'only INR / MANUAL_UPI is supported');
        const amount = (0, payment_provider_interface_1.paiseToAmountString)(input.amountPaise);
        const api = parseHttpUrl(this.cfg.apiUrl, 'YOUPI_API_URL');
        if (api.protocol !== 'https:' && !isLocalHost(api.hostname))
            throw new payment_provider_interface_1.PaymentProviderError('CONFIG_MISSING', 'YOUPI_API_URL must be https (http only for localhost)');
        const returnUrl = this.returnUrl();
        const fetchFn = this.cfg.fetchFn || fetch;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs || DEFAULT_TIMEOUT_MS);
        let res;
        try {
            res = await fetchFn(`${this.cfg.apiUrl}/api/v1/payments`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Merchant-Id': this.cfg.merchantId,
                    'X-Merchant-Key': this.cfg.apiKey,
                    'Idempotency-Key': input.attemptId,
                },
                body: JSON.stringify({
                    orderId: input.attemptId,
                    amount,
                    currency: 'INR',
                    method: 'MANUAL_UPI',
                    returnUrl,
                    metadata: {
                        bookingId: input.bookingId,
                        attemptId: input.attemptId,
                        ...(input.bookingCode ? { bookingCode: input.bookingCode } : {}),
                    },
                }),
                signal: controller.signal,
            });
        }
        catch (e) {
            if (e?.name === 'AbortError')
                throw new payment_provider_interface_1.PaymentProviderError('TIMEOUT', `YouPI create payment timed out after ${this.cfg.timeoutMs || DEFAULT_TIMEOUT_MS}ms`);
            throw new payment_provider_interface_1.PaymentProviderError('NETWORK', `YouPI create payment network error: ${e?.message || 'unknown'}`);
        }
        finally {
            clearTimeout(timer);
        }
        let data = null;
        try {
            data = await res.json();
        }
        catch { /* handled below */ }
        if (!res.ok) {
            const gwCode = data?.code || data?.error;
            throw new payment_provider_interface_1.PaymentProviderError('HTTP_ERROR', `YouPI create payment failed with HTTP ${res.status}${gwCode ? ` (${String(gwCode).slice(0, 80)})` : ''}`, { status: res.status });
        }
        if (!data || typeof data !== 'object')
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_RESPONSE', 'gateway response is not JSON');
        // Validate the response against the request — never trust it blindly.
        const paymentId = typeof data.paymentId === 'string' ? data.paymentId.trim() : '';
        if (!paymentId)
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_RESPONSE', 'paymentId missing in gateway response');
        if (String(data.orderId || '') !== input.attemptId)
            throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', `gateway orderId '${data.orderId}' does not match attempt ${input.attemptId}`);
        if (data.amount !== amount)
            throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', `gateway amount '${data.amount}' does not match requested '${amount}'`);
        if (data.amountPaise !== undefined && Number(data.amountPaise) !== input.amountPaise)
            throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', `gateway amountPaise '${data.amountPaise}' does not match ${input.amountPaise}`);
        if (String(data.currency || '').toUpperCase() !== 'INR')
            throw new payment_provider_interface_1.PaymentProviderError('MISMATCH', `gateway currency '${data.currency}' is not INR`);
        const gatewayStatus = (0, payment_lifecycle_1.normalizeGatewayStatus)(data.status);
        if (!(0, payment_lifecycle_1.isGatewayStatus)(gatewayStatus))
            throw new payment_provider_interface_1.PaymentProviderError('INVALID_RESPONSE', `gateway status '${data.status}' is not a known payment status`);
        const checkoutUrl = this.validateCheckoutUrl(data.checkoutUrl, api.origin, new URL(returnUrl).origin);
        return {
            provider: 'youpi',
            merchantId: this.cfg.merchantId,
            gatewayPaymentId: paymentId,
            gatewayOrderId: input.attemptId,
            gatewayStatus,
            checkoutUrl,
            amountPaise: input.amountPaise,
            currency: 'INR',
            paymentMethod: 'MANUAL_UPI',
        };
    }
}
exports.YouPiAdapter = YouPiAdapter;
