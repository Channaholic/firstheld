/**
 * Passkeys (WebAuthn) with the PRF extension.
 *
 * One passkey does two jobs:
 *   1. signs smart-account operations (P-256, verified on-chain via the 0x100 precompile);
 *   2. yields a PRF output → HKDF → key-encryption key for the vault keyring.
 *
 * userHandle (≤ 64 bytes, fixed before the key exists) layouts:
 *   [0x01][recoveryOwner address (20)][random (11)]  the account's FIRST passkey
 *   [0x02][account address (20)][random (11)]        a passkey ADDED later (e.g. after recovery)
 * A fresh device recovers the P-256 public key from one assertion (2 candidates). For 0x01 it
 * computes the counterfactual account address from [recoveryOwner, publicKey]; the candidate
 * whose account has a keyring in KeyringRegistry wins. For 0x02 the candidate that is an owner
 * of the named account wins. No squattable registry, no backend.
 */
import { p256 } from '@noble/curves/nist.js';
import { createWebAuthnCredential } from 'viem/account-abstraction';
import { type Bytes, bytes, concat, fromB64u, fromHex, type Hex, randomBytes, toB64u, toHex } from '../../core/bytes';
import { sha256 } from '../../core/crypto/kdf';
import { prfInput } from '../../core/crypto/keyring';

export interface StoredCredential {
  /** base64url credential id */
  id: string;
  /** 0x + 64-byte uncompressed point without 0x04 prefix (x‖y), viem's WebAuthn format */
  publicKey: Hex;
  rpId: string;
  /** first passkey: the Recovery-Key-derived owner (owner index 0) the account was created with */
  recoveryOwner?: Hex;
  /** added passkey: the account it was added to and its owner index (indexes are never reused) */
  account?: Hex;
  ownerIndex?: number;
  label?: string;
}

export type UserHandle = { kind: 'first'; recoveryOwner: Hex } | { kind: 'added'; account: Hex };

export interface PasskeyAssertion {
  credentialId: string;
  userHandle?: Bytes;
  prf?: Bytes;
  signature: Bytes;
  authenticatorData: Bytes;
  clientDataJSON: Bytes;
}

export function webauthnAvailable(): boolean {
  return typeof window !== 'undefined' && 'PublicKeyCredential' in window && !!navigator.credentials;
}

export function encodeUserHandle(h: UserHandle): Bytes {
  const addr = h.kind === 'first' ? h.recoveryOwner : h.account;
  return concat(new Uint8Array([h.kind === 'first' ? 1 : 2]), fromHex(addr), randomBytes(11));
}

export function decodeUserHandle(h: Uint8Array | undefined): UserHandle | null {
  if (!h || h.length < 21) return null;
  const addr = toHex(h.subarray(1, 21)) as Hex;
  if (h[0] === 1) return { kind: 'first', recoveryOwner: addr };
  if (h[0] === 2) return { kind: 'added', account: addr };
  return null;
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };

function prfFrom(cred: { getClientExtensionResults(): unknown }): Bytes | undefined {
  const ext = cred.getClientExtensionResults() as PrfResults;
  const first = ext.prf?.results?.first;
  if (!first) return undefined;
  return bytes(first instanceof ArrayBuffer ? new Uint8Array(first) : new Uint8Array((first as ArrayBufferView).buffer));
}

export async function createPasskey(opts: {
  rpId: string;
  rpName: string;
  userName: string;
  handle: UserHandle;
}): Promise<{ credential: StoredCredential; prf?: Bytes }> {
  const first = await prfInput();
  const created = await createWebAuthnCredential({
    name: opts.userName,
    user: { id: encodeUserHandle(opts.handle), name: opts.userName, displayName: opts.userName },
    rp: { id: opts.rpId, name: opts.rpName },
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    extensions: { prf: { eval: { first } } },
  });
  const credential: StoredCredential = {
    id: created.id,
    publicKey: created.publicKey as Hex,
    rpId: opts.rpId,
    ...(opts.handle.kind === 'first' ? { recoveryOwner: opts.handle.recoveryOwner } : { account: opts.handle.account }),
  };
  // Some authenticators only evaluate PRF on get(), not on create().
  let prf = prfFrom(created.raw);
  if (!prf) prf = (await getAssertion({ rpId: opts.rpId, credentialId: created.id })).prf;
  return { credential, ...(prf ? { prf } : {}) };
}

export async function getAssertion(opts: { rpId: string; credentialId?: string; challenge?: Uint8Array }): Promise<PasskeyAssertion> {
  const first = await prfInput();
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: bytes(opts.challenge ?? randomBytes(32)),
      rpId: opts.rpId,
      userVerification: 'required',
      allowCredentials: opts.credentialId ? [{ type: 'public-key', id: fromB64u(opts.credentialId) }] : [],
      extensions: { prf: { eval: { first } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Passkey prompt was cancelled');
  const r = cred.response as AuthenticatorAssertionResponse;
  const prf = prfFrom(cred);
  return {
    credentialId: toB64u(new Uint8Array(cred.rawId)),
    ...(r.userHandle ? { userHandle: new Uint8Array(r.userHandle) } : {}),
    ...(prf ? { prf } : {}),
    signature: new Uint8Array(r.signature),
    authenticatorData: new Uint8Array(r.authenticatorData),
    clientDataJSON: new Uint8Array(r.clientDataJSON),
  };
}

/** ECDSA public-key recovery for P-256: returns both candidates as viem-format x‖y hex. */
export async function recoverPublicKeyCandidates(a: PasskeyAssertion): Promise<Hex[]> {
  const digest = await sha256(concat(a.authenticatorData, await sha256(a.clientDataJSON)));
  const sig = p256.Signature.fromBytes(a.signature, 'der');
  const out: Hex[] = [];
  for (const bit of [0, 1]) {
    try {
      const point = sig.addRecoveryBit(bit).recoverPublicKey(digest);
      out.push(toHex(point.toBytes(false).subarray(1)) as Hex);
    } catch {
      /* invalid candidate */
    }
  }
  return out;
}
