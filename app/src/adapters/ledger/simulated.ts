/**
 * Simulated ledger for demo mode: mirrors the contracts' semantics (incl. their errors) but
 * lives in this browser's IndexedDB. Clearly labelled in the UI — it proves nothing to anyone
 * else. Lets the whole app run with zero configuration and zero network access.
 */
import { type Bytes, bytes, type Hex, randomBytes, toHex } from '../../core/bytes';
import { createKv, type Kv } from '../kv';
import type { AnchorRecord, AnchorRequest, GrantRecord, Ledger, LedgerInfo, TxResult } from '../types';

interface StoredAnchor extends AnchorRecord {
  txHash: Hex;
  encryptedMetadata: Bytes;
}

const ZERO32 = `0x${'00'.repeat(32)}` as Hex;

export class SimulatedLedger implements Ledger {
  readonly info: LedgerInfo = {
    kind: 'simulated',
    chainId: 0,
    name: 'Demo ledger (this browser only)',
    testnet: true,
    proofRegistry: `0x${'00'.repeat(20)}` as Hex,
    identityEnabled: true,
  };

  constructor(
    private readonly sender: Hex | null,
    private readonly kv: Kv = createKv('vaultmark-sim-ledger'),
  ) {}

  async now() {
    return Math.floor(Date.now() / 1000);
  }

  private async nextBlock(): Promise<number> {
    const n = ((await this.kv.get<number>('block')) ?? 1000) + 1;
    await this.kv.set('block', n);
    return n;
  }

  private requireSender(): Hex {
    if (!this.sender) throw new Error('Read-only ledger: no account');
    return this.sender;
  }

  private tx(): TxResult {
    return { txHash: toHex(randomBytes(32)) as Hex };
  }

  async getAnchor(commitment: Hex) {
    const a = await this.kv.get<StoredAnchor>(`anchor:${commitment.toLowerCase()}`);
    if (!a) return null;
    const { txHash: _t, encryptedMetadata: _m, ...record } = a;
    return record;
  }

  async getAnchorEvent(record: AnchorRecord) {
    const a = await this.kv.get<StoredAnchor>(`anchor:${record.commitment.toLowerCase()}`);
    return a ? { txHash: a.txHash, encryptedMetadata: bytes(a.encryptedMetadata) } : null;
  }

  async listCommitments(owner: Hex) {
    return (await this.kv.get<Hex[]>(`owner:${owner.toLowerCase()}`)) ?? [];
  }

  async anchor(items: AnchorRequest[]) {
    const owner = this.requireSender();
    for (const it of items) {
      if (/^0x0+$/.test(it.commitment)) throw new Error('ZeroCommitment()');
      if (it.encryptedMetadata.length > 4096) throw new Error('MetadataTooLarge()');
      if (await this.getAnchor(it.commitment)) throw new Error(`AlreadyAnchored(${it.commitment})`);
    }
    const blockNumber = await this.nextBlock();
    const { txHash } = this.tx();
    const identity = (await this.nullifierOf(owner)) ?? ZERO32;
    const list = await this.listCommitments(owner);
    for (const it of items) {
      const rec: StoredAnchor = {
        commitment: it.commitment,
        owner,
        timestamp: await this.now(),
        blockNumber,
        metadataBlock: blockNumber,
        mode: it.mode,
        flags: it.flags,
        identity,
        txHash,
        encryptedMetadata: it.encryptedMetadata,
      };
      await this.kv.set(`anchor:${it.commitment.toLowerCase()}`, rec);
      list.push(it.commitment);
    }
    await this.kv.set(`owner:${owner.toLowerCase()}`, list);
    return { txHash };
  }

  async updateMetadata(commitment: Hex, encryptedMetadata: Bytes) {
    const key = `anchor:${commitment.toLowerCase()}`;
    const a = await this.kv.get<StoredAnchor>(key);
    if (!a) throw new Error('UnknownAnchor()');
    if (a.owner.toLowerCase() !== this.requireSender().toLowerCase()) throw new Error('NotOwner()');
    if (encryptedMetadata.length > 4096) throw new Error('MetadataTooLarge()');
    await this.kv.set(key, { ...a, encryptedMetadata, metadataBlock: await this.nextBlock() });
    return this.tx();
  }

  async getKeyring(owner: Hex) {
    const k = await this.kv.get<Bytes>(`keyring:${owner.toLowerCase()}`);
    return k ? bytes(k) : null;
  }

  async setKeyring(data: Bytes) {
    if (data.length === 0 || data.length > 2048) throw new Error('Invalid keyring size');
    await this.kv.set(`keyring:${this.requireSender().toLowerCase()}`, data);
    return this.tx();
  }

  async getGrant(grantId: Hex) {
    return (await this.kv.get<GrantRecord>(`grant:${grantId.toLowerCase()}`)) ?? null;
  }

  async createGrant(grantId: Hex, expiresAt: number) {
    const grantor = this.requireSender();
    if (await this.getGrant(grantId)) throw new Error('GrantExists()');
    const now = await this.now();
    if (expiresAt !== 0 && expiresAt <= now) throw new Error('ExpiryInPast()');
    await this.kv.set(`grant:${grantId.toLowerCase()}`, { grantor, createdAt: now, expiresAt, revoked: false });
    return this.tx();
  }

  async revokeGrant(grantId: Hex) {
    const g = await this.getGrant(grantId);
    if (!g) throw new Error('UnknownGrant()');
    if (g.grantor.toLowerCase() !== this.requireSender().toLowerCase()) throw new Error('NotGrantor()');
    if (g.revoked) throw new Error('AlreadyRevoked()');
    await this.kv.set(`grant:${grantId.toLowerCase()}`, { ...g, revoked: true });
    return this.tx();
  }

  async nullifierOf(owner: Hex) {
    return (await this.kv.get<Hex>(`nullifier:${owner.toLowerCase()}`)) ?? null;
  }

  /** Demo identity proofs are the MockIdentityVerifier encoding: abi.encode(address, bytes32). */
  async linkIdentity(proof: Hex) {
    const sender = this.requireSender();
    const raw = proof.slice(2);
    const bound = `0x${raw.slice(24, 64)}`.toLowerCase();
    const nullifier = `0x${raw.slice(64, 128)}` as Hex;
    if (bound !== sender.toLowerCase()) throw new Error('WrongAccount()');
    if (/^0x0+$/.test(nullifier)) throw new Error('InvalidNullifier()');
    const holder = await this.kv.get<Hex>(`holder:${nullifier}`);
    if (holder && holder.toLowerCase() !== sender.toLowerCase()) throw new Error('NullifierLinkedElsewhere()');
    await this.kv.set(`holder:${nullifier}`, sender);
    await this.kv.set(`nullifier:${sender.toLowerCase()}`, nullifier);
    return this.tx();
  }

  async unlinkIdentity() {
    const sender = this.requireSender();
    const n = await this.nullifierOf(sender);
    if (!n) throw new Error('NotLinked()');
    await this.kv.del(`nullifier:${sender.toLowerCase()}`);
    await this.kv.del(`holder:${n}`);
    return this.tx();
  }
}
