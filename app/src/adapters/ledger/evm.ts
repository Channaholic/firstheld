/**
 * EVM ledger (Base, Base Sepolia, local anvil, ...) via viem. Reads use a public client;
 * writes are encoded here and sent by an AccountAdapter (sponsored smart account or dev key).
 *
 * Event lookups never scan block ranges (public endpoints cap getLogs ranges): the anchor
 * stores its block number, so metadata is fetched from exactly one block.
 */
import { decodeEventLog, encodeFunctionData, type PublicClient } from 'viem';
import { type Bytes, fromHex, type Hex } from '../../core/bytes';
import type { AccountAdapter, AnchorRecord, AnchorRequest, Ledger, LedgerInfo } from '../types';
import { accessGrantsAbi, identityRegistryAbi, keyringRegistryAbi, proofRegistryAbi } from './abi';

export interface EvmDeployment {
  proofRegistry: Hex;
  accessGrants: Hex;
  keyringRegistry: Hex;
  identityRegistry?: Hex;
}

const ZERO_ADDR = /^0x0{40}$/i;
const ZERO32 = /^0x0{64}$/i;

export class EvmLedger implements Ledger {
  readonly info: LedgerInfo;

  constructor(
    private readonly client: PublicClient,
    private readonly d: EvmDeployment,
    meta: { name: string; testnet: boolean; explorer?: string },
    private readonly account: AccountAdapter | null,
  ) {
    const chainId = client.chain?.id ?? 0;
    this.info = {
      kind: 'evm',
      chainId,
      name: meta.name,
      testnet: meta.testnet,
      proofRegistry: d.proofRegistry,
      identityEnabled: !!d.identityRegistry && !ZERO_ADDR.test(d.identityRegistry),
      ...(meta.explorer
        ? {
            explorerTx: (h: Hex) => `${meta.explorer}/tx/${h}`,
            explorerAddress: (a: Hex) => `${meta.explorer}/address/${a}`,
          }
        : {}),
    };
  }

  private send(to: Hex, data: Hex) {
    if (!this.account) throw new Error('Read-only ledger: no account');
    return this.account.sendCalls([{ to, data }]);
  }

  async now() {
    const block = await this.client.getBlock({ blockTag: 'latest' });
    return Number(block.timestamp);
  }

  async getAnchor(commitment: Hex): Promise<AnchorRecord | null> {
    const a = await this.client.readContract({
      address: this.d.proofRegistry,
      abi: proofRegistryAbi,
      functionName: 'getAnchor',
      args: [commitment],
    });
    if (ZERO_ADDR.test(a.owner)) return null;
    return {
      commitment,
      owner: a.owner as Hex,
      timestamp: Number(a.timestamp),
      blockNumber: Number(a.blockNumber),
      metadataBlock: Number(a.metadataBlock),
      mode: a.mode,
      flags: a.flags,
      identity: a.identity as Hex,
    };
  }

  private async eventsAt(block: number, commitment: Hex) {
    const logs = await this.client.getLogs({
      address: this.d.proofRegistry,
      fromBlock: BigInt(block),
      toBlock: BigInt(block),
    });
    return logs
      .filter((l) => l.topics[1]?.toLowerCase() === commitment.toLowerCase())
      .map((l) => {
        try {
          return { log: l, ev: decodeEventLog({ abi: proofRegistryAbi, data: l.data, topics: l.topics }) };
        } catch {
          return null;
        }
      })
      .filter((x) => x !== null);
  }

  async getAnchorEvent(record: AnchorRecord) {
    const anchored = (await this.eventsAt(record.blockNumber, record.commitment)).find((x) => x.ev.eventName === 'Anchored');
    if (anchored?.ev.eventName !== 'Anchored') return null;
    let meta: Hex = anchored.ev.args.encryptedMetadata;
    if (record.metadataBlock !== record.blockNumber) {
      const upd = (await this.eventsAt(record.metadataBlock, record.commitment)).filter((x) => x.ev.eventName === 'MetadataUpdated').pop();
      if (upd && upd.ev.eventName === 'MetadataUpdated') meta = upd.ev.args.encryptedMetadata;
    }
    return { txHash: anchored.log.transactionHash as Hex, encryptedMetadata: fromHex(meta) };
  }

