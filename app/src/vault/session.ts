/**
 * An unlocked vault. All plaintext and keys live here, in memory, on the user's device.
 * Everything that leaves the device is either a commitment, ciphertext, or encrypted metadata.
 */
import type { StoredCredential } from '../adapters/account/passkey';
import { createKv, type Kv } from '../adapters/kv';
import type { LocalFile } from '../adapters/localfs/folders';
import type { AccountAdapter, AnchorRecord, IdentityAdapter, IdentityProgress, Ledger, StorageAdapter } from '../adapters/types';
import { type Bytes, fromB64u, fromHex, type Hex, randomBytes, toB64u, toHex } from '../core/bytes';
import type { Keyring, VaultKeys } from '../core/crypto/keyring';
import { decryptBlob, encryptBlob } from '../core/crypto/stream';
import { inspectPdf, type PdfInspection } from '../core/pdf/signatures';
import { type ProofBundle, STATEMENT, verificationSteps } from '../core/proof/bundle';
import { buildMerkleTree, computeCommitment, deriveSalt, hexProof, ZERO_SALT } from '../core/proof/commitment';
import { sha256Blob } from '../core/proof/hash';
import { decryptMetadata, encryptMetadata, type FileMetadata, flagsFor } from '../core/proof/metadata';
import { newLinkToken, type SharePayload, shareUrl } from '../core/share';

export interface VaultFile {
  commitment: Hex;
  record: AnchorRecord;
  txHash?: Hex;
  meta: FileMetadata | null;
  error?: string;
}

export interface PreparedFile {
  file: File;
  fileHash: Bytes;
  salt: Bytes;
  commitment: Hex;
  pdf: PdfInspection | null;
  existing: AnchorRecord | null;
  publicProof: boolean;
}

export interface BatchManifest {
  v: 1;
  folder: string;
  createdAt: number;
  root: Hex;
  entries: { path: string; size: number; lastModified: number; fileHash: Hex; salt: Hex; proof: Hex[] }[];
}

export interface ShareRecord {
  grantId: Hex;
  commitment: Hex;
  name: string;
  createdAt: number;
  expiresAt: number;
  url: string;
  revoked?: boolean;
}

export type FolderStatus = 'proven' | 'in-folder-proof' | 'changed' | 'not-proven';

export interface SessionContext {
  ledger: Ledger;
  account: AccountAdapter;
  storage: StorageAdapter;
  /** resolves any storage ref to an adapter able to read it */
  storageForRef: (ref: string) => StorageAdapter;
  identity: IdentityAdapter | null;
  keys: VaultKeys;
  keyring: Keyring;
  credential?: StoredCredential;
  appBaseUrl: string;
}

const PDF_INSPECT_LIMIT = 200 * 1024 * 1024;

export class VaultSession {
  private cache = new Map<Hex, VaultFile>();
  private manifests = new Map<Hex, BatchManifest>();
  private readonly local: Kv;

  constructor(
    readonly ctx: SessionContext,
    kv?: Kv,
  ) {
    this.local = kv ?? createKv('firstheld-session');
  }

  get address(): Hex {
    return this.ctx.account.address;
  }

  // ------------------------------------------------------------------ listing

  async listFiles(force = false): Promise<VaultFile[]> {
    const commitments = await this.ctx.ledger.listCommitments(this.address);
    const out: VaultFile[] = [];
    for (const c of commitments) {
      const cached = this.cache.get(c);
      if (cached && !force) {
        out.push(cached);
        continue;
      }
      out.push(await this.loadFile(c));
    }
    return out.sort((a, b) => b.record.timestamp - a.record.timestamp);
  }

  async loadFile(commitment: Hex): Promise<VaultFile> {
    const record = await this.ctx.ledger.getAnchor(commitment);
    if (!record) throw new Error('Proof not found on the ledger');
    let vf: VaultFile = { commitment, record, meta: null };
    try {
      const ev = await this.ctx.ledger.getAnchorEvent(record);
      if (ev) {
        vf = { ...vf, txHash: ev.txHash };
        vf.meta = await decryptMetadata(this.ctx.keys.metadataKey, fromHex(commitment), ev.encryptedMetadata);
      }
    } catch (e) {
      vf.error = e instanceof Error ? e.message : String(e);
    }
    this.cache.set(commitment, vf);
    return vf;
  }

  // ------------------------------------------------------------------ add files

