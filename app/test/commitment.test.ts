import { describe, expect, it } from 'vitest';
import { fromHex, randomBytes, toHex, utf8 } from '../src/core/bytes';
import { sha256 } from '../src/core/crypto/kdf';
import { deriveVaultKeys, generateVmk } from '../src/core/crypto/keyring';
import { buildMerkleTree, computeCommitment, deriveSalt, hashPair, merkleRootFromProof } from '../src/core/proof/commitment';
import { sha256Blob } from '../src/core/proof/hash';

describe('commitment', () => {
  it('matches the Solidity test vector (contracts/test/ProofRegistry.t.sol)', async () => {
    const fileHash = await sha256(utf8('hello'));
    expect(toHex(fileHash)).toBe('0x2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    const c = await computeCommitment('0x1111111111111111111111111111111111111111', new Uint8Array(32).fill(0x22), fileHash);
    expect(toHex(c)).toBe('0xdac4fbb275e4ca04d135200314ee8a7642030ab6f3ff59b199020cb79a8b2758');
  });

  it('binds the owner address', async () => {
    const s = randomBytes(32);
    const h = randomBytes(32);
    const a = await computeCommitment(`0x${'11'.repeat(20)}`, s, h);
    const b = await computeCommitment(`0x${'12'.repeat(20)}`, s, h);
    expect(a).not.toEqual(b);
  });

  it('deterministic salts are stable per vault and differ across vaults', async () => {
    const h = randomBytes(32);
    const k1 = await deriveVaultKeys(generateVmk());
    const k2 = await deriveVaultKeys(generateVmk());
    expect(await deriveSalt(k1.saltKey, h)).toEqual(await deriveSalt(k1.saltKey, h));
    expect(await deriveSalt(k1.saltKey, h)).not.toEqual(await deriveSalt(k2.saltKey, h));
  });

  it('streaming file hash equals one-shot hash', async () => {
    const data = randomBytes(300_000);
    expect(await sha256Blob(new Blob([data]))).toEqual(await sha256(data));
  });
});

describe('merkle', () => {
  it('matches the Solidity 3-leaf construction (odd leaf promoted)', () => {
    const l = [randomBytes(32), randomBytes(32), randomBytes(32)];
    const t = buildMerkleTree(l);
    expect(t.root).toEqual(hashPair(hashPair(l[0]!, l[1]!), l[2]!));
    expect(t.proofs[0]).toEqual([l[1], l[2]]);
    expect(t.proofs[2]).toEqual([hashPair(l[0]!, l[1]!)]);
  });

  for (const n of [1, 2, 5, 8, 13, 100]) {
    it(`every proof reconstructs the root (n=${n})`, () => {
      const leaves = Array.from({ length: n }, () => randomBytes(32));
      const t = buildMerkleTree(leaves);
      for (const [i, leaf] of leaves.entries()) expect(merkleRootFromProof(leaf, t.proofs[i]!)).toEqual(t.root);
      expect(merkleRootFromProof(randomBytes(32), t.proofs[0]!)).not.toEqual(t.root);
    });
  }

  it('hashPair is order-independent', () => {
    const a = fromHex(`0x${'aa'.repeat(32)}`);
    const b = fromHex(`0x${'01'.repeat(32)}`);
    expect(hashPair(a, b)).toEqual(hashPair(b, a));
  });
});
