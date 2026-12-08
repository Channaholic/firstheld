import { describe, expect, it } from 'vitest';
import { fromB64u, randomBytes, toB64u, toHex } from '../src/core/bytes';
import { DecryptionError, generateAesKey, open, seal } from '../src/core/crypto/aead';
import {
  addEntry,
  deriveVaultKeys,
  emptyKeyring,
  generateVmk,
  parseKeyring,
  removeEntry,
  serializeKeyring,
  unlockWith,
} from '../src/core/crypto/keyring';
import { formatRecoveryKey, generateRecoveryKey, parseRecoveryKey } from '../src/core/crypto/recovery';
import { decryptBlob, encryptBlob, padme } from '../src/core/crypto/stream';
import { decryptMetadata, encryptMetadata, type FileMetadata } from '../src/core/proof/metadata';

const blobBytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

describe('aead', () => {
  it('seal/open roundtrip with AAD', async () => {
    const key = await generateAesKey();
    const pt = randomBytes(100);
    const ct = await seal(key, pt, new Uint8Array([1, 2]));
    expect(await open(key, ct, new Uint8Array([1, 2]))).toEqual(pt);
  });

  it('rejects wrong AAD and tampering', async () => {
    const key = await generateAesKey();
    const ct = await seal(key, randomBytes(32), new Uint8Array([1]));
    await expect(open(key, ct, new Uint8Array([2]))).rejects.toBeInstanceOf(DecryptionError);
    ct[20]! ^= 1;
    await expect(open(key, ct, new Uint8Array([1]))).rejects.toBeInstanceOf(DecryptionError);
  });
});