  async prepare(file: File, opts: { publicProof?: boolean } = {}, onProgress?: (p: number) => void): Promise<PreparedFile> {
    const fileHash = await sha256Blob(file, (d, t) => onProgress?.(t ? d / t : 1));
    const publicProof = !!opts.publicProof;
    const salt = publicProof ? ZERO_SALT : await deriveSalt(this.ctx.keys.saltKey, fileHash);
    const commitment = toHex(await computeCommitment(this.address, salt, fileHash)) as Hex;
    const isPdfName = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const pdf = isPdfName && file.size <= PDF_INSPECT_LIMIT ? await inspectPdf(new Uint8Array(await file.arrayBuffer())) : null;
    const existing = await this.ctx.ledger.getAnchor(commitment);
    return { file, fileHash, salt, commitment, pdf: pdf?.isPdf ? pdf : null, existing, publicProof };
  }

  async add(
    p: PreparedFile,
    opts: { mode: 'proof' | 'vault'; tags?: string[]; note?: string },
    onStep?: (step: 'encrypting' | 'uploading' | 'recording', progress?: number) => void,
  ): Promise<VaultFile> {
    if (p.existing) throw new Error('This exact file is already proven in your vault.');
    let storage: FileMetadata['storage'];
    if (opts.mode === 'vault') {
      onStep?.('encrypting');
      const dek = randomBytes(32);
      const ct = await encryptBlob(dek, p.file, { onProgress: (d, t) => onStep?.('encrypting', d / t) });
      onStep?.('uploading', 0);
      const { ref } = await this.ctx.storage.put(ct, { onProgress: (d, t) => onStep?.('uploading', d / t) });
      storage = { provider: this.ctx.storage.info.id, ref, dek: toB64u(dek), cipherSize: ct.size };
    }
    const meta: FileMetadata = {
      v: 1,
      kind: 'file',
      mode: opts.mode,
      name: p.file.name.slice(0, 200),
      mime: p.file.type || 'application/octet-stream',
      size: p.file.size,
      lastModified: p.file.lastModified,
      tags: (opts.tags ?? []).slice(0, 10).map((t) => t.slice(0, 32)),
      ...(opts.note ? { note: opts.note.slice(0, 500) } : {}),
      fileHash: toHex(p.fileHash) as Hex,
      salt: toHex(p.salt) as Hex,
      ...(p.publicProof ? { publicProof: true } : {}),
      createdAt: Date.now(),
      ...(storage ? { storage } : {}),
      ...(p.pdf ? { pdf: p.pdf.summary } : {}),
    };
    onStep?.('recording');
    const sealed = await encryptMetadata(this.ctx.keys.metadataKey, fromHex(p.commitment), meta);
    const identity = await this.ctx.ledger.nullifierOf(this.address);
    await this.ctx.ledger.anchor([
      {
        commitment: p.commitment,
        mode: opts.mode === 'vault' ? 1 : 0,
        flags: flagsFor(meta, !!identity),
        encryptedMetadata: sealed,
      },
    ]);
    return this.loadFile(p.commitment);
  }

  /** One ledger record for a whole folder: Merkle root over per-file commitments. */
  async addFolderProof(folder: string, files: LocalFile[], onProgress?: (done: number, total: number) => void) {
    if (files.length === 0) throw new Error('The folder is empty');
    const entries: BatchManifest['entries'] = [];
    const leaves: Bytes[] = [];
    for (const [i, f] of files.entries()) {
      const h = await sha256Blob(f.file);
      const salt = await deriveSalt(this.ctx.keys.saltKey, h);
      leaves.push(await computeCommitment(this.address, salt, h));
      entries.push({
        path: f.path,
        size: f.file.size,
        lastModified: f.file.lastModified,
        fileHash: toHex(h) as Hex,
        salt: toHex(salt) as Hex,
        proof: [],
      });
      onProgress?.(i + 1, files.length);
    }
    const tree = buildMerkleTree(leaves);
    for (const [i, e] of entries.entries()) e.proof = hexProof(tree.proofs[i]!);
    const root = toHex(tree.root) as Hex;
    if (await this.ctx.ledger.getAnchor(root)) throw new Error('This exact folder state is already proven.');

    const manifest: BatchManifest = { v: 1, folder, createdAt: Date.now(), root, entries };
    const mdek = randomBytes(32);
    const ct = await encryptBlob(mdek, new Blob([JSON.stringify(manifest)]));
    const { ref } = await this.ctx.storage.put(ct);
    const meta: FileMetadata = {
      v: 1,
      kind: 'batch',
      mode: 'proof',
      name: folder.slice(0, 200),
      mime: 'inode/directory',
      size: files.reduce((n, f) => n + f.file.size, 0),
      tags: [],
      fileHash: root,
      salt: toHex(ZERO_SALT) as Hex,
      createdAt: Date.now(),
      batch: { count: files.length, manifestRef: ref, manifestDek: toB64u(mdek) },
    };
    const sealed = await encryptMetadata(this.ctx.keys.metadataKey, tree.root, meta);
    await this.ctx.ledger.anchor([{ commitment: root, mode: 2, flags: 0, encryptedMetadata: sealed }]);
    this.manifests.set(root, manifest);
    return this.loadFile(root);
  }

