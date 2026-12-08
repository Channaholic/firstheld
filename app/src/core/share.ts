/**
 * Share links. Everything needed to open ONE file travels in the URL fragment (#...), which
 * browsers never send to any server. The on-chain grant (AccessGrants) provides expiry and
 * revocation status that the Vaultmark viewer enforces cooperatively — see AccessGrants.sol.
 */
import { keccak256 } from 'viem';
import { fromB64u, fromUtf8, type Hex, randomBytes, toB64u, utf8 } from './bytes';

export interface SharePayload {
  v: 1;
  /** chain id of the ledger holding the grant */
  net: number;
  /** grantor = file owner */
  o: Hex;
  /** anchor commitment */
  c: Hex;
  /** storage ref of the ciphertext */
  r: string;
  /** DEK (base64url) */
  k: string;
  /** link token (base64url); grantId = keccak256(token) */
  t: string;
  n: string;
  m: string;
  /** plaintext SHA-256 for end-to-end integrity */
  h: Hex;
}

export function newLinkToken(): { token: string; grantId: Hex } {
  const raw = randomBytes(32);
  return { token: toB64u(raw), grantId: keccak256(raw) as Hex };
}

export const grantIdOf = (token: string): Hex => keccak256(fromB64u(token)) as Hex;

export function encodeShare(p: SharePayload): string {
  return toB64u(utf8(JSON.stringify(p)));
}

export function decodeShare(fragment: string): SharePayload {
  const p = JSON.parse(fromUtf8(fromB64u(fragment))) as SharePayload;
  if (p.v !== 1 || !p.k || !p.t || !p.r || !p.o) throw new Error('This share link is incomplete or damaged');
  return p;
}

export function shareUrl(base: string, p: SharePayload): string {
  return `${base}#/s/${encodeShare(p)}`;
}
