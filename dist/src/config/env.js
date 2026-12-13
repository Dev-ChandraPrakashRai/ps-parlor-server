"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.env = void 0;
exports.parsePaymentEnv = parsePaymentEnv;
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const truthy = (v) => String(v ?? '').trim().toLowerCase() === 'true';
function parsePaymentEnv(src) {
    const siteUrl = src.SITE_URL || 'https://ps-parlor-server.netlify.app';
    const youpiApiUrl = String(src.YOUPI_API_URL || '').trim().replace(/\/+$/, '');
    const youpiMerchantId = String(src.YOUPI_MERCHANT_ID || '').trim();
    const youpiApiKey = String(src.YOUPI_API_KEY || '').trim();
    const youpiWebhookSecret = String(src.YOUPI_WEBHOOK_SECRET || '').trim();
    const youpiEnabledFlag = truthy(src.YOUPI_ENABLED);
    const youpiConfigured = !!(youpiApiUrl && youpiMerchantId && youpiApiKey && youpiWebhookSecret);
    return {
        paymentMode: String(src.PAYMENT_MODE || 'manual').trim().toLowerCase() || 'manual',
        paymentReturnOrigin: String(src.PAYMENT_RETURN_ORIGIN || '').trim() || siteUrl,
        paymentObserverEnabled: truthy(src.PAYMENT_OBSERVER_ENABLED),
        youpiEnabledFlag, youpiApiUrl, youpiMerchantId, youpiApiKey, youpiWebhookSecret,
        youpiConfigured,
        youpiEnabled: youpiEnabledFlag && youpiConfigured,
    };
}
exports.env = { port: +(process.env.PORT || 4000), mongo: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/ps_parlor', jwt: process.env.JWT_SECRET || 'dev_secret_change', refresh: process.env.JWT_REFRESH_SECRET || 'dev_refresh_change', holdMinutes: +(process.env.HOLD_MINUTES || 10), razorpayId: process.env.RAZORPAY_KEY_ID || '', razorpaySecret: process.env.RAZORPAY_KEY_SECRET || '', razorpayWebhook: process.env.RAZORPAY_WEBHOOK_SECRET || '', mapsKey: process.env.GOOGLE_MAPS_API_KEY || '', smsKey: process.env.SMS_PROVIDER_KEY || '', smtpUser: process.env.SMTP_USER || '', smtpPass: process.env.SMTP_PASS || '', googleClientId: process.env.GOOGLE_CLIENT_ID || '', siteUrl: process.env.SITE_URL || 'https://ps-parlor-server.netlify.app', whatsappToken: process.env.WHATSAPP_TOKEN || '', whatsappPhoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || '', whatsappVerify: process.env.WHATSAPP_VERIFY_TOKEN || '', whatsappLogoUrl: process.env.WHATSAPP_LOGO_URL || '', ...parsePaymentEnv(process.env) };
