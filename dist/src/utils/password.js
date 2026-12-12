"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isLegacyHash = void 0;
exports.hashPassword = hashPassword;
exports.verifyPassword = verifyPassword;
const bcryptjs_1 = __importDefault(require("bcryptjs"));
// Password hashing: WebCrypto PBKDF2-SHA256 (native, async) so logins fit the
// Cloudflare Workers Free CPU budget — bcryptjs cost-12 is ~250-400ms of pure
// JS and risks Error 1102 there. Existing bcrypt hashes (users seeded/created
// before this change, old OTP codes) still verify via the bcryptjs fallback.
// Format: pbkdf2$<iterations>$<salt b64>$<derived key b64>
// 100k iterations = Cloudflare Workers' PBKDF2 cap; OWASP-acceptable with
// SHA-256 and identical behavior on local/Netlify (Node >=19 has WebCrypto).
const ITERATIONS = 100000;
const KEY_BITS = 256;
const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
async function derive(password, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations }, key, KEY_BITS);
    return new Uint8Array(bits);
}
async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const dk = await derive(password, salt, ITERATIONS);
    return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(dk)}`;
}
async function verifyPassword(password, stored) {
    if (!stored)
        return false;
    if (stored.startsWith('pbkdf2$')) {
        const [, iterStr, saltB64, hashB64] = stored.split('$');
        const iterations = parseInt(iterStr, 10);
        if (!iterations || !saltB64 || !hashB64)
            return false;
        const expected = unb64(hashB64);
        const actual = await derive(password, unb64(saltB64), iterations);
        if (actual.length !== expected.length)
            return false;
        let diff = 0;
        for (let i = 0; i < actual.length; i++)
            diff |= actual[i] ^ expected[i];
        return diff === 0;
    }
    // Legacy bcrypt hash ($2a$/$2b$/$2y$) — verify only, never create new ones.
    return bcryptjs_1.default.compare(password, stored);
}
const isLegacyHash = (stored) => !!stored && !stored.startsWith('pbkdf2$');
exports.isLegacyHash = isLegacyHash;
