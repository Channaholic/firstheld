/**
 * Keyring: the Vault Master Key (VMK) wrapped independently under each unlock method.
 *
 *   KEK_m   = HKDF(secret_m, salt_m, "firstheld/v1/kek/<method>")
 *   wrapped = AES-256-GCM(KEK_m, VMK, aad = "firstheld/v1/keyring/<method>/<id>")
 *
 * Unlock methods
 *   - passkey-prf : secret = WebAuthn PRF output of a passkey (synced by the platform)
 *   - recovery-key: secret = 160-bit app-generated Recovery Key (printed Recovery Kit)
 *   - device-key  : a non-extractable AES key kept in this browser's IndexedDB
 *                   (fallback for authenticators without PRF; never synced)
 *
 * The identity document (passport / ID card) is deliberately NOT an unlock method: an expired
 * or replaced document must never lock anyone out of their files.
 */
import { type Bytes, fromB64u, fromUtf8, randomBytes, toB64u, utf8 } from '../bytes';
import { open, seal } from './aead';
import { hkdfAesKey, hkdfHmacKey, LABEL, sha256 } from './kdf';

export type UnlockMethod = 'passkey-prf' | 'recovery-key' | 'device-key';

export interface KeyringEntry {
  type: UnlockMethod;
  /** passkey: credential id (base64url); recovery: "recovery"; device: random id */
  id: string;
  /** HKDF salt (base64url); unused for device-key */
  salt: string;
  /** iv||ciphertext (base64url) */
  wrapped: string;
  createdAt: number;
  label?: string;
}

export interface Keyring {
  v: 1;
  entries: KeyringEntry[];
}

export const VMK_BYTES = 32;

export const emptyKeyring = (): Keyring => ({ v: 1, entries: [] });

export function generateVmk(): Bytes {
  return randomBytes(VMK_BYTES);
}

/** Fixed PRF evaluation input, so any device can request the same PRF output for a passkey. */
export function prfInput(): Promise<Bytes> {
  return sha256(utf8('firstheld/v1/prf-input'));
}

const aad = (type: UnlockMethod, id: string) => utf8(`firstheld/v1/keyring/${type}/${id}`);

export function kekFromSecret(type: UnlockMethod, secret: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  return hkdfAesKey(secret, LABEL.kek(type), salt);
}

export async function addEntry(
  keyring: Keyring,
  vmk: Uint8Array,
  method: { type: UnlockMethod; id: string; label?: string },
  kekOrSecret: CryptoKey | Uint8Array,
): Promise<Keyring> {
  const salt = randomBytes(32);
  const kek = kekOrSecret instanceof Uint8Array ? await kekFromSecret(method.type, kekOrSecret, salt) : kekOrSecret;
  const wrapped = await seal(kek, vmk, aad(method.type, method.id));
  const entry: KeyringEntry = {
    type: method.type,
    id: method.id,
    salt: toB64u(salt),
    wrapped: toB64u(wrapped),
    createdAt: Date.now(),
    ...(method.label ? { label: method.label } : {}),
  };
  const others = keyring.entries.filter((e) => !(e.type === method.type && e.id === method.id));
  return { v: 1, entries: [...others, entry] };
}

export function removeEntry(keyring: Keyring, type: UnlockMethod, id: string): Keyring {
  const entries = keyring.entries.filter((e) => !(e.type === type && e.id === id));
  if (!entries.some((e) => e.type === 'recovery-key' || e.type === 'passkey-prf')) {
    throw new Error('Refusing to remove the last synced unlock method');
  }
  return { v: 1, entries };
}

export async function unwrapEntry(entry: KeyringEntry, kekOrSecret: CryptoKey | Uint8Array): Promise<Bytes> {
  const kek = kekOrSecret instanceof Uint8Array ? await kekFromSecret(entry.type, kekOrSecret, fromB64u(entry.salt)) : kekOrSecret;
  const vmk = await open(kek, fromB64u(entry.wrapped), aad(entry.type, entry.id));
  if (vmk.length !== VMK_BYTES) throw new Error('Corrupt keyring entry');
  return vmk;
}

/** Try every entry of a given type (e.g. any recovery entry) with the same secret. */
export async function unlockWith(keyring: Keyring, type: UnlockMethod, secret: Uint8Array, id?: string): Promise<Bytes> {
  const candidates = keyring.entries.filter((e) => e.type === type && (id === undefined || e.id === id));
  for (const e of candidates) {
    try {
      return await unwrapEntry(e, secret);
    } catch {
      /* try next */
    }
  }
  throw new Error(candidates.length ? 'This key does not unlock the vault' : `No ${type} unlock method in keyring`);
}

/**
 * Bytes for the public KeyringRegistry (syncableOnly) or a local copy. The public form never
 * contains device-bound entries or user-chosen labels (e.g. "Work laptop").
 */
export function serializeKeyring(keyring: Keyring, opts: { syncableOnly?: boolean } = {}): Bytes {
  const entries = opts.syncableOnly ? keyring.entries.filter((e) => e.type !== 'device-key').map(({ label: _label, ...e }) => e) : keyring.entries;
  return utf8(JSON.stringify({ v: 1, entries }));
}

export function parseKeyring(data: Uint8Array): Keyring {
  const k = JSON.parse(fromUtf8(data)) as Keyring;
  if (k?.v !== 1 || !Array.isArray(k.entries)) throw new Error('Unsupported keyring format');
  for (const e of k.entries) {
    if (!['passkey-prf', 'recovery-key', 'device-key'].includes(e.type) || typeof e.wrapped !== 'string') {
      throw new Error('Malformed keyring entry');
    }
  }
  return k;
}

export function mergeKeyrings(a: Keyring, b: Keyring): Keyring {
  const map = new Map<string, KeyringEntry>();
  for (const e of [...a.entries, ...b.entries]) map.set(`${e.type}/${e.id}`, e);
  return { v: 1, entries: [...map.values()] };
}

// ------------------------------------------------------------------ derived keys

export interface VaultKeys {
  metadataKey: CryptoKey;
  saltKey: CryptoKey;
  cacheKey: CryptoKey;
  /** Raw VMK, held in memory only while unlocked (needed to add unlock methods). */
  vmk: Bytes;
}

export async function deriveVaultKeys(vmk: Bytes): Promise<VaultKeys> {
  const [metadataKey, saltKey, cacheKey] = await Promise.all([
    hkdfAesKey(vmk, LABEL.metadata),
    hkdfHmacKey(vmk, LABEL.salt),
    hkdfAesKey(vmk, LABEL.localCache),
  ]);
  return { metadataKey, saltKey, cacheKey, vmk };
}
