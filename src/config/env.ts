import dotenv from 'dotenv'; dotenv.config();

// ── Payment provider config (YouPI adapter layer) ───────────────────────────
// Everything is OFF/manual by default. YouPI is enabled only when
// YOUPI_ENABLED=true AND api url + merchant id + api key + webhook secret are
// all present; PAYMENT_MODE alone never enables anything. The webhook secret
// is used ONLY to verify inbound webhooks — it is never sent to YouPI as an
// API credential (the adapter does not even receive it).
export interface PaymentEnv{
  paymentMode:string;              // PAYMENT_MODE, default 'manual'
  paymentReturnOrigin:string;      // PAYMENT_RETURN_ORIGIN, falls back to SITE_URL
  paymentObserverEnabled:boolean;  // PAYMENT_OBSERVER_ENABLED, default false
  youpiEnabledFlag:boolean;        // raw YOUPI_ENABLED=true
  youpiApiUrl:string;              // YOUPI_API_URL (no trailing slash)
  youpiMerchantId:string;          // YOUPI_MERCHANT_ID
  youpiApiKey:string;              // YOUPI_API_KEY (secret)
  youpiWebhookSecret:string;       // YOUPI_WEBHOOK_SECRET (secret, inbound only)
  youpiConfigured:boolean;         // all four YouPI settings present
  youpiEnabled:boolean;            // effective: flag && configured
}
const truthy=(v:any)=>String(v??'').trim().toLowerCase()==='true';
export function parsePaymentEnv(src:Record<string,string|undefined>):PaymentEnv{
  const siteUrl=src.SITE_URL||'https://ps-parlor-server.netlify.app';
  const youpiApiUrl=String(src.YOUPI_API_URL||'').trim().replace(/\/+$/,'');
  const youpiMerchantId=String(src.YOUPI_MERCHANT_ID||'').trim();
  const youpiApiKey=String(src.YOUPI_API_KEY||'').trim();
  const youpiWebhookSecret=String(src.YOUPI_WEBHOOK_SECRET||'').trim();
  const youpiEnabledFlag=truthy(src.YOUPI_ENABLED);
  const youpiConfigured=!!(youpiApiUrl&&youpiMerchantId&&youpiApiKey&&youpiWebhookSecret);
  return{
    paymentMode:String(src.PAYMENT_MODE||'manual').trim().toLowerCase()||'manual',
    paymentReturnOrigin:String(src.PAYMENT_RETURN_ORIGIN||'').trim()||siteUrl,
    paymentObserverEnabled:truthy(src.PAYMENT_OBSERVER_ENABLED),
    youpiEnabledFlag,youpiApiUrl,youpiMerchantId,youpiApiKey,youpiWebhookSecret,
    youpiConfigured,
    youpiEnabled:youpiEnabledFlag&&youpiConfigured,
  };
}
export const env={port:+(process.env.PORT||4000),mongo:process.env.MONGO_URI||'mongodb://127.0.0.1:27017/ps_parlor',jwt:process.env.JWT_SECRET||'dev_secret_change',refresh:process.env.JWT_REFRESH_SECRET||'dev_refresh_change',holdMinutes:+(process.env.HOLD_MINUTES||10),razorpayId:process.env.RAZORPAY_KEY_ID||'',razorpaySecret:process.env.RAZORPAY_KEY_SECRET||'',razorpayWebhook:process.env.RAZORPAY_WEBHOOK_SECRET||'',mapsKey:process.env.GOOGLE_MAPS_API_KEY||'',smsKey:process.env.SMS_PROVIDER_KEY||'',smtpUser:process.env.SMTP_USER||'',smtpPass:process.env.SMTP_PASS||'',googleClientId:process.env.GOOGLE_CLIENT_ID||'',siteUrl:process.env.SITE_URL||'https://ps-parlor-server.netlify.app',whatsappToken:process.env.WHATSAPP_TOKEN||'',whatsappPhoneId:process.env.WHATSAPP_PHONE_NUMBER_ID||'',whatsappVerify:process.env.WHATSAPP_VERIFY_TOKEN||'',whatsappLogoUrl:process.env.WHATSAPP_LOGO_URL||'',...parsePaymentEnv(process.env)};
