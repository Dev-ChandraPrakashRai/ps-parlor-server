"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateWalkinCode = generateWalkinCode;
exports.ensureWalkinCode = ensureWalkinCode;
exports.isValidWalkinCode = isValidWalkinCode;
const crypto_1 = __importDefault(require("crypto"));
// Walk-in QR code: printed QR at the parlor carries ?walkin=<code>.
// Only a booking made with the current code may use Pay at Counter
// (anti fake-booking); online users must pay UPI. Regenerating the
// code in admin instantly invalidates every old QR/link.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L confusion
function generateWalkinCode(len = 10) {
    const bytes = crypto_1.default.randomBytes(len);
    return Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('');
}
async function ensureWalkinCode(parlor) {
    if (parlor && !parlor.walkinCode) {
        parlor.walkinCode = generateWalkinCode();
        await parlor.save();
    }
    return parlor?.walkinCode || null;
}
function isValidWalkinCode(parlor, code) {
    const expected = String(parlor?.walkinCode || '');
    const given = String(code || '').trim().toUpperCase();
    if (!expected || !given || expected.length !== given.length)
        return false;
    return crypto_1.default.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}
