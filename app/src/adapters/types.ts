/**
 * Provider-agnostic adapter interfaces. Core logic and UI depend only on these; concrete
 * providers (simulated ledger, EVM chain, Arweave/Turbo, Pinata, ZKPassport, ...) are swappable.
 */
import type { Bytes, Hex } from '../core/bytes';

// ------------------------------------------------------------------ ledger (registry)

export interface AnchorRecord {
  commitment: Hex;
  owner: Hex;
  timestamp: number; // seconds
  blockNumber: number;
  /** block of the latest metadata (Anchored or MetadataUpdated) */
  metadataBlock: number;
  mode: number;
  flags: number;
  identity: Hex;
}

export interface AnchorRequest {
  commitment: Hex;
  mode: 0 | 1 | 2;
  flags: number;
  encryptedMetadata: Bytes;
}

export interface TxResult {
  txHash: Hex;
}

export interface GrantRecord {
  grantor: Hex;
  createdAt: number;
  expiresAt: number; // 0 = never
  revoked: boolean;
}

export interface LedgerInfo {
  kind: 'simulated' | 'evm';
  chainId: number;
  /** user-facing network name, e.g. "Base" or "Demo ledger (this browser only)" */
  name: string;
  testnet: boolean;
  proofRegistry: Hex;
  identityEnabled: boolean;
  explorerTx?: (hash: Hex) => string;
  explorerAddress?: (addr: Hex) => string;
}

/** Reads work without an account; writes are sent as the configured account. */
export interface Ledger {
  readonly info: LedgerInfo;
  now(): Promise<number>;
  getAnchor(commitment: Hex): Promise<AnchorRecord | null>;
  /** txHash of the anchoring transaction + the LATEST encrypted metadata */
  getAnchorEvent(record: AnchorRecord): Promise<{ txHash: Hex; encryptedMetadata: Bytes } | null>;
  listCommitments(owner: Hex): Promise<Hex[]>;
  getKeyring(owner: Hex): Promise<Bytes | null>;
  getGrant(grantId: Hex): Promise<GrantRecord | null>;
  nullifierOf(owner: Hex): Promise<Hex | null>;

  anchor(items: AnchorRequest[]): Promise<TxResult>;
  updateMetadata(commitment: Hex, encryptedMetadata: Bytes): Promise<TxResult>;
  setKeyring(data: Bytes): Promise<TxResult>;
  createGrant(grantId: Hex, expiresAt: number): Promise<TxResult>;
  revokeGrant(grantId: Hex): Promise<TxResult>;
  linkIdentity(proof: Hex): Promise<TxResult>;
  unlinkIdentity(): Promise<TxResult>;
}

// ------------------------------------------------------------------ account

export interface Call {
  to: Hex;
  data: Hex;
}

/** Who sends ledger writes. Gas is sponsored (smart account) or a dev faucet (local). */
export interface AccountAdapter {
  readonly kind: 'demo-key' | 'dev-key' | 'passkey-smart-account' | 'recovery-key' | 'read-only';
  readonly address: Hex;
  sendCalls(calls: Call[]): Promise<TxResult>;
}

// ------------------------------------------------------------------ storage

export interface StorageInfo {
  id: 'device' | 'arweave' | 'ipfs';
  label: string;
  permanence: 'this-device' | 'permanent' | 'pinned';
  /** Can an object be deleted again? (Arweave: never) */
  deletable: boolean;
  note?: string;
}

export interface StorageAdapter {
  readonly info: StorageInfo;
  put(ciphertext: Blob, opts?: { onProgress?: (done: number, total: number) => void }): Promise<{ ref: string }>;
  get(ref: string): Promise<Blob>;
  remove?(ref: string): Promise<void>;
  /** Optional quota/credit status, user-facing text */
  status?(): Promise<string | null>;
}

// ------------------------------------------------------------------ identity

export interface IdentityProgress {
  stage: 'waiting-for-scan' | 'scanned' | 'generating-proof' | 'verifying' | 'done';
  url?: string;
}

export interface IdentityResult {
  /** what the user proved, for display only */
  disclosed: { ageOver18?: boolean; documentType?: string };
  /** ABI-encoded proof for IdentityRegistry.link() */
  chainProof: Hex;
  /** expected nullifier (for display / sanity check) */
  nullifier: Hex;
}

export interface IdentityAdapter {
  readonly id: 'mock' | 'zkpassport';
  readonly label: string;
  /** Services the user's data/metadata passes through (shown before starting) */
  readonly disclosures: string[];
  start(account: Hex, onProgress: (p: IdentityProgress) => void, signal?: AbortSignal): Promise<IdentityResult>;
}

/**
 * Stronger-than-cooperative revocation would need a key-release network (threshold decryption
 * gated by an on-chain condition). Interface only — see docs/ARCHITECTURE.md.
 */
export interface KeyReleaseAdapter {
  wrapForCondition(dek: Bytes, condition: { grantId: Hex; grantor: Hex }): Promise<Bytes>;
  release(wrapped: Bytes, condition: { grantId: Hex; grantor: Hex }): Promise<Bytes>;
}
