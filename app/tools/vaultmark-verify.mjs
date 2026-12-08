#!/usr/bin/env node
// Vaultmark independent proof verifier — no dependencies, Node.js >= 20.
//
//   node tools/vaultmark-verify.mjs <file> <proof.json> --rpc <https://...>
//
// Recomputes SHA-256(file), the commitment and (for folder proofs) the Merkle root, then reads
// ProofRegistry.getAnchor(commitment) over plain JSON-RPC. Nothing else is trusted.
// Licence: Apache-2.0
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const subtle = globalThis.crypto.subtle;
const hex = (h) => new Uint8Array(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const toHex = (b) => `0x${Buffer.from(b).toString('hex')}`;
const sha256 = async (b) => new Uint8Array(await subtle.digest('SHA-256', b));
const GET_ANCHOR = '0x7feb51d9'; // getAnchor(bytes32)

export async function commitment(owner, salt, fileHash) {
  return sha256(Buffer.concat([Buffer.from('VAULTMARK-v1'), hex(owner), hex(salt), hex(fileHash)]));
}

export async function merkleRoot(leaf, proof) {
  let node = leaf;
  for (const s of proof.map(hex)) {
    const [a, b] = Buffer.compare(Buffer.from(node), Buffer.from(s)) < 0 ? [node, s] : [s, node];
    node = await sha256(Buffer.concat([a, b]));
  }
  return node;
}

export async function getAnchor(rpc, registry, c) {
  const res = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: registry, data: GET_ANCHOR + c.slice(2) }, 'latest'] }),
  });
  const { result, error } = await res.json();
  if (error) throw new Error(error.message);
  const w = (i) => result.slice(2 + i * 64, 2 + (i + 1) * 64);
  return {
    owner: `0x${w(0).slice(24)}`,
    timestamp: Number(BigInt(`0x${w(1)}`)),
    mode: Number(BigInt(`0x${w(2)}`)),
    flags: Number(BigInt(`0x${w(3)}`)),
    blockNumber: Number(BigInt(`0x${w(4)}`)),
    identity: `0x${w(6)}`,
  };
}

export async function verify(fileBytes, bundle, rpc) {
  const fileHash = toHex(await sha256(fileBytes));
  const checks = [['file hash matches proof', fileHash === bundle.file.sha256.toLowerCase()]];
  const leaf = await commitment(bundle.owner, bundle.salt, fileHash);
  let anchored = toHex(leaf);
  if (bundle.batch) {
    anchored = toHex(await merkleRoot(leaf, bundle.batch.proof));
    checks.push(['file is inside the folder proof', anchored === bundle.batch.root.toLowerCase()]);
  } else {
    checks.push(['commitment recomputes', anchored === bundle.commitment.toLowerCase()]);
  }
  let record = null;
  if (rpc) {
    record = await getAnchor(rpc, bundle.network.proofRegistry, anchored);
    checks.push(['recorded on the ledger by the stated owner', record.owner.toLowerCase() === bundle.owner.toLowerCase()]);
  }
  return { ok: checks.every(([, ok]) => ok), checks, record };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const rpcIdx = args.indexOf('--rpc');
  const rpc = rpcIdx >= 0 ? args[rpcIdx + 1] : undefined;
  const [file, proof] = args.filter((_, i) => i !== rpcIdx && i !== rpcIdx + 1);
  if (!file || !proof) {
    console.error('usage: node vaultmark-verify.mjs <file> <proof.json> --rpc <url>');
    process.exit(2);
  }
  const r = await verify(await readFile(file), JSON.parse(await readFile(proof, 'utf8')), rpc);
  for (const [label, ok] of r.checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (r.record) console.log(`recorded at ${new Date(r.record.timestamp * 1000).toISOString()} (block ${r.record.blockNumber}) by ${r.record.owner}`);
  if (!rpc) console.log('(no --rpc given: on-ledger check skipped)');
  process.exit(r.ok ? 0 : 1);
}
