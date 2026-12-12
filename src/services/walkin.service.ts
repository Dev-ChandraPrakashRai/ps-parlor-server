import crypto from 'crypto';
// Walk-in QR code: printed QR at the parlor carries ?walkin=<code>.
// Only a booking made with the current code may use Pay at Counter
// (anti fake-booking); online users must pay UPI. Regenerating the
// code in admin instantly invalidates every old QR/link.
const ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L confusion
export function generateWalkinCode(len=10){
  const bytes=crypto.randomBytes(len);
  return Array.from(bytes,b=>ALPHABET[b%ALPHABET.length]).join('');
}
export async function ensureWalkinCode(parlor:any){
  if(parlor&&!parlor.walkinCode){ parlor.walkinCode=generateWalkinCode(); await parlor.save(); }
  return parlor?.walkinCode||null;
}
export function isValidWalkinCode(parlor:any,code?:string){
  const expected=String(parlor?.walkinCode||'');
  const given=String(code||'').trim().toUpperCase();
  if(!expected||!given||expected.length!==given.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(given));
}
