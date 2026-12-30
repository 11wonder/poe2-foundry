import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';

export const COMPRESSED_PREFIX = 'z1:';

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >> 18) & 0x3f];
    out += BASE64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

function base64ToBytes(encoded: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  const clean = encoded.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[i]);
    const c1 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c2 = i + 2 < clean.length ? BASE64_CHARS.indexOf(clean[i + 2]) : 0;
    const c3 = i + 3 < clean.length ? BASE64_CHARS.indexOf(clean[i + 3]) : 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (pos < out.length) out[pos++] = (triple >> 16) & 0xff;
    if (pos < out.length) out[pos++] = (triple >> 8) & 0xff;
    if (pos < out.length) out[pos++] = triple & 0xff;
  }
  return out;
}

/**
 * Compress a serialized conversation JSON string using raw deflate + base64
 * with the `z1:` prefix.
 */
export function compressConversation(rawJson: string): string {
  if (rawJson.startsWith(COMPRESSED_PREFIX)) {
    return rawJson;
  }
  const input = strToU8(rawJson);
  const deflated = deflateSync(input, { level: 6 });
  return `${COMPRESSED_PREFIX}${bytesToBase64(deflated)}`;
}

/**
 * Decompress a `z1:` prefixed conversation payload back into UTF-8 JSON.
 * Plaintext JSON strings without the prefix are returned verbatim.
 */
export function decompressConversation(stored: string): string {
  if (!stored.startsWith(COMPRESSED_PREFIX)) {
    return stored;
  }
  const encoded = stored.slice(COMPRESSED_PREFIX.length);
  const compressed = base64ToBytes(encoded);
  const inflated = inflateSync(compressed);
  return strFromU8(inflated);
}

export function isCompressedConversation(stored: string): boolean {
  return stored.startsWith(COMPRESSED_PREFIX);
}
