/**
 * End-to-end against a REAL local chain: anvil + the Solidity contracts + EvmLedger + DevKeyAccount.
 * Opt-in (needs the Foundry binaries from contracts/node_modules):
 *
 *   npm run test:e2e
 *
 * Also runs the documented `cast call` verification command and the standalone verifier over
 * JSON-RPC, so the instructions shipped in every proof file are tested, not just written.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicClient, http } from 'viem';
import { foundry } from 'viem/chains';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveVaultSignerKey } from '../src/adapters/account/keys';
import { DevKeyAccount } from '../src/adapters/account/local';
import { MockIdentity } from '../src/adapters/identity/mock';
import { memoryKv } from '../src/adapters/kv';
import { EvmLedger } from '../src/adapters/ledger/evm';
import { DeviceStorage } from '../src/adapters/storage/device';
import { randomBytes, utf8 } from '../src/core/bytes';
import { addEntry, deriveVaultKeys, emptyKeyring, generateVmk, parseKeyring, serializeKeyring } from '../src/core/crypto/keyring';
import { generateRecoveryKey } from '../src/core/crypto/recovery';
import { verifyProofBundle } from '../src/core/proof/bundle';
import { VaultSession } from '../src/vault/session';
// @ts-expect-error plain JS tool without type declarations
import * as verifyTool from '../tools/firstheld-verify.mjs';

const RUN = process.env.FIRSTHELD_E2E === '1';
const PORT = 8611;
const RPC = `http://127.0.0.1:${PORT}`;
const contracts = join(__dirname, '..', '..', 'contracts');
// the contracts' npm-installed Foundry if present, otherwise the one on PATH (CI installs it directly)
const bin = (n: string) => {
  const local = join(contracts, 'node_modules', '.bin', n);
  return existsSync(local) ? local : n;
};
const ANVIL_KEY_0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

let anvil: ChildProcess | undefined;
let session: VaultSession;
let ledger: EvmLedger;

const file = (name: string, data: Uint8Array | string, type = 'application/octet-stream') =>
  new File([typeof data === 'string' ? utf8(data) : new Uint8Array(data)], name, { type });

describe.runIf(RUN)('EVM end-to-end (anvil)', () => {
  beforeAll(async () => {
    anvil = spawn(bin('anvil'), ['--port', String(PORT), '--silent'], { stdio: 'ignore' });
    const client = createPublicClient({ chain: foundry, transport: http(RPC) });
    for (let i = 0; i < 50; i++) {
      try {
        await client.getChainId();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    execFileSync(bin('forge'), ['script', 'script/Deploy.s.sol', '--rpc-url', RPC, '--broadcast', '--private-key', ANVIL_KEY_0], {
      cwd: contracts,
      stdio: 'ignore',
    });
    const d = JSON.parse(readFileSync(join(contracts, 'deployments', '31337.json'), 'utf8'));

    const vmk = generateVmk();
    const rk = await generateRecoveryKey();
    const keyring = await addEntry(emptyKeyring(), vmk, { type: 'recovery-key', id: 'recovery' }, rk.secret);
    const account = new DevKeyAccount(await deriveVaultSignerKey(vmk), foundry, RPC);
    ledger = new EvmLedger(client as never, d, { name: 'Local', testnet: true }, account);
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
        appBaseUrl: 'http://x/',
      },
      memoryKv(),
    );
  }, 120_000);

  afterAll(() => {
    anvil?.kill('SIGINT');
  });

  it('publishes and reads back the keyring', async () => {
    await ledger.setKeyring(serializeKeyring(session.ctx.keyring, { syncableOnly: true }));
    const back = await ledger.getKeyring(session.address);
    expect(parseKeyring(back!).entries[0]?.type).toBe('recovery-key');
  });

  it('anchors proof-only and vault files; metadata decrypts from chain events', async () => {
    const a = await session.add(await session.prepare(file('a.txt', 'alpha')), { mode: 'proof' });
    const b = await session.add(await session.prepare(file('b.bin', randomBytes(4000))), { mode: 'vault' });
    expect(a.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    const list = await session.listFiles(true);
    expect(list.map((f) => f.meta?.name).sort()).toEqual(['a.txt', 'b.bin']);
    expect(list.every((f) => f.record.owner.toLowerCase() === session.address.toLowerCase())).toBe(true);
    expect((await session.decrypt(b)).size).toBe(4000);
  });

  it('rotation updates metadata on chain (MetadataUpdated is picked up)', async () => {
    const vf = (await session.listFiles(true)).find((f) => f.meta?.name === 'b.bin')!;
    const rotated = await session.rotateKey(vf);
    expect(rotated.record.metadataBlock).toBeGreaterThan(vf.record.metadataBlock);
    expect(rotated.meta?.storage?.ref).not.toBe(vf.meta?.storage?.ref);
    expect((await session.decrypt(rotated)).size).toBe(4000);
  });

  it('grants: create, check, revoke', async () => {
    const vf = (await session.listFiles(true)).find((f) => f.meta?.name === 'b.bin')!;
    const s = await session.share(vf, (await ledger.now()) + 600);
    expect((await ledger.getGrant(s.grantId))?.revoked).toBe(false);
    await session.revokeShare(s.grantId);
    expect((await ledger.getGrant(s.grantId))?.revoked).toBe(true);
  });

  it('identity (mock verifier on 31337) stamps later anchors', async () => {
    const r = await session.verifyIdentity(() => {});
    expect(await ledger.nullifierOf(session.address)).toBe(r.nullifier);
    const vf = await session.add(await session.prepare(file('c.txt', 'after id')), { mode: 'proof' });
    expect(vf.record.identity).toBe(r.nullifier);
  }, 30_000);

  it('folder proof verifies via app, standalone tool and the documented cast command', async () => {
    const files = ['x', 'y', 'z'].map((n) => ({ path: `dir/${n}.txt`, file: file(`${n}.txt`, `content ${n}`) }));
    const vf = await session.addFolderProof('dir', files);
    const bundle = await session.proofBundleFor(vf, 'dir/y.txt');
    expect((await verifyProofBundle(bundle, { file: files[1]!.file, reader: ledger })).ok).toBe(true);

    const tool = await verifyTool.verify(utf8('content y'), bundle, RPC);
    expect(tool.ok).toBe(true);

    const single = (await session.listFiles(true)).find((f) => f.meta?.name === 'a.txt')!;
    for (const b of [bundle, session.proofBundle(single)]) {
      const step = b.howToVerify.find((s: string) => s.startsWith('2. cast call'))!;
      const args = parseShellArgs(step.slice('2. cast call '.length).replace(/<RPC for chain \d+>/, RPC));
      const out = execFileSync(bin('cast'), ['call', ...args], { encoding: 'utf8' });
      expect(out.trim().split('\n')[0]).toBe('true');
    }
  }, 60_000);
});

/** minimal shell-word splitter for the documented command (double quotes only) */
function parseShellArgs(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/"([^"]*)"|(\S+)/g)) out.push((m[1] ?? m[2]) as string);
  return out;
}
