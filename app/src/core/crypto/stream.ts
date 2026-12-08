/**
 * Chunked AES-256-GCM file container "VMF1" (online authenticated encryption, STREAM-style).
 *
 * Header (16 bytes, also used as AAD of every chunk):
 *   "VMF1" | version u8 = 1 | chunkSizeLog2 u8 | noncePrefix (7 bytes) | reserved (3 bytes = 0)
 * Chunks:   AES-GCM(contentKey, iv = noncePrefix || counter u32be || lastFlag u8, chunk, aad = header)
 * Plaintext stream: originalLength u64be || file bytes || zero padding (Padmé) — the padding
 * hides the exact file size from anyone who can see the ciphertext (storage, gateways).
 *
 * The counter in the IV rejects reordering; the last-chunk flag rejects truncation and
 * extension. contentKey = HKDF(DEK, "vaultmark/v1/content").
 * Spec is mirrored by the standalone tools/vaultmark-decrypt.mjs (export archive).
 */
import { type Bytes, concat, randomBytes, readU64be, u32be, u64be } from '../bytes';
import { DecryptionError, decryptRaw, encryptRaw, TAG_BYTES } from './aead';
import { hkdfAesKey, LABEL } from './kdf';

export const MAGIC = new Uint8Array([0x56, 0x4d, 0x46, 0x31]); // "VMF1"
export const HEADER_BYTES = 16;
export const DEFAULT_CHUNK_LOG2 = 20; // 1 MiB

/** Padmé padding (Nikitin et al., PETS 2019): leaks O(log log n) bits of the size. */
export function padme(len: number): number {
  if (len < 2) return len;
  const e = Math.floor(Math.log2(len));
  const s = Math.floor(Math.log2(e)) + 1;
  const lastBits = e - s;
  const mask = 2 ** lastBits;
  return Math.ceil(len / mask) * mask;
}

export function contentKeyFromDek(dek: Uint8Array): Promise<CryptoKey> {
  return hkdfAesKey(dek, LABEL.content);
}

function iv(prefix: Uint8Array, counter: number, last: boolean): Bytes {
  return concat(prefix, u32be(counter), new Uint8Array([last ? 1 : 0]));
}

/** Encrypt a Blob/File. Memory use stays around one chunk; output is a Blob of parts. */
export async function encryptBlob(
  dek: Uint8Array,
  source: Blob,
  opts: { chunkLog2?: number; pad?: boolean; onProgress?: (done: number, total: number) => void } = {},
): Promise<Blob> {
  const chunkLog2 = opts.chunkLog2 ?? DEFAULT_CHUNK_LOG2;
  const chunkSize = 2 ** chunkLog2;
  const key = await contentKeyFromDek(dek);
  const prefix = randomBytes(7);
  const header = concat(MAGIC, new Uint8Array([1, chunkLog2]), prefix, new Uint8Array(3));

  const plainLen = 8 + source.size;
  const totalLen = opts.pad === false ? plainLen : padme(plainLen);
  const lengthPrefix = u64be(source.size);

  const parts: BlobPart[] = [header];
  let counter = 0;
  for (let off = 0; off < totalLen || counter === 0; off += chunkSize) {
    const end = Math.min(off + chunkSize, totalLen);
    const chunk = new Uint8Array(end - off);
    // virtual stream: [0,8) length prefix, [8, 8+size) file, rest zero padding
    let w = 0;
    if (off < 8) {
      const take = Math.min(8 - off, chunk.length);
      chunk.set(lengthPrefix.subarray(off, off + take), 0);
      w = take;
    }
    const fileStart = Math.max(off + w - 8, 0);
    const fileEnd = Math.min(end - 8, source.size);
    if (fileEnd > fileStart) {
      const slice = new Uint8Array(await source.slice(fileStart, fileEnd).arrayBuffer());
      chunk.set(slice, w);
    }
    const last = end >= totalLen;
    parts.push(await encryptRaw(key, iv(prefix, counter, last), chunk, header));
    counter++;
    opts.onProgress?.(end, totalLen);
    if (last) break;
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}

export async function decryptBlob(dek: Uint8Array, encrypted: Blob, mime = 'application/octet-stream'): Promise<Blob> {
  const header = new Uint8Array(await encrypted.slice(0, HEADER_BYTES).arrayBuffer());
  if (header.length < HEADER_BYTES || !MAGIC.every((b, i) => header[i] === b)) {
    throw new DecryptionError('Not a Vaultmark encrypted file (bad magic)');
  }
  if (header[4] !== 1) throw new DecryptionError(`Unsupported container version ${header[4]}`);
  const chunkLog2 = header[5]!;
  if (chunkLog2 < 10 || chunkLog2 > 26) throw new DecryptionError('Invalid chunk size');
  const prefix = header.subarray(6, 13);
  const cipherChunk = 2 ** chunkLog2 + TAG_BYTES;
  const key = await contentKeyFromDek(dek);

  const out: BlobPart[] = [];
  let remainingFile = -1;
  let counter = 0;
  let off = HEADER_BYTES;
  if (encrypted.size <= HEADER_BYTES) throw new DecryptionError('Truncated container');
  while (off < encrypted.size) {
    const end = Math.min(off + cipherChunk, encrypted.size);
    const last = end === encrypted.size;
    const ct = new Uint8Array(await encrypted.slice(off, end).arrayBuffer());
    let pt = await decryptRaw(key, iv(prefix, counter, last), ct, header);
    if (counter === 0) {
      if (pt.length < 8) throw new DecryptionError('Truncated container');
      remainingFile = readU64be(pt, 0);
      pt = pt.subarray(8);
    }
    const take = Math.min(pt.length, remainingFile);
    if (take > 0) out.push(pt.slice(0, take));
    remainingFile -= take;
    counter++;
    off = end;
  }
  if (remainingFile !== 0) throw new DecryptionError('Container shorter than declared length');
  return new Blob(out, { type: mime });
}
