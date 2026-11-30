/**
 * Cryptography of the ClinBridge transfer protocol v1 (docs/TRANSFER_PROTOCOL.md, section 2). Web Crypto only:
 * ECDH P-256, HKDF-SHA-256, AES-256-GCM, SHA-256. Nothing hand-rolled. Pure functions: no database, no network.
 * Never log what these functions take or return (keys, payloads).
 */

const te = new TextEncoder();
const td = new TextDecoder('utf-8', { fatal: true });
/** Copy into a fresh ArrayBuffer-backed view (satisfies Web Crypto's BufferSource typing). */
const buf = (u: Uint8Array): Uint8Array => new Uint8Array(u);

export const utf8 = (s: string): Uint8Array => te.encode(s);
/** Strict UTF-8 decode: invalid bytes throw instead of becoming U+FFFD. */
export const fromUtf8 = (b: Uint8Array): string => td.decode(b);

/* ---------- base64url (RFC 4648 section 5, no padding; readers accept padding) ---------- */

export function b64u(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class Base64Error extends Error {}

/** Decode base64url. Throws Base64Error on any character outside the URL-safe alphabet or a bad length. */
export function fromB64u(s: string): Uint8Array {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Base64Error('not base64url');
  const body = s.replace(/=+$/, '');
  if (s.length !== body.length && s.length % 4 !== 0) throw new Base64Error('bad padding');
  if (body.length % 4 === 1) throw new Base64Error('bad length');
  const bin = atob(body.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (body.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/* ---------- ECDH P-256 ---------- */

const EC = { name: 'ECDH', namedCurve: 'P-256' } as const;

export interface DeviceKeyPair {
  /** Uncompressed point, 65 bytes (0x04 || x || y). */
  publicRaw: Uint8Array;
  /** JWK of the private key. Stored only inside the encrypted transfer table, only until pairing completes. */
  privateJwk: JsonWebKey;
}

export async function generateDeviceKeyPair(): Promise<DeviceKeyPair> {
  const kp = (await crypto.subtle.generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return { publicRaw, privateJwk };
}

export function checkPublicKey(raw: Uint8Array): void {
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error('A public key must be an uncompressed P-256 point (65 bytes).');
}

export async function importPublicKey(raw: Uint8Array): Promise<CryptoKey> {
  checkPublicKey(raw);
  return crypto.subtle.importKey('raw', buf(raw), EC, true, []); // rejects a point that is not on the curve
}

export async function importPrivateJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveBits']);
}

/** A private key given as its 32-byte scalar plus the matching public point (test vectors carry keys this way). */
export function privateJwkFromRaw(d: Uint8Array, publicRaw: Uint8Array): JsonWebKey {
  checkPublicKey(publicRaw);
  if (d.length !== 32) throw new Error('A P-256 private key is 32 bytes.');
  return { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(publicRaw.slice(1, 33)), y: b64u(publicRaw.slice(33, 65)), ext: true };
}

/** Z = the 32-byte x coordinate of the shared point. */
export async function ecdhShared(privateJwk: JsonWebKey, peerPublicRaw: Uint8Array): Promise<Uint8Array> {
  const [priv, pub] = await Promise.all([importPrivateJwk(privateJwk), importPublicKey(peerPublicRaw)]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
}

/* ---------- HKDF, pair key, verification code, package key ---------- */

export async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, length = 32): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: buf(salt), info: buf(utf8(info)) }, base, length * 8));
}

/** Device ids sorted by plain string order (UTF-16 code units, the same as Dart's compareTo). */
export const sortIds = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

export const pairInfo = (dataset: string, idA: string, idB: string) => {
  const [lo, hi] = sortIds(idA, idB);
  return `clinbridge-transfer/v1/pair|${dataset}|${lo}|${hi}`;
};

export function derivePairKey(z: Uint8Array, pairingId: string, dataset: string, idA: string, idB: string): Promise<Uint8Array> {
  return hkdf(z, utf8(pairingId), pairInfo(dataset, idA, idB));
}

/** Six-digit verification code shown on both screens. */
export async function verificationCode(pairingId: string, a: { id: string; publicRaw: Uint8Array }, b: { id: string; publicRaw: Uint8Array }): Promise<string> {
  const [lo, hi] = a.id < b.id ? [a, b] : [b, a];
  const input = concat(utf8('clinbridge-transfer/v1/sas'), new Uint8Array([0]), lo.publicRaw, hi.publicRaw, utf8(pairingId));
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf(input)));
  const n = ((h[0]! << 24) >>> 0) + (h[1]! << 16) + (h[2]! << 8) + h[3]!;
  return String(n % 1_000_000).padStart(6, '0');
}

/** "015883" -> "015 883" */
export const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function derivePackageKey(pairKey: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  return hkdf(pairKey, salt, 'clinbridge-transfer/v1/data');
}

/* ---------- AES-256-GCM with the header as associated data ---------- */

export async function aesGcmSeal(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', buf(key), 'AES-GCM', false, ['encrypt']);
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(aad), tagLength: 128 }, k, buf(plaintext)));
}

export class OpenError extends Error {}

/** Throws OpenError when the key, IV, salt, header or ciphertext do not belong together. */
export async function aesGcmOpen(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', buf(key), 'AES-GCM', false, ['decrypt']);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(aad), tagLength: 128 }, k, buf(ct)));
  } catch {
    throw new OpenError('decryption failed');
  }
}
