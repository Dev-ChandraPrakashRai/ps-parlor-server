# NOVYX PAY V3.0 — JaduPe integration report (2026-12-21)

## Official SDK inspection (https://jadupe.com/sdk/checkout.js, read 2026-12-21)
- SDK sirf ek kaam karta hai: `POST /api/transactions/create` par payload
  bhejta hai `Authorization: Bearer <token>` ke saath, phir response ke
  `data.paymentLink` par browser redirect kar deta hai.
- Token wahi Bearer API token hai jo server use karta hai; SDK ko wo
  browser me chahiye. Owner confirm (2026-12-21) ke hisaab se SDK
  checkout hi asal working route hai, isliye wahi PRIMARY hai: token
  sirf authenticated booking owner ko `jadupe-sdk-session` se, no-store,
  milta hai — public config me kabhi nahi. Amount/payload server banata
  hai. Token exposed mana jaye to dashboard se rotate karo (neeche).
- SDK me koi customization, app selection, dynamic QR, merchant order ID
  ya session API documented nahi hai. `type: "any"` hi ekmatra documented
  type hai; app-wise enum docs me nahi hai.

## Provider compatibility (sach, bina claim ke)
- PRIMARY (asal me kaam kiya, owner confirm 2026-12-21): official SDK
  checkout — Pay Now -> jadupe.com/sdk/checkout.js -> JaduPe payment
  page (Paytm/GPay wahi dikhata hai jo JaduPe deta hai). Confirm return
  page + webhook trigger par server status API se hota hai; SDK txn
  attempt se webhook par exact-amount + ek hi awaiting attempt match
  se attach hota hai, ambiguity par confirm nahi.
- SECONDARY (gateway ke andar dusre apps, 2026-12-21 documents se verify):
  official PDF + Postman collection me sirf 3 API hain (transactions/create,
  check-payment-status, check-plan-details) aur `type` ka sirf `"any"`
  example hai — app-wise type enum documented nahi hai. Generic
  `upi://pay` intent (status API ka `query_url`) package-wise kholne par
  payer app "merchant not accepting payments" deta hai (owner phone test
  2026-12-21) — isliye generic intent buttons hataye gaye. Lekin status
  API ka asal response usi transaction ke app-specific provider links
  deta hai: `phonepe_query_url` (phonepe://native p2p checkout) aur
  `paytm_query_url` (paytmmp://cash_wallet + featuretype=money_transfer);
  hosted payment page bhi yahi use karta hai. NOVYX payment page par
  "Pay with other app" se yahi do buttons khulte hain, usi gateway
  transaction se jude — confirm webhook trigger + status API (exact
  amount + txn) se auto hota hai. Google Pay ke liye hosted page par bhi
  sirf QR share/scan hai, deep link nahi — NOVYX par bhi GPay = QR scan.
  BHIM/Navi/CRED/WhatsApp ke provider links gateway deta hi nahi.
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

## Final simplification (2026-12-21 owner order)
PhonePe provider link kaam kiya lekin usse turant auto-confirm nahi hua;
Pay Now (SDK) par turant verify + booking confirm hua. Owner order par
payment page par ab sirf branded summary + bada Pay Now button hai —
"Pay with other app" (PhonePe/Paytm), QR scan, Save/Share QR, Copy UPI ID
aur manual "Maine Payment Kar Diya" page se hata diye gaye. Backend
(webhook trigger, server status check, two-sided observer, admin verify,
jadupe-app-links endpoint) andar bane hue hain, delete nahi hue.
Auto-confirm poll tez kiya: payment page status + jadupe-verify har 3s,
return page har 2.5s, page par wapas aate hi turant verify. Admin sync
pehle se 3s visible poll par hai.
