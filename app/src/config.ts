/**
 * Build-time configuration (Vite env, see .env.example) + user-editable settings (stored on
 * this device). No secrets belong in VITE_* variables: they end up in the public bundle.
 */
import type { Hex } from './core/bytes';
import { DEFAULT_RPC, type IdentityMode, identityOf, type NetworkMode, networkOf, type StorageChoice, storageOptionsOf } from './policy';

export type { NetworkMode, StorageChoice };

export interface AppConfig {
  network: NetworkMode;
  rpcUrl: string;
  deployment: {
    proofRegistry: Hex;
    accessGrants: Hex;
    keyringRegistry: Hex;
    identityRegistry?: Hex;
  } | null;
  sponsor: { bundlerUrl: string; paymasterUrl?: string; paymasterContext?: Record<string, unknown> } | null;
  rpId: string;
  identity: IdentityMode;
  zkpassport: { domain: string; scope: string; nullifier: 'salted' | 'non-salted'; devMode: boolean };
  pinata: { gateway: string; presignUrl?: string };
  /** backup options offered in Settings (demo builds: this browser only) */
  storageOptions: StorageChoice[];
  defaultStorage: StorageChoice;
}

const env = import.meta.env as Record<string, string | undefined>;

const addr = (v?: string) => (v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as Hex) : undefined);

export function loadConfig(): AppConfig {
  const network = networkOf(env);
  const storageOptions = storageOptionsOf(env);
  const wanted = env.VITE_STORAGE as StorageChoice | undefined;
  const proofRegistry = addr(env.VITE_PROOF_REGISTRY);
  const accessGrants = addr(env.VITE_ACCESS_GRANTS);
  const keyringRegistry = addr(env.VITE_KEYRING_REGISTRY);
  const identityRegistry = addr(env.VITE_IDENTITY_REGISTRY);
  let ctx: Record<string, unknown> | undefined;
  try {
    ctx = env.VITE_PAYMASTER_CONTEXT ? JSON.parse(env.VITE_PAYMASTER_CONTEXT) : undefined;
  } catch {
    ctx = undefined;
  }
  return {
    network,
    rpcUrl: env.VITE_RPC_URL || DEFAULT_RPC[network],
    deployment:
      proofRegistry && accessGrants && keyringRegistry
        ? { proofRegistry, accessGrants, keyringRegistry, ...(identityRegistry ? { identityRegistry } : {}) }
        : null,
    sponsor: env.VITE_BUNDLER_URL
      ? {
          bundlerUrl: env.VITE_BUNDLER_URL,
          ...(env.VITE_PAYMASTER_URL ? { paymasterUrl: env.VITE_PAYMASTER_URL } : {}),
          ...(ctx ? { paymasterContext: ctx } : {}),
        }
      : null,
    rpId: env.VITE_RP_ID || (typeof location !== 'undefined' ? location.hostname : 'localhost'),
    identity: identityOf(env),
    zkpassport: {
      domain: env.VITE_ZKPASSPORT_DOMAIN || (typeof location !== 'undefined' ? location.hostname : ''),
      scope: env.VITE_ZKPASSPORT_SCOPE || 'vaultmark-idlink-v1',
      nullifier: env.VITE_ZKPASSPORT_NULLIFIER === 'non-salted' ? 'non-salted' : 'salted',
      devMode: env.VITE_ZKPASSPORT_DEV === 'true',
    },
    pinata: {
      gateway: env.VITE_PINATA_GATEWAY || 'gateway.pinata.cloud',
      ...(env.VITE_PINATA_PRESIGN_URL ? { presignUrl: env.VITE_PINATA_PRESIGN_URL } : {}),
    },
    storageOptions,
    defaultStorage: wanted && storageOptions.includes(wanted) ? wanted : (storageOptions[0] ?? 'device'),
  };
}

export function configProblems(c: AppConfig): string[] {
  const p: string[] = [];
  if (c.network !== 'demo' && !c.deployment) p.push('Contract addresses are missing (VITE_PROOF_REGISTRY, …).');
  if ((c.network === 'base' || c.network === 'base-sepolia') && !c.sponsor) {
    p.push('A bundler/paymaster URL is required for passkey accounts (VITE_BUNDLER_URL).');
  }
  return p;
}

export const NETWORK_LABEL: Record<NetworkMode, string> = {
  demo: 'Demo (this browser only)',
  local: 'Local development network',
  'base-sepolia': 'Base Sepolia (test network)',
  base: 'Base',
};

// ------------------------------------------------------------------ user settings

export interface UserSettings {
  storage: StorageChoice;
  pinataJwt?: string;
}

const SETTINGS_KEY = 'vaultmark:settings:v1';

export function loadSettings(c: AppConfig): UserSettings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<UserSettings>;
    const storage = s.storage && c.storageOptions.includes(s.storage) ? s.storage : c.defaultStorage;
    return { storage, ...(s.pinataJwt ? { pinataJwt: s.pinataJwt } : {}) };
  } catch {
    return { storage: c.defaultStorage };
  }
}

export function saveSettings(s: UserSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
