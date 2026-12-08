/**
 * End-to-end test of the client stack on the simulated ledger (no browser, no network):
 * keyring → session → proofs / vault files / folder proofs / shares / rotation / identity →
 * export archive → decrypted by the STANDALONE tool → verified by the standalone verifier.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vaultSignerAddress } from '../src/adapters/account/keys';
import { DemoAccount } from '../src/adapters/account/local';
import { MockIdentity } from '../src/adapters/identity/mock';
import { memoryKv } from '../src/adapters/kv';
import { SimulatedLedger } from '../src/adapters/ledger/simulated';
import { DeviceStorage } from '../src/adapters/storage/device';
import { randomBytes, toHex, utf8 } from '../src/core/bytes';
import { addEntry, deriveVaultKeys, emptyKeyring, generateVmk } from '../src/core/crypto/keyring';
import { generateRecoveryKey, parseRecoveryKey } from '../src/core/crypto/recovery';
import { verifyProofBundle } from '../src/core/proof/bundle';
import { decodeShare, grantIdOf } from '../src/core/share';
import { buildExport } from '../src/vault/export';
import { VaultSession } from '../src/vault/session';
// @ts-expect-error plain JS tool without type declarations
import * as decryptTool from '../tools/vaultmark-decrypt.mjs';
// @ts-expect-error plain JS tool without type declarations
import * as verifyTool from '../tools/vaultmark-verify.mjs';
import { makeSignedPdf } from './helpers/signedPdf';

let session: VaultSession;
let ledger: SimulatedLedger;
let recoveryKey: string;
let work: string;

beforeAll(async () => {
  const vmk = generateVmk();
  const rk = await generateRecoveryKey();
  recoveryKey = rk.formatted;
  const keyring = await addEntry(emptyKeyring(), vmk, { type: 'recovery-key', id: 'recovery' }, rk.secret);
  const account = new DemoAccount(await vaultSignerAddress(vmk));
  ledger = new SimulatedLedger(account.address, memoryKv());
  const storage = new DeviceStorage(memoryKv());
  session = new VaultSession(
    {
      ledger,
      account,
      storage,
      storageForRef: () => storage,
      identity: new MockIdentity(),
      keys: await deriveVaultKeys(vmk),
      keyring,
      appBaseUrl: 'https://vault.example/',
    },
    memoryKv(),
  );
  work = await mkdtemp(join(tmpdir(), 'vaultmark-test-'));
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

const file = (name: string, data: Uint8Array | string, type = 'application/octet-stream') =>
  new File([typeof data === 'string' ? utf8(data) : new Uint8Array(data)], name, { type });

describe('vault session (simulated ledger)', () => {
  it('proof-only: hashes locally, anchors, dedupes, verifies a local copy', async () => {
    const f = file('notes.txt', 'meeting notes 2026-12-07');
    const p = await session.prepare(f);
    expect(p.existing).toBeNull();
    const vf = await session.add(p, { mode: 'proof', tags: ['work'] });
    expect(vf.meta?.name).toBe('notes.txt');
    expect(vf.meta?.storage).toBeUndefined();
    expect((await session.prepare(f)).existing).not.toBeNull(); // deterministic salt → same commitment
    await expect(session.add(await session.prepare(f), { mode: 'proof' })).rejects.toThrow(/already/);
    expect(await session.matchesLocalCopy(vf, f)).toBe(true);
    expect(await session.matchesLocalCopy(vf, file('notes.txt', 'tampered'))).toBe(false);
    await expect(session.decrypt(vf)).rejects.toThrow(/proof-only/);
  });

  it('vault mode with a signed PDF: encrypts, inspects signature, decrypts with integrity check', async () => {
    const pdf = await makeSignedPdf({ cn: 'Erika Mustermann' });
    const p = await session.prepare(file('contract.pdf', pdf, 'application/pdf'));
    expect(p.pdf?.signatures[0]?.integrity).toBe('intact');
    const vf = await session.add(p, { mode: 'vault' });
    expect(vf.record.mode).toBe(1);
    expect(vf.record.flags & 0b11).toBe(0b11); // has signatures + intact (client-reported)
    expect(vf.meta?.pdf?.signers[0]?.cn).toBe('Erika Mustermann');
    const back = await session.decrypt(vf);
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(pdf);
  });

  it('proof bundle verifies against the ledger and rejects other files', async () => {
    const f = file('evidence.bin', randomBytes(5000));
    const vf = await session.add(await session.prepare(f), { mode: 'proof' });
    const bundle = session.proofBundle(vf);
    const good = await verifyProofBundle(bundle, { file: f, reader: ledger });
    expect(good.ok).toBe(true);
    const bad = await verifyProofBundle(bundle, { file: file('x', 'other'), reader: ledger });
    expect(bad.ok).toBe(false);
    expect(bad.checks.find((c) => c.id === 'file-hash')?.ok).toBe(false);
    // standalone verifier (offline part)
    const r = await verifyTool.verify(new Uint8Array(await f.arrayBuffer()), bundle);
    expect(r.ok).toBe(true);
  });

  it('share link: grant active → revoked; rotation re-encrypts and old key stops working', async () => {
    const data = randomBytes(3000);
    const vf = await session.add(await session.prepare(file('photo.jpg', data, 'image/jpeg')), { mode: 'vault' });
    const share = await session.share(vf, Math.floor(Date.now() / 1000) + 3600);
    const payload = decodeShare(share.url.split('#/s/')[1]!);
    expect(payload.n).toBe('photo.jpg');
    expect(grantIdOf(payload.t)).toBe(share.grantId);
    expect((await session.listShares())[0]?.active).toBe(true);

    await session.revokeShare(share.grantId);
    expect((await ledger.getGrant(share.grantId))?.revoked).toBe(true);
    expect((await session.listShares())[0]?.active).toBe(false);

    const rotated = await session.rotateKey(vf);
    expect(rotated.meta?.storage?.dek).not.toBe(payload.k);
    expect(rotated.record.timestamp).toBe(vf.record.timestamp); // proof time unchanged
    expect(new Uint8Array(await (await session.decrypt(rotated)).arrayBuffer())).toEqual(data);
    await expect(session.ctx.storage.get(payload.r)).rejects.toThrow(); // old device ciphertext removed
  });

  it('folder proof: one anchor for many files; check detects changed and new files', async () => {
    const files = [
      { path: 'a.txt', file: file('a.txt', 'alpha') },
      { path: 'sub/b.txt', file: file('b.txt', 'bravo') },
      { path: 'sub/c.txt', file: file('c.txt', 'charlie') },
    ];
    const vf = await session.addFolderProof('Steuer 2026', files);
    expect(vf.record.mode).toBe(2);
    expect(vf.meta?.batch?.count).toBe(3);

    const b = await session.proofBundleFor(vf, 'sub/b.txt');
    expect((await verifyProofBundle(b, { file: files[1]!.file, reader: ledger })).ok).toBe(true);

    const status = await session.checkFolder([
      files[0]!,
      { path: 'sub/b.txt', file: file('b.txt', 'bravo EDITED') },
      { path: 'new.txt', file: file('new.txt', 'new') },
      { path: 'notes.txt', file: file('notes.txt', 'meeting notes 2026-12-07') },
    ]);
    expect(status.map((s) => s.status)).toEqual(['in-folder-proof', 'changed', 'not-proven', 'proven']);
  });

  it('identity (mock): links a nullifier and stamps later anchors', async () => {
    expect(await session.identityStatus()).toBeNull();
    const r = await session.verifyIdentity(() => {});
    expect(await session.identityStatus()).toBe(r.nullifier);
    const vf = await session.add(await session.prepare(file('after-id.txt', 'x')), { mode: 'proof' });
    expect(vf.record.identity).toBe(r.nullifier);
    expect(vf.record.flags & 0b1000).toBe(0b1000);
  }, 20_000);

  it('export archive decrypts with the standalone tool and only the Recovery Key', async () => {
    const { blob, warnings } = await buildExport(session);
    expect(warnings).toEqual([]);
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(
      expect.arrayContaining(['vault/keyring.json', 'vault/anchors.json', 'tools/vaultmark-decrypt.mjs', 'README.md']),
    );
    const dir = join(work, 'export');
    for (const [name, data] of Object.entries(entries)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), data);
    }
    const out = join(work, 'decrypted');
    const results = await decryptTool.decryptExport(dir, out, await parseRecoveryKey(recoveryKey), () => {});
    const names = (await readdir(out)).join(' ');
    expect(names).toMatch(/contract\.pdf/);
    expect(names).toMatch(/photo\.jpg/);
    expect(names).toMatch(/folder-manifest\.json/);
    const pdfOut = (await readdir(out)).find((n) => n.endsWith('contract.pdf'))!;
    const pdfBytes = new Uint8Array(await readFile(join(out, pdfOut)));
    expect(toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', pdfBytes)))).toBe(
      results.find((r: { name: string }) => r.name === 'contract.pdf').fileHash,
    );
    await expect(decryptTool.decryptExport(dir, join(work, 'nope'), (await generateRecoveryKey()).secret, () => {})).rejects.toThrow(/does not open/);
  });
});
