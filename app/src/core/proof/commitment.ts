/**
 * Commitment scheme (must match contracts/src/ProofRegistry.sol):
 *   commitment = SHA-256("VAULTMARK-v1" || owner (20 bytes) || salt (32) || fileHash (32))
 * Batch (folder) proofs anchor a Merkle root over commitments; inner node =
 *   SHA-256(min(a,b) || max(a,b)), odd node promoted unchanged.
 */
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { type Bytes, concat, fromHex, type Hex, toHex, utf8 } from '../bytes';
import { hmac, sha256 } from '../crypto/kdf';

export const DOMAIN = utf8('VAULTMARK-v1');
export const ZERO_SALT = new Uint8Array(32) as Bytes;

export function addressBytes(owner: string): Bytes {
  const b = fromHex(owner);
  if (b.length !== 20) throw new Error('owner must be a 20-byte address');
  return b;
}

export function computeCommitment(owner: string, salt: Uint8Array, fileHash: Uint8Array): Promise<Bytes> {
  if (salt.length !== 32 || fileHash.length !== 32) throw new Error('salt and fileHash must be 32 bytes');
  return sha256(concat(DOMAIN, addressBytes(owner), salt, fileHash));
}

/**
 * Deterministic per-file salt: HMAC(saltKey, fileHash). Re-proving the same file yields the same
 * commitment (dedupe + "find my proof from the file alone"), while outsiders learn nothing.
 */
export function deriveSalt(saltKey: CryptoKey, fileHash: Uint8Array): Promise<Bytes> {
  return hmac(saltKey, concat(utf8('commitment-salt'), fileHash));
}

// ------------------------------------------------------------------ Merkle

function cmp(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

export function hashPair(a: Uint8Array, b: Uint8Array): Bytes {
  const [x, y] = cmp(a, b) < 0 ? [a, b] : [b, a];
  return nobleSha256(concat(x, y)) as Bytes;
}

export interface MerkleTree {
  root: Bytes;
  /** proofs[i] = sibling path for leaves[i] */
  proofs: Bytes[][];
}

export function buildMerkleTree(leaves: Uint8Array[]): MerkleTree {
  if (leaves.length === 0) throw new Error('empty tree');
  const proofs: Bytes[][] = leaves.map(() => []);
  // positions[i] = index of leaf i's ancestor in the current level
  let positions = leaves.map((_, i) => i);
  let level: Uint8Array[] = leaves;
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? hashPair(level[i]!, level[i + 1]!) : level[i]!);
    }
    positions = positions.map((p, leaf) => {
      const sib = p ^ 1;
      if (sib < level.length) proofs[leaf]!.push(level[sib]! as Bytes);
      return p >> 1;
    });
    level = next;
  }
  return { root: level[0]! as Bytes, proofs };
}

export function merkleRootFromProof(leaf: Uint8Array, proof: Uint8Array[]): Bytes {
  let node = leaf as Bytes;
  for (const sib of proof) node = hashPair(node, sib);
  return node;
}

export const hexProof = (p: Uint8Array[]): Hex[] => p.map((x) => toHex(x) as Hex);