  async manifest(vf: VaultFile): Promise<BatchManifest> {
    const hit = this.manifests.get(vf.commitment);
    if (hit) return hit;
    const b = vf.meta?.batch;
    if (!b?.manifestRef || !b.manifestDek) throw new Error('Folder manifest unavailable');
    const blob = await this.ctx.storageForRef(b.manifestRef).get(b.manifestRef);
    const m = JSON.parse(await (await decryptBlob(fromB64u(b.manifestDek), blob)).text()) as BatchManifest;
    this.manifests.set(vf.commitment, m);
    return m;
  }

  /** Compare a local folder with everything proven so far. Nothing is uploaded. */
  async checkFolder(files: LocalFile[], onProgress?: (done: number, total: number) => void) {
    const all = await this.listFiles();
    const manifests = await Promise.all(all.filter((f) => f.meta?.kind === 'batch').map((f) => this.manifest(f).catch(() => null)));
    const byHash = new Map<string, { root: Hex; when: number }>();
    const byPath = new Map<string, Hex>();
    for (const m of manifests) {
      if (!m) continue;
      for (const e of m.entries) {
        byHash.set(e.fileHash, { root: m.root, when: m.createdAt });
        byPath.set(e.path, e.fileHash);
      }
    }
    const out: { path: string; status: FolderStatus; when?: number }[] = [];
    for (const [i, f] of files.entries()) {
      const h = await sha256Blob(f.file);
      const hx = toHex(h) as Hex;
      const c = toHex(await computeCommitment(this.address, await deriveSalt(this.ctx.keys.saltKey, h), h)) as Hex;
      const single = await this.ctx.ledger.getAnchor(c);
      if (single) out.push({ path: f.path, status: 'proven', when: single.timestamp * 1000 });
      else if (byHash.has(hx)) out.push({ path: f.path, status: 'in-folder-proof', when: byHash.get(hx)!.when });
      else if (byPath.has(f.path)) out.push({ path: f.path, status: 'changed' });
      else out.push({ path: f.path, status: 'not-proven' });
      onProgress?.(i + 1, files.length);
    }
    return out;
  }

  // ------------------------------------------------------------------ open / verify

  async matchesLocalCopy(vf: VaultFile, file: File): Promise<boolean> {
    if (!vf.meta) throw new Error('Metadata unavailable');
    return toHex(await sha256Blob(file)) === vf.meta.fileHash.toLowerCase();
  }

  /** Download + decrypt + check the plaintext hash against the anchored hash. */
  async decrypt(vf: VaultFile): Promise<File> {
    const s = vf.meta?.storage;
    if (!vf.meta || !s) throw new Error('This file is proof-only: its content was never stored.');
    const blob = await this.ctx.storageForRef(s.ref).get(s.ref);
    const plain = await decryptBlob(fromB64u(s.dek), blob, vf.meta.mime);
    if (toHex(await sha256Blob(plain)) !== vf.meta.fileHash.toLowerCase()) {
      throw new Error('Integrity check failed: decrypted content does not match the proven hash');
    }
    return new File([plain], vf.meta.name, { type: vf.meta.mime, lastModified: vf.meta.lastModified ?? Date.now() });
  }

  proofBundle(vf: VaultFile, entry?: BatchManifest['entries'][number], manifest?: BatchManifest): ProofBundle {
    if (!vf.meta) throw new Error('Metadata unavailable');
    const info = this.ctx.ledger.info;
    const base = {
      network: { chainId: info.chainId, name: info.name, proofRegistry: info.proofRegistry },
      owner: this.address,
      file: entry
        ? { sha256: entry.fileHash, name: entry.path, size: entry.size }
        : { sha256: vf.meta.fileHash, name: vf.meta.name, size: vf.meta.size, mime: vf.meta.mime },
      salt: entry ? entry.salt : vf.meta.salt,
      commitment: entry ? ('0x' as Hex) : vf.commitment,
      anchor: {
        commitment: vf.commitment,
        mode: vf.record.mode,
        flags: vf.record.flags,
        timestamp: vf.record.timestamp,
        blockNumber: vf.record.blockNumber,
        identity: vf.record.identity,
        ...(vf.txHash ? { txHash: vf.txHash } : {}),
      },
      ...(entry && manifest ? { batch: { root: manifest.root, proof: entry.proof } } : {}),
      ...(vf.meta.pdf && !entry ? { pdf: vf.meta.pdf } : {}),
    };
    return { type: 'firstheld-proof', version: 1, statement: STATEMENT, ...base, howToVerify: verificationSteps(base) };
  }

