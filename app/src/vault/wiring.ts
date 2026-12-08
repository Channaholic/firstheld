/** Builds concrete adapters from configuration. The only place that knows about providers. */
import { type Chain, createPublicClient, http, type PublicClient } from 'viem';
import { base, baseSepolia, foundry } from 'viem/chains';
import { deriveStorageSignerKey, deriveVaultSignerKey, vaultSignerAddress } from '../adapters/account/keys';
import { DemoAccount, DevKeyAccount, ReadOnlyAccount } from '../adapters/account/local';
import type { StoredCredential } from '../adapters/account/passkey';
import { passkeySmartAccount } from '../adapters/account/smartAccount';
import { MockIdentity } from '../adapters/identity/mock';
import { ZkPassportIdentity } from '../adapters/identity/zkpassport';
import { EvmLedger } from '../adapters/ledger/evm';
import { SimulatedLedger } from '../adapters/ledger/simulated';
import { ArweaveTurboStorage } from '../adapters/storage/arweave';
import { DeviceStorage } from '../adapters/storage/device';
import { PinataStorage } from '../adapters/storage/pinata';
import type { AccountAdapter, IdentityAdapter, Ledger, StorageAdapter } from '../adapters/types';
import { type AppConfig, NETWORK_LABEL, type StorageChoice, type UserSettings } from '../config';
import type { Bytes, Hex } from '../core/bytes';

const CHAINS: Record<Exclude<AppConfig['network'], 'demo'>, { chain: Chain; explorer?: string }> = {
  local: { chain: foundry },
  'base-sepolia': { chain: baseSepolia, explorer: 'https://sepolia.basescan.org' },
  base: { chain: base, explorer: 'https://basescan.org' },
};

let clientCache: PublicClient | null = null;
export const needsSmartAccount = (c: AppConfig) => c.network === 'base' || c.network === 'base-sepolia';

export function publicClient(c: AppConfig): PublicClient {
  if (c.network === 'demo') throw new Error('No chain client in demo mode');
  if (!clientCache) clientCache = createPublicClient({ chain: CHAINS[c.network].chain, transport: http(c.rpcUrl) }) as PublicClient;
  return clientCache;
}

export function ledgerFor(c: AppConfig, account: AccountAdapter | null): Ledger {
  if (c.network === 'demo') return new SimulatedLedger(account?.address ?? null);
  if (!c.deployment) throw new Error('This app build has no contract addresses configured.');
  const meta = CHAINS[c.network];
  return new EvmLedger(
    publicClient(c),
    c.deployment,
    { name: NETWORK_LABEL[c.network], testnet: c.network !== 'base', ...(meta.explorer ? { explorer: meta.explorer } : {}) },
    account,
  );
}

/**
 * @param knownAddress  smart-account networks without a passkey on this device: the vault's
 *                      address, opened read-only (files can be decrypted and exported).
 */
export async function accountFor(c: AppConfig, vmk: Bytes, credential?: StoredCredential, knownAddress?: Hex): Promise<AccountAdapter> {
  switch (c.network) {
    case 'demo':
      return new DemoAccount(await vaultSignerAddress(vmk));
    case 'local':
      return new DevKeyAccount(await deriveVaultSignerKey(vmk), foundry, c.rpcUrl);
    default:
      if (!credential && knownAddress) return new ReadOnlyAccount(knownAddress);
      if (!credential) throw new Error('A passkey is required on this network.');
      if (!c.sponsor) throw new Error('No bundler/paymaster configured for this build.');
      return passkeySmartAccount(publicClient(c), credential, c.sponsor);
  }
}

export function storageFor(choice: StorageChoice, s: UserSettings, c: AppConfig, vmk: Bytes): StorageAdapter {
  switch (choice) {
    case 'arweave':
      return new ArweaveTurboStorage(() => deriveStorageSignerKey(vmk));
    case 'ipfs':
      return new PinataStorage({
        gateway: c.pinata.gateway,
        ...(s.pinataJwt ? { jwt: s.pinataJwt } : {}),
        ...(c.pinata.presignUrl ? { presignUrl: c.pinata.presignUrl } : {}),
      });
    default:
      return new DeviceStorage();
  }
}

/** Storage able to READ any ref (share viewer / export), whatever the current upload choice. */
export function storageForRef(ref: string, s: UserSettings, c: AppConfig, vmk?: Bytes): StorageAdapter {
  if (ref.startsWith('ar://'))
    return new ArweaveTurboStorage(async () => {
      if (!vmk) throw new Error('read-only');
      return deriveStorageSignerKey(vmk);
    });
  if (ref.startsWith('ipfs://')) return new PinataStorage({ gateway: c.pinata.gateway, jwt: s.pinataJwt ?? 'read-only' });
  return new DeviceStorage();
}

export function identityFor(c: AppConfig): IdentityAdapter | null {
  if (c.identity === 'off') return null;
  if (c.identity === 'mock') return new MockIdentity();
  return new ZkPassportIdentity({
    domain: c.zkpassport.domain,
    scope: c.zkpassport.scope,
    chain: c.network === 'base' ? 'base' : 'ethereum_sepolia',
    rpcUrl: c.rpcUrl,
    nullifier: c.zkpassport.nullifier,
    devMode: c.zkpassport.devMode,
  });
}
