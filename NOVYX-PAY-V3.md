# NOVYX PAY V3.0 — JaduPe integration report (2026-12-21)

## Official SDK inspection (https://jadupe.com/sdk/checkout.js, read 2026-12-21)
- SDK sirf ek kaam karta hai: `POST /api/transactions/create` par payload
  bhejta hai `Authorization: Bearer <token>` ke saath, phir response ke
  `data.paymentLink` par browser redirect kar deta hai.
- Token wahi privileged Bearer API token hai jo server use karta hai —
  publishable checkout token NAHI hai. Isliye token browser ko kabhi nahi
  milta; transaction sirf NOVYX server banata hai. (Purana
  `jadupe-sdk-session` endpoint jo token booking-owner ko deta tha, V3 me
  hata diya gaya. `jadupe-register-txn` bhi hata — browser se txn id
  register nahi hota.)
- SDK me koi customization, app selection, dynamic QR, merchant order ID
  ya session API documented nahi hai. `type: "any"` hi ekmatra documented
  type hai; app-wise enum docs me nahi hai.

## Provider compatibility (sach, bina claim ke)
- Route A (generic UPI intent): JaduPe transaction ke status API
  `query_url` se standard `upi://pay?...` intent milta hai. NOVYX apne
  page par wahi intent app-package wise kholta hai (PhonePe, Google Pay,
  Paytm, BHIM, Navi, Amazon Pay, CRED, WhatsApp, Other UPI) +
  generic chooser fallback. Ye provider-issued transaction reference aur
  amount preserve karta hai.
- Route B (app-specific identifiers): JaduPe docs me nahi hai — invent
  nahi kiya.
- Route C (provider dynamic QR): JaduPe QR documented nahi hai. QR NOVYX
  ka apna exact-amount UPI QR hai (recipient VPA par), jo two-sided
  observer/admin verify se confirm hota hai — JaduPe webhook se nahi.
- Route D (hosted checkout): paymentLink chhota fallback link hai.
- Webhook: docs me signature/payload spec NAHI hai. Webhook sirf trigger
  hai — confirm tabhi jab server-to-server status API success + exact
  amount + txn id match bole. Forged webhook se kuch confirm nahi hota.
- Refund/reversal API documented nahi hai — refund manual/admin
  reconciliation se hota hai.
- Payment expiry: NOVYX ka 10-minute hold hi expiry hai; JaduPe txn
  expiry documented nahi.

## Webhook URL (JaduPe dashboard me dalna hai)
POST https://novyx.novyx-gaming.workers.dev/api/webhooks/jadupe
(Purana /api/webhooks/gateway/jadupe bhi chalta hai.)

## Return URL
https://novyx.novyx-gaming.workers.dev/payment/return?booking=<bookingId>
Success query param kabhi trust nahi hota; status backend se check hota hai.

## Token rotation (owner ko dashboard se karna hai)
1. jadupe.com merchant dashboard me login karo.
2. API Keys / Developer section me purana token revoke/regenerate karo
   (ek token 2026-12-19 ko chat me paste hua tha — use exposed mano).
3. Naya token NOVYX Admin → More → Settings → Payment Gateway me dalo
   (secret field, encrypted store hota hai). Chat/GitHub me kabhi mat dalo.
4. ₹11 ki ek booking karke payment test karo.

## Confirmation rule (kabhi nahi badlega)
Booking paid tabhi jab: server status API success + exact amount +
txn id match (JaduPe), YA customer claim + signed observer credit exact
match (two-sided), YA admin paisa check karke Mark Paid kare.
Browser redirect, app khulna, ya webhook akela — kabhi proof nahi.
