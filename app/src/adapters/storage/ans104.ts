/**
 * ANS-104 data items signed with an Ethereum (secp256k1) key: signature type 3.
 *
 * This replaces @ardrive/turbo-sdk + @dha-team/arbundles, which pulled ~25 vulnerable
 * transitive packages (Solana, ethers v5, elliptic, ws, …) and Node polyfills into the
 * browser bundle, only to build and sign one binary envelope. Spec:
 * https://github.com/ArweaveTeam/arweave-standards/blob/master/ans/ANS-104.md
 *
 * Layout (all integers little-endian):
 *   u16 signature type (3) | signature (65) | owner (65, uncompressed public key)
 *   | target flag (0) | anchor flag (0) | u64 tag count | u64 tag bytes | tags (Avro) | data
 *
 * Signature: EIP-191 personal_sign over the 48-byte SHA-384 "deep hash" of
 *   ["dataitem", "1", "3", owner, target, anchor, tags, data]   (r ‖ s ‖ v, v = 27/28)
 * ID: base64url(SHA-256(signature)).
 *
 * test/ans104.test.ts pins a vector that was generated with arbundles 1.2.0 and verified by its
 * DataItem.isValid(), so the two implementations produce identical bytes and IDs.
 */
import { sha256, sha384 } from '@noble/hashes/sha2.js';
import { privateKeyToAccount } from 'viem/accounts';
import { type Bytes, concat, fromHex, type Hex, toB64u, utf8 } from '../../core/bytes';

export interface Tag {
  name: string;
  value: string;
}

export interface SignedDataItem {
  /** Arweave transaction ID of the item (base64url, 43 chars) */
  id: string;
  /** Everything before the data: signature, owner, flags and tags */
  header: Bytes;
  /** header ‖ data, ready to POST */
  item: Blob;
  size: number;
  /** 0x address of the signer (what Turbo bills) */
  address: Hex;
}

const SIGNATURE_TYPE_ETHEREUM = 3;
const SIGNATURE_LENGTH = 65;
const OWNER_LENGTH = 65;
// Limits enforced by arbundles and the bundlers.
const MAX_TAGS = 128;
const MAX_TAG_NAME_BYTES = 1024;
const MAX_TAG_VALUE_BYTES = 3072;
const HASH_SLICE = 4 * 1024 * 1024;

/** Avro "long": zig-zag, then base-128 varint. Only non-negative counts and lengths occur here. */
function avroLong(n: number): number[] {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`bad length ${n}`);
  let m = n * 2;
  const out: number[] = [];
  while (m >= 0x80) {
    out.push((m % 0x80) | 0x80);
    m = Math.floor(m / 0x80);
  }
  out.push(m);
  return out;
}

/** Tags as an Avro array of {name: string, value: string}; no tags → zero bytes. */
export function serializeTags(tags: Tag[]): Bytes {
  if (tags.length === 0) return new Uint8Array(0);
  if (tags.length > MAX_TAGS) throw new Error(`at most ${MAX_TAGS} tags`);
  const parts: Uint8Array[] = [Uint8Array.from(avroLong(tags.length))];
  for (const { name, value } of tags) {
    const n = utf8(name);
    const v = utf8(value);
    if (n.length === 0 || n.length > MAX_TAG_NAME_BYTES) throw new Error('tag name length out of range');
    if (v.length === 0 || v.length > MAX_TAG_VALUE_BYTES) throw new Error('tag value length out of range');
    parts.push(Uint8Array.from(avroLong(n.length)), n, Uint8Array.from(avroLong(v.length)), v);
  }
  parts.push(Uint8Array.of(0));
  return concat(...parts);
}

async function sha384Blob(b: Blob): Promise<Uint8Array> {
  const h = sha384.create();
  for (let off = 0; off < b.size; off += HASH_SLICE) {
    h.update(new Uint8Array(await b.slice(off, off + HASH_SLICE).arrayBuffer()));
  }
  return h.digest();
}

type DeepHashInput = Uint8Array | Blob | DeepHashInput[];

/** Arweave deep hash (SHA-384). Blobs are hashed in slices, never held in memory whole. */
export async function deepHash(x: DeepHashInput): Promise<Uint8Array> {
  if (Array.isArray(x)) {
    let acc = sha384(utf8(`list${x.length}`));
    for (const child of x) acc = sha384(concat(acc, await deepHash(child)));
    return acc;
  }
  const size = x instanceof Blob ? x.size : x.byteLength;
  const dataHash = x instanceof Blob ? await sha384Blob(x) : sha384(x);
  return sha384(concat(sha384(utf8(`blob${size}`)), dataHash));
}

function u64le(n: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return out;
}

/** Bytes a data item adds around the data (useful for size limits). */
export const dataItemOverhead = (tags: Tag[]) => 2 + SIGNATURE_LENGTH + OWNER_LENGTH + 1 + 1 + 16 + serializeTags(tags).length;

export async function createSignedDataItem(o: { privateKey: Hex; data: Blob; tags?: Tag[] }): Promise<SignedDataItem> {
  const account = privateKeyToAccount(o.privateKey);
  const owner = fromHex(account.publicKey);
  if (owner.length !== OWNER_LENGTH || owner[0] !== 0x04) throw new Error('unexpected public key format');
  const tags = serializeTags(o.tags ?? []);
  const empty = new Uint8Array(0);

  const message = await deepHash([utf8('dataitem'), utf8('1'), utf8(String(SIGNATURE_TYPE_ETHEREUM)), owner, empty, empty, tags, o.data]);
  const signature = fromHex(await account.signMessage({ message: { raw: message } }));
  if (signature.length !== SIGNATURE_LENGTH) throw new Error('unexpected signature length');

  const header = concat(
    Uint8Array.of(SIGNATURE_TYPE_ETHEREUM, 0),
    signature,
    owner,
    Uint8Array.of(0), // no target
    Uint8Array.of(0), // no anchor
    u64le(o.tags?.length ?? 0),
    u64le(tags.length),
    tags,
  );
  return {
    id: toB64u(sha256(signature)),
    header,
    item: new Blob([header, o.data]),
    size: header.length + o.data.size,
    address: account.address as Hex,
  };
}
