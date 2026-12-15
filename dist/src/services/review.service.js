"use strict";
// Google review system (legitimate flow only).
// Customer khud Google par star deta hai — hum sirf sahi review page tak
// le jate hain. Koi auto-submit, koi review gating nahi: har star (1-5)
// par wahi Google review page khulta hai. Optional private feedback alag
// se admin ko jata hai, saaf label ke sath, Google review se alag.
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateReviewUrl = validateReviewUrl;
exports.sanitizeFeedback = sanitizeFeedback;
// Admin jo link dale wo khali ho sakta hai (link abhi nahi mila) ya ek
// sahi https URL hona chahiye. Search wala lamba link bhi chalega lekin
// admin UI short review link (g.page / maps) dalne ko bolta hai.
function validateReviewUrl(input) {
    const s = String(input ?? '').trim();
    if (!s)
        return '';
    if (s.length > 600)
        throw Object.assign(new Error('Review link bahut lamba hai'), { status: 400, code: 'INVALID_REVIEW_URL' });
    let u;
    try {
        u = new URL(s);
    }
    catch {
        throw Object.assign(new Error('Review link sahi URL nahi hai — https:// se shuru hona chahiye'), { status: 400, code: 'INVALID_REVIEW_URL' });
    }
    if (u.protocol !== 'https:')
        throw Object.assign(new Error('Review link https:// wala hona chahiye'), { status: 400, code: 'INVALID_REVIEW_URL' });
    return u.toString();
}
// Private feedback (Google review NAHI): stars 1-5, message cap, naam/phone
// optional. Admin alert me saaf label jata hai.
function sanitizeFeedback(input) {
    const stars = Math.floor(+input?.stars || 0);
    if (stars < 1 || stars > 5)
        throw Object.assign(new Error('Star 1 se 5 ke beech chuno'), { status: 400, code: 'INVALID_STARS' });
    const message = String(input?.message || '').trim().slice(0, 1000);
    const name = String(input?.name || '').trim().slice(0, 80);
    const phone = String(input?.phone || '').replace(/[^\d+]/g, '').slice(0, 15);
    return { stars, message, name, phone };
}
