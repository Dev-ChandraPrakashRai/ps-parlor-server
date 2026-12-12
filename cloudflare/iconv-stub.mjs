// Minimal iconv-lite stub: app only uses UTF-8 JSON bodies
export function encodingExists() { return true; }
export function decode(buf) { return new TextDecoder().decode(buf); }
export function encode(str) { return new TextEncoder().encode(str); }
export function getDecoder() {
  const td = new TextDecoder();
  return { write(chunk) { return td.decode(chunk, { stream: true }); }, end() { return td.decode(); } };
}
export function getEncoder() {
  const te = new TextEncoder();
  return { write(str) { return Buffer.from(te.encode(str)); }, end() { return Buffer.alloc(0); } };
}
export default { encodingExists, decode, encode, getDecoder, getEncoder };
