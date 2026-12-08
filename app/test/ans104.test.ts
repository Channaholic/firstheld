/**
 * ANS-104 data items (Ethereum signer). The vectors below were produced by
 * @dha-team/arbundles 1.2.0 (createData + EthereumSigner, accepted by DataItem.isValid and
 * DataItem.verify) and matched byte for byte by our implementation before the SDK was removed,
 * together with a 9 MiB item and multi-byte UTF-8 tags.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { recoverMessageAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { createSignedDataItem, deepHash, serializeTags } from '../src/adapters/storage/ans104';
import { fromB64u, toHex, utf8 } from '../src/core/bytes';

// Widely published documentation example key: public, holds nothing, never fund it.
const KEY = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318' as const;
const ADDRESS = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const OCTET = [{ name: 'Content-Type', value: 'application/octet-stream' }];

const VECTOR_TAGGED = {
  data: 'Vaultmark ANS-104 test vector\n', // reference bytes from before the rename; any text works
  id: 'nrvz6JuzQIpTrPpTKNkgOptTYtSak-v-kk5dEnJl9lY',
  raw:
    '0x030030cafc7ceac73c02f10fa8f098421a5c898f53bcb4dde35ce2df7e6931d96e4b1d2bd0e02f3233393a0fee318a090b' +
    '9ed220b6e5545b2743cfcad250b1effdaa1b044e3b81af9c2234cad09d679ce6035ed1392347ce64ce405f5dcd36228a25de' +
    '6e47fd35c4215d1edf53e6f83de344615ce719bdb0fd878f6ed76f06dd277956de0000010000000000000028000000000000' +
    '000218436f6e74656e742d54797065306170706c69636174696f6e2f6f637465742d73747265616d005661756c746d61726b' +
    '20414e532d313034207465737420766563746f720a',
};
const VECTOR_UNTAGGED = { data: [0, 1, 2, 3, 255], id: '_-dHRK3i3hTVQePnadXND48zZzqWGzCL-oqVA6-21Kg' };

describe('ANS-104 data items', () => {
  it('matches the arbundles reference vector byte for byte', async () => {
    const item = await createSignedDataItem({ privateKey: KEY, data: new Blob([utf8(VECTOR_TAGGED.data)]), tags: OCTET });
    expect(toHex(new Uint8Array(await item.item.arrayBuffer()))).toBe(VECTOR_TAGGED.raw);
    expect(item.id).toBe(VECTOR_TAGGED.id);
    expect(item.address).toBe(ADDRESS);
    expect(item.size).toBe((VECTOR_TAGGED.raw.length - 2) / 2);
  });

  it('matches the reference ID without tags', async () => {
    const item = await createSignedDataItem({ privateKey: KEY, data: new Blob([Uint8Array.from(VECTOR_UNTAGGED.data)]) });
    expect(item.id).toBe(VECTOR_UNTAGGED.id);
    expect(item.header.length).toBe(2 + 65 + 65 + 1 + 1 + 16);
  });

  it('signs the deep hash with EIP-191 and derives the ID from the signature', async () => {
    const data = new Blob([utf8('hello')]);
    const item = await createSignedDataItem({ privateKey: KEY, data, tags: OCTET });
    const signature = item.header.slice(2, 67);
    const owner = item.header.slice(67, 132);
    const message = await deepHash([utf8('dataitem'), utf8('1'), utf8('3'), owner, new Uint8Array(0), new Uint8Array(0), serializeTags(OCTET), data]);
    expect(await recoverMessageAddress({ message: { raw: message }, signature: toHex(signature) as `0x${string}` })).toBe(ADDRESS);
    expect(fromB64u(item.id)).toEqual(sha256(signature));
  });

  it('hashes large blobs in slices exactly like an in-memory buffer', async () => {
    const big = new Uint8Array(4 * 1024 * 1024 * 2 + 12345).map((_, i) => (i * 13) & 255);
    expect(await deepHash(new Blob([big]))).toEqual(await deepHash(big));
  });

  it('encodes tag lengths as Avro varints and enforces limits', () => {
    const t = serializeTags([{ name: 'a', value: 'b'.repeat(200) }]);
    // count 1 → 0x02; name len 1 → 0x02; value len 200 → zigzag 400 → 0x90 0x03; terminator 0
    expect(toHex(t.slice(0, 5))).toBe('0x0202619003');
    expect(t[t.length - 1]).toBe(0);
    expect(serializeTags([]).length).toBe(0);
    expect(() => serializeTags([{ name: '', value: 'x' }])).toThrow();
    expect(() => serializeTags([{ name: 'n', value: 'v'.repeat(3073) }])).toThrow();
    expect(() => serializeTags(Array.from({ length: 129 }, () => ({ name: 'n', value: 'v' })))).toThrow();
  });
});
