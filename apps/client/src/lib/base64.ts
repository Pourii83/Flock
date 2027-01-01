// Base64 and UTF-8 for the encryption code; nothing of React Native in here, so tests can run it in Node.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? '=' : B64[c & 63]!;
  }
  return out;
}

// Character code -> 6-bit value, so decoding does not scan the alphabet for every character.
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_LOOKUP[B64.charCodeAt(i)] = i;

export function fromBase64(text: string) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array((end * 3) >> 2);
  let o = 0;
  for (let i = 0; i < end; i += 4) {
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    const c2 = i + 2 < end ? text.charCodeAt(i + 2) : 61;
    const c3 = i + 3 < end ? text.charCodeAt(i + 3) : 61;
    const a = c0 < 128 ? B64_LOOKUP[c0]! : -1;
    const b = c1 < 128 ? B64_LOOKUP[c1]! : -1;
    const c = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2]! : -1;
    const d = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3]! : -1;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('bad base64');
    out[o++] = (a << 2) | (b >> 4);
    if (o < out.length) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (o < out.length) out[o++] = ((c & 3) << 6) | d;
  }
  return out;
}

export const utf8 = { encode: (s: string) => new TextEncoder().encode(s), decode: (b: Uint8Array) => new TextDecoder().decode(b) };
