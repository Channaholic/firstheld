#!/usr/bin/env node
// Local development chain: starts anvil (if nothing listens on 8545), deploys the contracts with
// anvil's well-known dev key, and writes app/.env.local for VITE_NETWORK=local.
//
//   node scripts/dev-local.mjs          (keep it running; then `npm run dev` in app/)
//
// The dev key below is anvil's public default account #0. Never use it anywhere else.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const contracts = join(root, 'contracts');
const bin = (n) => join(contracts, 'node_modules', '.bin', n);
const RPC = process.env.LOCAL_RPC_URL ?? 'http://127.0.0.1:8545';
const ANVIL_KEY_0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

async function chainId() {
  try {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) });
    return parseInt((await r.json()).result, 16);
  } catch {
    return null;
  }
}

let anvil = null;
if ((await chainId()) === null) {
  const port = new URL(RPC).port || '8545';
  anvil = spawn(bin('anvil'), ['--port', port, '--silent'], { stdio: 'inherit' });
  for (let i = 0; i < 50 && (await chainId()) === null; i++) await new Promise((r) => setTimeout(r, 200));
}
const id = await chainId();
if (id !== 31337) {
  console.error(`Expected a local anvil chain (31337) at ${RPC}, found ${id}. Refusing to deploy with the dev key.`);
  process.exit(1);
}

const r = spawnSync(bin('forge'), ['script', 'script/Deploy.s.sol', '--rpc-url', RPC, '--broadcast', '--private-key', ANVIL_KEY_0], {
  cwd: contracts,
  stdio: ['ignore', 'pipe', 'inherit'],
  encoding: 'utf8',
});
if (r.status !== 0) {
  console.error(r.stdout);
  process.exit(r.status ?? 1);
}
const d = JSON.parse(readFileSync(join(contracts, 'deployments', '31337.json'), 'utf8'));
const env = `# written by scripts/dev-local.mjs — local anvil chain
VITE_NETWORK=local
VITE_RPC_URL=${RPC}
VITE_PROOF_REGISTRY=${d.proofRegistry}
VITE_ACCESS_GRANTS=${d.accessGrants}
VITE_KEYRING_REGISTRY=${d.keyringRegistry}
VITE_IDENTITY_REGISTRY=${d.identityRegistry}
VITE_IDENTITY=mock
`;
writeFileSync(join(root, 'app', '.env.local'), env);
console.log(`Deployed to ${RPC}:\n${JSON.stringify(d, null, 2)}\nWrote app/.env.local. Now run: cd app && npm run dev`);

if (anvil) {
  console.log('anvil is running — press Ctrl+C to stop (the chain resets when it stops).');
  process.on('SIGINT', () => anvil.kill('SIGINT'));
  anvil.on('exit', () => process.exit(0));
}
