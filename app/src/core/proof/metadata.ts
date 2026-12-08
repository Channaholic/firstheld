/**
 * Per-anchor metadata. Always encrypted client-side (AES-256-GCM, metadata key derived from the
 * VMK, AAD = commitment) and padded to a multiple of 256 bytes before it is emitted on-chain,
 * so observers see neither filenames nor exact metadata length.
 */
import { fromUtf8, type Hex, utf8 } from '../bytes';
import { open, seal } from '../crypto/aead';
import type { PdfSummary } from '../pdf/signatures';

export const METADATA_PAD = 256;
export const MAX_METADATA_BYTES = 4096; // ProofRegistry.MAX_METADATA

export interface StoragePointer {
  provider: 'device' | 'arweave' | 'ipfs';
  ref: string;
  /** per-file Data Encryption Key, base64url — only ever stored inside encrypted metadata */
  dek: string;
  cipherSize: number;
}

export interface FileMetadata {
  v: 1;
  kind: 'file' | 'batch';
  mode: 'proof' | 'vault';
  name: string;
  mime: string;
  size: number;
  lastModified?: number;
  tags: string[];
  note?: string;
  fileHash: Hex;
  salt: Hex;
  publicProof?: boolean;
  createdAt: number;
  storage?: StoragePointer;
  pdf?: PdfSummary;
  batch?: { count: number; manifestRef?: string; manifestDek?: string };
}

export async function encryptMetadata(key: CryptoKey, commitment: Uint8Array, meta: FileMetadata) {
  const json = JSON.stringify(meta);
  const raw = utf8(json);
  // Trailing whitespace is valid JSON, so padding needs no length field.
  const padded = Math.ceil((raw.length + 1) / METADATA_PAD) * METADATA_PAD;
  const buf = new Uint8Array(padded).fill(0x20);
  buf.set(raw);
  const sealed = await seal(key, buf, commitment);
  if (sealed.length > MAX_METADATA_BYTES) {
    throw new Error(`Metadata too large (${sealed.length} bytes). Shorten the name, tags or note.`);
  }
  return sealed;
}

export async function decryptMetadata(key: CryptoKey, commitment: Uint8Array, sealed: Uint8Array): Promise<FileMetadata> {
  const meta = JSON.parse(fromUtf8(await open(key, sealed, commitment))) as FileMetadata;
  if (meta.v !== 1) throw new Error('Unsupported metadata version');
  return meta;
}

/** Client-reported flag bits stored with the anchor (NOT verified on-chain). */
export const FLAGS = {
  pdfHasSignatures: 1 << 0,
  pdfSignaturesIntact: 1 << 1,
  publicProof: 1 << 2,
  identityVerified: 1 << 3,
} as const;

export function flagsFor(meta: Pick<FileMetadata, 'pdf' | 'publicProof'>, identityLinked: boolean): number {
  let f = 0;
  if (meta.pdf && meta.pdf.signatureCount > 0) f |= FLAGS.pdfHasSignatures;
  if (meta.pdf && meta.pdf.signatureCount > 0 && meta.pdf.allIntact) f |= FLAGS.pdfSignaturesIntact;
  if (meta.publicProof) f |= FLAGS.publicProof;
  if (identityLinked) f |= FLAGS.identityVerified;
  return f;
}
