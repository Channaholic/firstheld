/**
 * Portable proof bundle (JSON) and its verification. A bundle + the original file is all a
 * third party needs; the verification steps are reproducible with sha256sum and `cast call`.
 */
import type { AnchorRecord } from '../../adapters/types';
import { fromHex, type Hex, toHex } from '../bytes';
import type { PdfSummary } from '../pdf/signatures';
import { computeCommitment, merkleRootFromProof } from './commitment';
import { sha256Blob } from './hash';

export const STATEMENT =
  'This proof shows that the account below committed to a file with exactly this SHA-256 hash ' +
  'no later than the recorded time. It does not prove who wrote the file, that its content is ' +
  'true, or that any third party issued it. PDF signature information, if present, was checked ' +
  'by the owner’s software and is not part of the public record.';

export interface ProofBundle {
  type: 'vaultmark-proof';
  version: 1;
  statement: string;
  network: { chainId: number; name: string; proofRegistry: Hex };
  owner: Hex;
  file: { sha256: Hex; name?: string; size?: number; mime?: string };
  salt: Hex;
  /** the file's own commitment (a Merkle leaf for batch proofs) */
  commitment: Hex;
  anchor: {
    commitment: Hex;
    mode: number;
    flags: number;
    timestamp: number;
    blockNumber: number;
    identity: Hex;
    txHash?: Hex;
  };
  batch?: { root: Hex; proof: Hex[] };
  pdf?: PdfSummary;
  howToVerify: string[];
}

export function verificationSteps(b: Omit<ProofBundle, 'howToVerify' | 'statement' | 'type' | 'version'>): string[] {
  const steps = [
    `1. sha256sum <your file>   # must print ${b.file.sha256.slice(2)}`,
    b.batch
      ? `2. cast call ${b.network.proofRegistry} "verifyInBatch(address,bytes32,bytes32,bytes32[])(bool,bytes32,(address,uint64,uint8,uint8,uint64,uint64,bytes32))" ${b.owner} ${b.salt} ${b.file.sha256} "[${b.batch.proof.join(',')}]" --rpc-url <RPC for chain ${b.network.chainId}>`
      : `2. cast call ${b.network.proofRegistry} "verify(address,bytes32,bytes32)(bool,(address,uint64,uint8,uint8,uint64,uint64,bytes32))" ${b.owner} ${b.salt} ${b.file.sha256} --rpc-url <RPC for chain ${b.network.chainId}>`,
    '3. The first value must be true; the tuple holds (owner, unix timestamp, mode, flags, block, metadata block, identity nullifier).',
    '   Without Foundry: commitment = SHA-256("VAULTMARK-v1" || owner(20 bytes) || salt(32) || fileHash(32)); look it up with getAnchor(commitment).',
  ];
  if (b.network.chainId === 0)
    steps.unshift('NOTE: created in demo mode — this proof exists only in the creator’s browser and cannot be verified by others.');
  return steps;
}

export type CheckId = 'file-hash' | 'commitment' | 'batch' | 'network' | 'ledger' | 'owner' | 'time';

export interface Check {
  id: CheckId;
  label: string;
  ok: boolean | null; // null = skipped
  detail?: string;
}

export interface VerificationReport {
  ok: boolean;
  checks: Check[];
  ledgerRecord?: AnchorRecord | null;
}

export interface AnchorReader {
  info: { chainId: number; proofRegistry: Hex };
  getAnchor(commitment: Hex): Promise<AnchorRecord | null>;
}

export async function verifyProofBundle(bundle: ProofBundle, opts: { file?: Blob; reader?: AnchorReader }) {
  const checks: Check[] = [];
  if (bundle?.type !== 'vaultmark-proof' || bundle.version !== 1) throw new Error('Not a Vaultmark proof file');

  if (opts.file) {
    const h = toHex(await sha256Blob(opts.file));
    checks.push({
      id: 'file-hash',
      label: 'File matches the proof',
      ok: h === bundle.file.sha256.toLowerCase(),
      detail: h === bundle.file.sha256.toLowerCase() ? `SHA-256 ${h}` : `File hash ${h} ≠ proof ${bundle.file.sha256}`,
    });
  } else {
    checks.push({ id: 'file-hash', label: 'File matches the proof', ok: null, detail: 'No file provided' });
  }

  const leaf = toHex(await computeCommitment(bundle.owner, fromHex(bundle.salt), fromHex(bundle.file.sha256))) as Hex;
  checks.push({
    id: 'commitment',
    label: 'Proof data is consistent (account, salt and fingerprint)',
    ok: leaf === bundle.commitment.toLowerCase(),
  });

  let anchored = leaf;
  if (bundle.batch) {
    const root = toHex(merkleRootFromProof(fromHex(leaf), bundle.batch.proof.map(fromHex))) as Hex;
    const ok = root === bundle.batch.root.toLowerCase() && root === bundle.anchor.commitment.toLowerCase();
    checks.push({ id: 'batch', label: 'File is included in the folder proof', ok });
    anchored = root;
  }

  let ledgerRecord: AnchorRecord | null | undefined;
  if (opts.reader) {
    const sameNet =
      opts.reader.info.chainId === bundle.network.chainId &&
      opts.reader.info.proofRegistry.toLowerCase() === bundle.network.proofRegistry.toLowerCase();
    checks.push({
      id: 'network',
      label: `Checked on ${bundle.network.name}`,
      ok: sameNet,
      ...(sameNet ? {} : { detail: 'This app is connected to a different network/registry than the proof' }),
    });
    if (sameNet) {
      ledgerRecord = await opts.reader.getAnchor(anchored);
      checks.push({ id: 'ledger', label: 'Proof is recorded on the public ledger', ok: !!ledgerRecord });
      if (ledgerRecord) {
        checks.push({
          id: 'owner',
          label: 'Recorded by the stated account',
          ok: ledgerRecord.owner.toLowerCase() === bundle.owner.toLowerCase(),
        });
        checks.push({
          id: 'time',
          label: 'Recorded no later than',
          ok: true,
          detail: new Date(ledgerRecord.timestamp * 1000).toISOString(),
        });
      }
    }
  } else {
    checks.push({ id: 'ledger', label: 'Proof is recorded on the public ledger', ok: null, detail: 'No ledger connection' });
  }

  const required = checks.filter((c) => c.ok !== null);
  return { ok: required.length > 0 && required.every((c) => c.ok), checks, ledgerRecord } satisfies VerificationReport;
}
