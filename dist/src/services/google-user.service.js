"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeEmail = void 0;
exports.findOrCreateEmailUser = findOrCreateEmailUser;
const crypto_1 = __importDefault(require("crypto"));
const models_1 = require("../models");
const password_1 = require("../utils/password");
// Returning-user continuity: the same Google account / email must always
// resolve to the SAME user document, so bookings, payments and history
// (all keyed by userId) continue seamlessly across logins.
const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
exports.normalizeEmail = normalizeEmail;
// Placeholder phone for email/Google-only accounts (User.phone is required+unique).
async function placeholderPhone(email) {
    const base = '9' + Array.from(crypto_1.default.createHash('md5').update(email).digest()).map(b => String(b % 10)).join('').slice(0, 9);
    let phone = base, n = 0;
    while (await models_1.User.findOne({ phone })) {
        n++;
        phone = base.slice(0, 9) + String(n % 10);
    }
    return phone;
}
async function findOrCreateEmailUser(rawEmail, name, age, avatar, googleId) {
    const email = (0, exports.normalizeEmail)(rawEmail);
    // 1) Stable Google subject id wins (survives email changes on Google side).
    let u = googleId ? await models_1.User.findOne({ googleId }) : null;
    // 2) Normalized email; legacy rows may hold mixed-case email, so fall back
    //    to a case-insensitive match before ever creating a duplicate.
    if (!u)
        u = await models_1.User.findOne({ email });
    if (!u)
        u = await models_1.User.findOne({ email: new RegExp('^' + email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') });
    if (!u) {
        u = await models_1.User.create({ name: name || email.split('@')[0], phone: await placeholderPhone(email), email, googleId: googleId || undefined, age: age || undefined, avatar, passwordHash: await (0, password_1.hashPassword)(crypto_1.default.randomBytes(16).toString('hex')), role: 'customer' });
        return u;
    }
    // Returning user: link googleId, normalize stored email, fill only missing
    // fields. Never overwrite phone/phoneSet or a customized profile name.
    let dirty = false;
    if (googleId && !u.googleId) {
        u.googleId = googleId;
        dirty = true;
    }
    if (u.email !== email && !googleId) { /* keep stored email on OTP path */ }
    else if (u.email !== email) {
        u.email = email;
        dirty = true;
    }
    if (age && !u.age) {
        u.age = age;
        dirty = true;
    }
    if (avatar && !u.avatar) {
        u.avatar = avatar;
        dirty = true;
    }
    if (dirty)
        await u.save();
    return u;
}
