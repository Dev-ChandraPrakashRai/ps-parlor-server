import bcrypt from 'bcryptjs';

// Password hashing: WebCrypto PBKDF2-SHA256 (native, async) so logins fit the
// Cloudflare Workers Free CPU budget — bcryptjs cost-12 is ~250-400ms of pure
// JS and risks Error 1102 there. Existing bcrypt hashes (users seeded/created
// before this change, old OTP codes) still verify via the bcryptjs fallback.
// Format: pbkdf2$<iterations>$<salt b64>$<derived key b64>
// 100k iterations = Cloudflare Workers' PBKDF2 cap; OWASP-acceptable with
// SHA-256 and identical behavior on local/Netlify (Node >=19 has WebCrypto).
const ITERATIONS = 100000;
const KEY_BITS = 256;

const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf as any).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, KEY_BITS);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const dk = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(dk)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith('pbkdf2$')) {
    const [, iterStr, saltB64, hashB64] = stored.split('$');
    const iterations = parseInt(iterStr, 10);
    if (!iterations || !saltB64 || !hashB64) return false;
    const expected = unb64(hashB64);
    const actual = await derive(password, unb64(saltB64), iterations);
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  }
  // Legacy bcrypt hash ($2a$/$2b$/$2y$) — verify only, never create new ones.
  return bcrypt.compare(password, stored);
}

export const isLegacyHash = (stored: string) => !!stored && !stored.startsWith('pbkdf2$');
