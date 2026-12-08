/**
 * One-click full export (anti-lock-in). The archive works without Vaultmark:
 *   vault/keyring.json      wrapped master key (open with Recovery Key)
 *   vault/anchors.json      every anchor + its encrypted metadata
 *   vault/blobs/*.vmf       ciphertext of vault-mode files and folder manifests
 *   proofs/*.proof.json     plain-text proof bundles (contain file names!)
 *   tools/*.mjs             dependency-free decrypt + verify scripts (Node ≥ 20)
 *   README.md               instructions
 */
import { strToU8, zip } from 'fflate';
import decryptTool from '../../tools/vaultmark-decrypt.mjs?raw';
import verifyTool from '../../tools/vaultmark-verify.mjs?raw';
import { toB64u } from '../core/bytes';
import { serializeKeyring } from '../core/crypto/keyring';
import type { VaultSession } from './session';

const safeName = (s: string) => s.replace(/[^\w.\- ]/g, '_').slice(0, 80);

export async function buildExport(session: VaultSession, onProgress?: (msg: string) => void): Promise<{ blob: Blob; warnings: string[] }> {
  const files: Record<string, Uint8Array> = {};
  const warnings: string[] = [];
  const info = session.ctx.ledger.info;
  const list = await session.listFiles(true);

  files['vault/keyring.json'] = serializeKeyring(session.ctx.keyring, { syncableOnly: true });
  const anchors = [];
  for (const [i, vf] of list.entries()) {
    onProgress?.(`Collecting ${i + 1}/${list.length}`);
    const ev = await session.ctx.ledger.getAnchorEvent(vf.record);
    anchors.push({ commitment: vf.commitment, record: vf.record, txHash: ev?.txHash, encryptedMetadata: ev ? toB64u(ev.encryptedMetadata) : null });
    if (!vf.meta) {
      warnings.push(`Metadata of ${vf.commitment} could not be decrypted`);
      continue;
    }
    try {
      if (vf.meta.storage) {
        const ref = vf.meta.storage.ref;
        files[`vault/blobs/${vf.commitment}.vmf`] = new Uint8Array(await (await session.ctx.storageForRef(ref).get(ref)).arrayBuffer());
      }
      if (vf.meta.batch?.manifestRef) {
        const ref = vf.meta.batch.manifestRef;
        files[`vault/blobs/${vf.commitment}.manifest.vmf`] = new Uint8Array(await (await session.ctx.storageForRef(ref).get(ref)).arrayBuffer());
      }
      if (vf.meta.kind === 'file') {
        files[`proofs/${vf.commitment.slice(2, 10)}-${safeName(vf.meta.name)}.proof.json`] = strToU8(
          JSON.stringify(session.proofBundle(vf), null, 2),
        );
      } else {
        const m = await session.manifest(vf);
        for (const e of m.entries) {
          const b = await session.proofBundleFor(vf, e.path);
          files[`proofs/${vf.commitment.slice(2, 10)}-${safeName(m.folder)}/${safeName(e.path)}.proof.json`] = strToU8(JSON.stringify(b, null, 2));
        }
      }
    } catch (e) {
      warnings.push(`${vf.meta.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  files['vault/anchors.json'] = strToU8(JSON.stringify(anchors, null, 2));
  files['vault/manifest.json'] = strToU8(
    JSON.stringify(
      {
        format: 'vaultmark-export',
        version: 1,
        exportedAt: new Date().toISOString(),
        owner: session.address,
        network: info.name,
        chainId: info.chainId,
        proofRegistry: info.proofRegistry,
        count: list.length,
      },
      null,
      2,
    ),
  );
  files['tools/vaultmark-decrypt.mjs'] = strToU8(decryptTool);
  files['tools/vaultmark-verify.mjs'] = strToU8(verifyTool);
  files['README.md'] = strToU8(readme(session.address, info.name, info.chainId, info.proofRegistry));

  onProgress?.('Compressing');
  const zipped = await new Promise<Uint8Array>((resolve, reject) => zip(files, { level: 6 }, (err, data) => (err ? reject(err) : resolve(data))));
  return { blob: new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), warnings };
}

function readme(owner: string, network: string, chainId: number, registry: string) {
  return `# Vaultmark export

Owner (Vault ID): ${owner}
Network: ${network} (chain id ${chainId})
Proof registry: ${registry}

## Decrypt everything without Vaultmark
Requires Node.js 20 or newer and your Recovery Key (from your Recovery Kit).

    node tools/vaultmark-decrypt.mjs . decrypted

Every decrypted file is checked against the SHA-256 hash recorded in its proof.

## Verify a proof independently

    node tools/vaultmark-verify.mjs <original file> proofs/<name>.proof.json --rpc <RPC URL for chain ${chainId}>

Each proof file also lists the equivalent \`sha256sum\` and \`cast call\` commands.

## What a proof means
A proof shows that this account committed to a file with exactly this SHA-256 hash no later
than the recorded time. It does not prove authorship, truthfulness, or third-party issuance.

## Security
The \`proofs/\` folder contains file names and hashes in plain text. Everything in \`vault/\`
is encrypted. Store this archive like you would store the documents themselves.
`;
}
