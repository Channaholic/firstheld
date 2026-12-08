/**
 * HKDF-SHA256 (RFC 5869) via Web Crypto, plus the purpose labels of the key hierarchy.
 *
 *   Vault Master Key (VMK, 32 random bytes, never leaves the device unwrapped)
 *     ├─ HKDF "metadata"      → AES key for per-anchor encrypted metadata (filenames, DEKs, ...)
 *     ├─ HKDF "salt"          → HMAC key: deterministic per-file commitment salts
 *     ├─ HKDF "local-cache"   → AES key for the on-device IndexedDB cache
 *     └─ HKDF "storage-signer"→ secp256k1 key used only to sign storage uploads (optional)
 *   Per file: random Data Encryption Key (DEK). Content keys are derived from the DEK, so a
 *   share link that carries one DEK opens exactly one file.
 */
import { type Bytes, bytes, utf8 } from '../bytes';

export const LABEL = {
  metadata: 'vaultmark/v1/metadata',
  salt: 'vaultmark/v1/salt',
  localCache: 'vaultmark/v1/local-cache',
  storageSigner: 'vaultmark/v1/storage-signer',
  content: 'vaultmark/v1/content',
  kek: (method: string) => `vaultmark/v1/kek/${method}`,
} as const;

const HKDF_SALT = utf8('vaultmark-hkdf-salt-v1');

async function hkdfBase(ikm: Uint8Array) {
  return crypto.subtle.importKey('raw', bytes(ikm), 'HKDF', false, ['deriveBits', 'deriveKey']);
}

export async function hkdfBytes(ikm: Uint8Array, info: string, length = 32, salt: Uint8Array = HKDF_SALT): Promise<Bytes> {
  const base = await hkdfBase(ikm);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bytes(salt), info: utf8(info) }, base, length * 8);
  return new Uint8Array(bits);
}

export async function hkdfAesKey(ikm: Uint8Array, info: string, salt: Uint8Array = HKDF_SALT): Promise<CryptoKey> {
  const base = await hkdfBase(ikm);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: bytes(salt), info: utf8(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function hkdfHmacKey(ikm: Uint8Array, info: string): Promise<CryptoKey> {
  const base = await hkdfBase(ikm);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: utf8(info) },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
}

export async function hmac(key: CryptoKey, data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(data)));
}

export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(data)));
}