  async proofBundleFor(vf: VaultFile, entryPath?: string): Promise<ProofBundle> {
    if (!entryPath) return this.proofBundle(vf);
    const m = await this.manifest(vf);
    const entry = m.entries.find((e) => e.path === entryPath);
    if (!entry) throw new Error('File not in this folder proof');
    const leaf = toHex(await computeCommitment(this.address, fromHex(entry.salt), fromHex(entry.fileHash))) as Hex;
    return { ...this.proofBundle(vf, entry, m), commitment: leaf };
  }

  // ------------------------------------------------------------------ sharing

  async share(vf: VaultFile, expiresAt: number): Promise<ShareRecord> {
    const s = vf.meta?.storage;
    if (!vf.meta || !s) throw new Error('Only files stored in the vault can be shared.');
    const { token, grantId } = newLinkToken();
    await this.ctx.ledger.createGrant(grantId, expiresAt);
    const payload: SharePayload = {
      v: 1,
      net: this.ctx.ledger.info.chainId,
      o: this.address,
      c: vf.commitment,
      r: s.ref,
      k: s.dek,
      t: token,
      n: vf.meta.name,
      m: vf.meta.mime,
      h: vf.meta.fileHash,
    };
    const rec: ShareRecord = {
      grantId,
      commitment: vf.commitment,
      name: vf.meta.name,
      createdAt: Date.now(),
      expiresAt,
      url: shareUrl(this.ctx.appBaseUrl, payload),
    };
    await this.local.set(`share:${this.address}:${grantId}`, rec);
    return rec;
  }

  async listShares(): Promise<(ShareRecord & { active: boolean })[]> {
    const keys = await this.local.keys(`share:${this.address}:`);
    const now = await this.ctx.ledger.now();
    const out: (ShareRecord & { active: boolean })[] = [];
    for (const k of keys) {
      const r = await this.local.get<ShareRecord>(k);
      if (!r) continue;
      const g = await this.ctx.ledger.getGrant(r.grantId);
      const active = !!g && !g.revoked && (g.expiresAt === 0 || now < g.expiresAt);
      out.push({ ...r, revoked: !!g?.revoked, active });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async revokeShare(grantId: Hex) {
    await this.ctx.ledger.revokeGrant(grantId);
    const k = `share:${this.address}:${grantId}`;
    const r = await this.local.get<ShareRecord>(k);
    if (r) await this.local.set(k, { ...r, revoked: true });
  }

  /**
   * Key rotation after revoking: re-encrypt with a fresh DEK, store the new ciphertext and point
   * the anchor's metadata at it. Old links stop working for anyone who has not already saved
   * the old ciphertext (on Arweave the old ciphertext itself is permanent).
   */
  async rotateKey(vf: VaultFile, onStep?: (s: string) => void): Promise<VaultFile> {
    if (!vf.meta?.storage) throw new Error('Nothing to rotate for proof-only files');
    onStep?.('Decrypting');
    const plain = await this.decrypt(vf);
    onStep?.('Re-encrypting');
    const dek = randomBytes(32);
    const ct = await encryptBlob(dek, plain);
    onStep?.('Storing');
    const { ref } = await this.ctx.storage.put(ct);
    const meta: FileMetadata = {
      ...vf.meta,
      storage: { provider: this.ctx.storage.info.id, ref, dek: toB64u(dek), cipherSize: ct.size },
    };
    onStep?.('Recording');
    await this.ctx.ledger.updateMetadata(vf.commitment, await encryptMetadata(this.ctx.keys.metadataKey, fromHex(vf.commitment), meta));
    const old = vf.meta.storage;
    if (old.provider === 'device') await this.ctx.storageForRef(old.ref).remove?.(old.ref);
    return this.loadFile(vf.commitment);
  }

  // ------------------------------------------------------------------ identity

  identityStatus() {
    return this.ctx.ledger.nullifierOf(this.address);
  }

  async verifyIdentity(onProgress: (p: IdentityProgress) => void, signal?: AbortSignal) {
    if (!this.ctx.identity) throw new Error('Identity verification is not available in this build');
    const result = await this.ctx.identity.start(this.address, onProgress, signal);
    await this.ctx.ledger.linkIdentity(result.chainProof);
    return result;
  }

  unlinkIdentity() {
    return this.ctx.ledger.unlinkIdentity();
  }
}
