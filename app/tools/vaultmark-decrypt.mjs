#!/usr/bin/env node
// Vaultmark offline decryptor — no dependencies, Node.js >= 20.
// Decrypts a Vaultmark export WITHOUT the Vaultmark app, using only your Recovery Key.
//
//   node tools/vaultmark-decrypt.mjs <export-folder> [output-folder]
//   (you will be asked for the Recovery Key; or set VAULTMARK_RECOVERY_KEY)
//
// This file doubles as the specification of the formats (keyring, metadata, VMF1 container).
// Licence: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const HKDF_SALT = te.encode('vaultmark-hkdf-salt-v1');
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const b64u = (s) => new Uint8Array(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
export const hex = (h) => new Uint8Array(Buffer.from(h.replace(/^0x/, ''), 'hex'));

// ---------------------------------------------------------------- recovery key
export async function parseRecoveryKey(input) {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0').replace(/U/g, 'V');
  if (s.length !== 36) throw new Error('A recovery key has 36 characters (9 groups of 4)');
  const bytes = [];
  let bits = 0,
    value = 0;
  for (const ch of s.slice(0, 32)) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`Invalid character ${ch}`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const secret = new Uint8Array(bytes);
  const h = new Uint8Array(await subtle.digest('SHA-256', secret));
  let cs = '',
    b = 0,
    v2 = 0;
  for (const x of h.subarray(0, 3)) {
    v2 = (v2 << 8) | x;
    b += 8;
    while (b >= 5) {
      cs += ALPHABET[(v2 >>> (b - 5)) & 31];
      b -= 5;
    }
  }
  if (cs.slice(0, 4) !== s.slice(32)) throw new Error('Recovery key checksum mismatch');
  return secret;
}

// ---------------------------------------------------------------- primitives
export async function hkdfAesKey(ikm, info, salt = HKDF_SALT) {
  const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
export async function open(key, sealed, aad) {
  const p = { name: 'AES-GCM', iv: sealed.subarray(0, 12) };
  if (aad) p.additionalData = aad;
  return new Uint8Array(await subtle.decrypt(p, key, sealed.subarray(12)));
}

// ---------------------------------------------------------------- keyring → VMK
export async function unlockVmk(keyring, recoverySecret) {
  for (const e of keyring.entries.filter((x) => x.type === 'recovery-key')) {
    try {
      const kek = await hkdfAesKey(recoverySecret, 'vaultmark/v1/kek/recovery-key', b64u(e.salt));
      return await open(kek, b64u(e.wrapped), te.encode(`vaultmark/v1/keyring/${e.type}/${e.id}`));
    } catch {
      /* next */
    }
  }
  throw new Error('This Recovery Key does not open this vault');
}

// ---------------------------------------------------------------- VMF1 container
export async function decryptContainer(dek, data) {
  if (Buffer.from(data.subarray(0, 4)).toString() !== 'VMF1' || data[4] !== 1) throw new Error('Not a VMF1 container');
  const header = data.subarray(0, 16);
  const prefix = header.subarray(6, 13);
  const cipherChunk = 2 ** header[5] + 16;
  const key = await hkdfAesKey(dek, 'vaultmark/v1/content');
  const out = [];
  let remaining = -1,
    counter = 0;
  for (let off = 16; off < data.length; off += cipherChunk) {
    const end = Math.min(off + cipherChunk, data.length);
    const iv = new Uint8Array(12);
    iv.set(prefix, 0);
    new DataView(iv.buffer).setUint32(7, counter, false);
    iv[11] = end === data.length ? 1 : 0;
    let pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: header }, key, data.subarray(off, end)));
    if (counter === 0) {
      remaining = Number(new DataView(pt.buffer).getBigUint64(0, false));
      pt = pt.subarray(8);
    }
    const take = Math.min(pt.length, remaining);
    out.push(pt.subarray(0, take));
    remaining -= take;
    counter++;
  }
  if (remaining !== 0) throw new Error('Truncated container');
  return Buffer.concat(out);
}

// ---------------------------------------------------------------- main
export async function decryptExport(dir, outDir, recoverySecret, log = console.log) {
  const keyring = JSON.parse(await readFile(join(dir, 'vault', 'keyring.json'), 'utf8'));
  const anchors = JSON.parse(await readFile(join(dir, 'vault', 'anchors.json'), 'utf8'));
  const vmk = await unlockVmk(keyring, recoverySecret);
  const metaKey = await hkdfAesKey(vmk, 'vaultmark/v1/metadata');
  await mkdir(outDir, { recursive: true });
  const results = [];
  for (const a of anchors) {
    const sealed = b64u(a.encryptedMetadata);
    const meta = JSON.parse(new TextDecoder().decode(await open(metaKey, sealed, hex(a.commitment))));
    const entry = { commitment: a.commitment, name: meta.name, mode: meta.mode, kind: meta.kind, fileHash: meta.fileHash };
    if (meta.storage) {
      const blob = new Uint8Array(await readFile(join(dir, 'vault', 'blobs', `${a.commitment}.vmf`)));
      const plain = await decryptContainer(b64u(meta.storage.dek), blob);
      const digest = `0x${Buffer.from(await subtle.digest('SHA-256', plain)).toString('hex')}`;
      if (digest !== meta.fileHash.toLowerCase()) throw new Error(`Integrity check failed for ${meta.name}`);
      const safe = `${a.commitment.slice(2, 10)}-${basename(meta.name).replace(/[^\w.\- ]/g, '_')}`;
      await writeFile(join(outDir, safe), plain);
      entry.output = safe;
      log(`decrypted  ${meta.name}  →  ${safe}  (SHA-256 verified)`);
    } else if (meta.batch?.manifestDek) {
      const blob = new Uint8Array(await readFile(join(dir, 'vault', 'blobs', `${a.commitment}.manifest.vmf`)));
      const manifest = await decryptContainer(b64u(meta.batch.manifestDek), blob);
      const safe = `${a.commitment.slice(2, 10)}-folder-manifest.json`;
      await writeFile(join(outDir, safe), manifest);
      entry.output = safe;
      log(`folder proof  ${meta.name}  →  ${safe}`);
    } else {
      log(`proof only  ${meta.name}  (content was never stored)`);
    }
    results.push({ ...entry, meta });
  }
  await writeFile(join(outDir, 'index.json'), JSON.stringify(results, null, 2));
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dir, out = 'decrypted'] = process.argv.slice(2);
  if (!dir) {
    console.error('usage: node vaultmark-decrypt.mjs <export-folder> [output-folder]');
    process.exit(2);
  }
  let rk = process.env.VAULTMARK_RECOVERY_KEY;
  if (!rk) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rk = await rl.question('Recovery Key: ');
    rl.close();
  }
  await decryptExport(dir, out, await parseRecoveryKey(rk));
}
