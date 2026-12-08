import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { type Bytes, bytes } from '../bytes';

const ONE_SHOT_LIMIT = 256 * 1024 * 1024;

/** SHA-256 of a Blob/File. Small files: Web Crypto one-shot. Large: incremental, chunk by chunk. */
export async function sha256Blob(blob: Blob, onProgress?: (done: number, total: number) => void): Promise<Bytes> {
  if (blob.size <= ONE_SHOT_LIMIT) {
    const digest = await crypto.subtle.digest('SHA-256', bytes(await blob.arrayBuffer()));
    onProgress?.(blob.size, blob.size);
    return new Uint8Array(digest);
  }
  const h = nobleSha256.create();
  const step = 8 * 1024 * 1024;
  for (let off = 0; off < blob.size; off += step) {
    h.update(new Uint8Array(await blob.slice(off, off + step).arrayBuffer()));
    onProgress?.(Math.min(off + step, blob.size), blob.size);
  }
  return h.digest() as Bytes;
}
