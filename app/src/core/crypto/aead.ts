/**
 * AES-256-GCM via the Web Crypto API.
 *
 * Web Crypto's AES-GCM is one-shot (no streaming), so large files are split into chunks by
 * `stream.ts`. Single messages use the "sealed" layout:  iv (12 bytes) || ciphertext || tag (16).
 * IVs are random; every key here encrypts far fewer than 2^32 messages, the NIST limit for
 * random 96-bit IVs.
 */
import { type Bytes, bytes, concat, randomBytes } from '../bytes';

export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;

type Usage = 'encrypt' | 'decrypt';

export function importAesKey(raw: Uint8Array, extractable = false, usages: Usage[] = ['encrypt', 'decrypt']) {
  if (raw.byteLength !== KEY_BYTES) throw new Error('AES-256 key must be 32 bytes');
  return crypto.subtle.importKey('raw', bytes(raw), { name: 'AES-GCM' }, extractable, usages);
}

export async function exportAesKey(key: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key));
}

export function generateAesKey(extractable = true): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}

export async function encryptRaw(key: CryptoKey, iv: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array) {
  const params: AesGcmParams = { name: 'AES-GCM', iv: bytes(iv), tagLength: 128 };
  if (aad) params.additionalData = bytes(aad);
  return new Uint8Array(await crypto.subtle.encrypt(params, key, bytes(plaintext)));
}

export async function decryptRaw(key: CryptoKey, iv: Uint8Array, ciphertext: Uint8Array, aad?: Uint8Array) {
  const params: AesGcmParams = { name: 'AES-GCM', iv: bytes(iv), tagLength: 128 };
  if (aad) params.additionalData = bytes(aad);
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, bytes(ciphertext)));
  } catch {
    throw new DecryptionError();
  }
}

/** iv || ciphertext||tag */
export async function seal(key: CryptoKey, plaintext: Uint8Array, aad?: Uint8Array): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  return concat(iv, await encryptRaw(key, iv, plaintext, aad));
}

export function open(key: CryptoKey, sealed: Uint8Array, aad?: Uint8Array): Promise<Bytes> {
  if (sealed.byteLength < IV_BYTES + TAG_BYTES) throw new DecryptionError('ciphertext too short');
  return decryptRaw(key, sealed.subarray(0, IV_BYTES), sealed.subarray(IV_BYTES), aad);
}

export class DecryptionError extends Error {
  constructor(msg = 'Decryption failed: wrong key or the data was modified') {
    super(msg);
    this.name = 'DecryptionError';
  }
}