  async listCommitments(owner: Hex): Promise<Hex[]> {
    const total = Number(
      await this.client.readContract({
        address: this.d.proofRegistry,
        abi: proofRegistryAbi,
        functionName: 'anchorCount',
        args: [owner],
      }),
    );
    const out: Hex[] = [];
    for (let off = 0; off < total; off += 200) {
      const page = await this.client.readContract({
        address: this.d.proofRegistry,
        abi: proofRegistryAbi,
        functionName: 'anchorsOf',
        args: [owner, BigInt(off), 200n],
      });
      out.push(...(page as Hex[]));
    }
    return out;
  }

  anchor(items: AnchorRequest[]) {
    const toHexB = (b: Bytes) => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}` as Hex;
    const data =
      items.length === 1
        ? encodeFunctionData({
            abi: proofRegistryAbi,
            functionName: 'anchor',
            args: [items[0]!.commitment, items[0]!.mode, items[0]!.flags, toHexB(items[0]!.encryptedMetadata)],
          })
        : encodeFunctionData({
            abi: proofRegistryAbi,
            functionName: 'anchorMany',
            args: [
              items.map((i) => i.commitment),
              items.map((i) => i.mode),
              items.map((i) => i.flags),
              items.map((i) => toHexB(i.encryptedMetadata)),
            ],
          });
    return this.send(this.d.proofRegistry, data);
  }

  updateMetadata(commitment: Hex, encryptedMetadata: Bytes) {
    const hex = `0x${Array.from(encryptedMetadata, (x) => x.toString(16).padStart(2, '0')).join('')}` as Hex;
    return this.send(this.d.proofRegistry, encodeFunctionData({ abi: proofRegistryAbi, functionName: 'updateMetadata', args: [commitment, hex] }));
  }

  async getKeyring(owner: Hex) {
    const k = await this.client.readContract({
      address: this.d.keyringRegistry,
      abi: keyringRegistryAbi,
      functionName: 'keyringOf',
      args: [owner],
    });
    return k === '0x' ? null : fromHex(k);
  }

  setKeyring(data: Bytes) {
    const hex = `0x${Array.from(data, (x) => x.toString(16).padStart(2, '0')).join('')}` as Hex;
    return this.send(this.d.keyringRegistry, encodeFunctionData({ abi: keyringRegistryAbi, functionName: 'setKeyring', args: [hex] }));
  }

  async getGrant(grantId: Hex) {
    const g = await this.client.readContract({
      address: this.d.accessGrants,
      abi: accessGrantsAbi,
      functionName: 'getGrant',
      args: [grantId],
    });
    if (ZERO_ADDR.test(g.grantor)) return null;
    return { grantor: g.grantor as Hex, createdAt: Number(g.createdAt), expiresAt: Number(g.expiresAt), revoked: g.revoked };
  }

  createGrant(grantId: Hex, expiresAt: number) {
    return this.send(
      this.d.accessGrants,
      encodeFunctionData({ abi: accessGrantsAbi, functionName: 'createGrant', args: [grantId, BigInt(expiresAt)] }),
    );
  }

  revokeGrant(grantId: Hex) {
    return this.send(this.d.accessGrants, encodeFunctionData({ abi: accessGrantsAbi, functionName: 'revoke', args: [grantId] }));
  }

  async nullifierOf(owner: Hex) {
    if (!this.info.identityEnabled) return null;
    const n = (await this.client.readContract({
      address: this.d.identityRegistry!,
      abi: identityRegistryAbi,
      functionName: 'nullifierOf',
      args: [owner],
    })) as Hex;
    return ZERO32.test(n) ? null : n;
  }

  linkIdentity(proof: Hex) {
    if (!this.info.identityEnabled) throw new Error('Identity verification is not enabled on this network');
    return this.send(this.d.identityRegistry!, encodeFunctionData({ abi: identityRegistryAbi, functionName: 'link', args: [proof] }));
  }

  unlinkIdentity() {
    if (!this.info.identityEnabled) throw new Error('Identity verification is not enabled on this network');
    return this.send(this.d.identityRegistry!, encodeFunctionData({ abi: identityRegistryAbi, functionName: 'unlink' }));
  }
}