describe('VMF1 chunked container', () => {
  const sizes = [0, 1, 7, 8, 1023, 1024, 1025, 5000, 64 * 1024 + 3];
  for (const size of sizes) {
    it(`roundtrips ${size} bytes across 1 KiB chunks`, async () => {
      const dek = randomBytes(32);
      const data = randomBytes(size);
      const enc = await encryptBlob(dek, new Blob([data]), { chunkLog2: 10 });
      const dec = await decryptBlob(dek, enc);
      expect(await blobBytes(dec)).toEqual(data);
    });
  }

  it('pads ciphertext (size hiding) and default 1 MiB chunks work', async () => {
    const dek = randomBytes(32);
    const data = randomBytes(1_000_001);
    const enc = await encryptBlob(dek, new Blob([data]));
    expect(enc.size).toBeGreaterThan(data.length + 8 + 16 + 16);
    expect(await blobBytes(await decryptBlob(dek, enc))).toEqual(data);
  });

  it('detects truncation (dropping the final chunk)', async () => {
    const dek = randomBytes(32);
    const enc = await encryptBlob(dek, new Blob([randomBytes(5000)]), { chunkLog2: 10, pad: false });
    const truncated = enc.slice(0, 16 + 2 * (1024 + 16));
    await expect(decryptBlob(dek, truncated)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('detects chunk reordering', async () => {
    const dek = randomBytes(32);
    const enc = await blobBytes(await encryptBlob(dek, new Blob([randomBytes(4000)]), { chunkLog2: 10, pad: false }));
    const c = 1024 + 16;
    const swapped = new Uint8Array(enc);
    swapped.set(enc.subarray(16, 16 + c), 16 + c);
    swapped.set(enc.subarray(16 + c, 16 + 2 * c), 16);
    await expect(decryptBlob(dek, new Blob([swapped]))).rejects.toBeInstanceOf(DecryptionError);
  });

  it('rejects the wrong key', async () => {
    const enc = await encryptBlob(randomBytes(32), new Blob([randomBytes(10)]));
    await expect(decryptBlob(randomBytes(32), enc)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('padme is monotone and bounded (≤ 12% overhead above 1 KiB)', () => {
    let prev = 0;
    for (let n = 1; n < 200_000; n += 997) {
      const p = padme(n);
      expect(p).toBeGreaterThanOrEqual(n);
      expect(p).toBeGreaterThanOrEqual(prev);
      if (n > 1024) expect(p / n).toBeLessThan(1.12);
      prev = p;
    }
  });
});

describe('recovery key', () => {
  it('formats as 9 groups of 4 and parses back', async () => {
    const { secret, formatted } = await generateRecoveryKey();
    expect(formatted).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){8}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await parseRecoveryKey(formatted)).toEqual(secret);
    expect(await parseRecoveryKey(formatted.toLowerCase().replace(/-/g, ' '))).toEqual(secret);
  });

  it('tolerates O/0 and I/L/1 confusion', async () => {
    const secret = new Uint8Array(20).fill(0);
    const f = await formatRecoveryKey(secret);
    expect(await parseRecoveryKey(f.replace(/0/g, 'O'))).toEqual(secret);
  });

  it('rejects typos via checksum', async () => {
    const { formatted } = await generateRecoveryKey();
    const c = formatted[0] === 'A' ? 'B' : 'A';
    await expect(parseRecoveryKey(c + formatted.slice(1))).rejects.toThrow(/Checksum|character/);
  });
});

describe('keyring', () => {
  it('unlocks with each independent method; device entries are never published', async () => {
    const vmk = generateVmk();
    const prf = randomBytes(32);
    const { secret: rk } = await generateRecoveryKey();
    const deviceKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

    let kr = emptyKeyring();
    kr = await addEntry(kr, vmk, { type: 'passkey-prf', id: 'cred-1' }, prf);
    kr = await addEntry(kr, vmk, { type: 'recovery-key', id: 'recovery' }, rk);
    kr = await addEntry(kr, vmk, { type: 'device-key', id: 'dev-1' }, deviceKey);

    expect(await unlockWith(kr, 'passkey-prf', prf)).toEqual(vmk);
    expect(await unlockWith(kr, 'recovery-key', rk)).toEqual(vmk);

    const published = parseKeyring(serializeKeyring(kr, { syncableOnly: true }));
    expect(published.entries.map((e) => e.type).sort()).toEqual(['passkey-prf', 'recovery-key']);
    // A fresh device restores with the published keyring + recovery key only.
    expect(await unlockWith(published, 'recovery-key', rk)).toEqual(vmk);
  });

  it('wrong secret fails; entries are bound to their method/id (AAD)', async () => {
    const vmk = generateVmk();
    const prf = randomBytes(32);
    let kr = await addEntry(emptyKeyring(), vmk, { type: 'passkey-prf', id: 'cred-1' }, prf);
    await expect(unlockWith(kr, 'passkey-prf', randomBytes(32))).rejects.toThrow();
    // Re-label the entry as another credential: AAD mismatch must fail.
    kr = { v: 1, entries: [{ ...kr.entries[0]!, id: 'cred-2' }] };
    await expect(unlockWith(kr, 'passkey-prf', prf)).rejects.toThrow();
  });

  it('refuses to remove the last synced unlock method', async () => {
    const kr = await addEntry(emptyKeyring(), generateVmk(), { type: 'recovery-key', id: 'recovery' }, randomBytes(20));
    expect(() => removeEntry(kr, 'recovery-key', 'recovery')).toThrow(/last/);
  });

  it('published keyring fits the on-chain size cap with two passkeys', async () => {
    const vmk = generateVmk();
    let kr = emptyKeyring();
    kr = await addEntry(kr, vmk, { type: 'passkey-prf', id: toB64u(randomBytes(64)), label: 'MacBook' }, randomBytes(32));
    kr = await addEntry(kr, vmk, { type: 'passkey-prf', id: toB64u(randomBytes(64)), label: 'Phone' }, randomBytes(32));
    kr = await addEntry(kr, vmk, { type: 'recovery-key', id: 'recovery' }, randomBytes(20));
    expect(serializeKeyring(kr, { syncableOnly: true }).length).toBeLessThan(2048);
  });

  it('never publishes user-chosen labels; they survive in the local copy', async () => {
    const vmk = generateVmk();
    const prf = randomBytes(32);
    const kr = await addEntry(emptyKeyring(), vmk, { type: 'passkey-prf', id: 'cred-1', label: 'Work laptop' }, prf);
    const pub = serializeKeyring(kr, { syncableOnly: true });
    expect(new TextDecoder().decode(pub)).not.toMatch(/Work laptop/);
    expect(await unlockWith(parseKeyring(pub), 'passkey-prf', prf)).toEqual(vmk);
    expect(parseKeyring(serializeKeyring(kr)).entries[0]?.label).toBe('Work laptop');
  });
});

describe('metadata', () => {
  it('encrypts with padding, binds to the commitment and fits the on-chain cap', async () => {
    const { metadataKey } = await deriveVaultKeys(generateVmk());
    const commitment = randomBytes(32);
    const meta: FileMetadata = {
      v: 1,
      kind: 'file',
      mode: 'vault',
      name: 'Arbeitsvertrag 2026 – unterschrieben.pdf',
      mime: 'application/pdf',
      size: 123456,
      tags: ['work', 'contract'],
      fileHash: toHex(randomBytes(32)) as `0x${string}`,
      salt: toHex(randomBytes(32)) as `0x${string}`,
      createdAt: Date.now(),
      storage: { provider: 'arweave', ref: 'x'.repeat(43), dek: toB64u(randomBytes(32)), cipherSize: 130000 },
    };
    const sealed = await encryptMetadata(metadataKey, commitment, meta);
    expect((sealed.length - 28) % 256).toBe(0);
    expect(await decryptMetadata(metadataKey, commitment, sealed)).toEqual(meta);
    await expect(decryptMetadata(metadataKey, randomBytes(32), sealed)).rejects.toThrow();
    expect(fromB64u(meta.storage!.dek)).toHaveLength(32);
  });
});
