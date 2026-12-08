/**
 * Deployment policy derived from build-time env, shared by the app (src/config.ts) and the
 * build (vite.config.ts, which turns it into the Content-Security-Policy). Pure functions only.
 */
export type Env = Record<string, string | undefined>;
export type NetworkMode = 'demo' | 'local' | 'base-sepolia' | 'base';
export type StorageChoice = 'device' | 'arweave' | 'ipfs';
export type IdentityMode = 'mock' | 'zkpassport' | 'off';

const STORAGE: StorageChoice[] = ['device', 'arweave', 'ipfs'];

export const networkOf = (env: Env): NetworkMode => (env.VITE_NETWORK as NetworkMode) || 'demo';

export const DEFAULT_RPC: Record<NetworkMode, string> = {
  demo: '',
  local: 'http://127.0.0.1:8545',
  'base-sepolia': 'https://sepolia.base.org',
  base: 'https://mainnet.base.org',
};

/**
 * Backup options offered in Settings. A demo build simulates the ledger, so by default it must
 * not write to real permanent or third-party storage either.
 */
export function storageOptionsOf(env: Env): StorageChoice[] {
  const listed = (env.VITE_STORAGE_OPTIONS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is StorageChoice => (STORAGE as string[]).includes(s));
  if (listed.length) return listed;
  return networkOf(env) === 'demo' ? ['device'] : STORAGE;
}

export const identityOf = (env: Env): IdentityMode => (env.VITE_IDENTITY as IdentityMode) || (networkOf(env) === 'base' ? 'zkpassport' : 'mock');

const originOf = (u?: string) => {
  try {
    return u ? new URL(u.includes('://') ? u : `https://${u}`).origin : null;
  } catch {
    return null;
  }
};

/** Content-Security-Policy for a build: only the hosts this configuration actually talks to. */
export function contentSecurityPolicy(env: Env): string {
  const network = networkOf(env);
  const storage = storageOptionsOf(env);
  const connect = new Set<string>(["'self'"]);
  const add = (...hosts: (string | null | undefined)[]) => {
    for (const h of hosts) if (h) connect.add(h);
  };
  add(originOf(env.VITE_RPC_URL || DEFAULT_RPC[network]), originOf(env.VITE_BUNDLER_URL), originOf(env.VITE_PAYMASTER_URL));
  if (storage.includes('arweave')) {
    add('https://upload.ardrive.io', 'https://payment.ardrive.io', 'https://turbo-gateway.com', 'https://arweave.net', 'https://*.arweave.net');
  }
  if (storage.includes('ipfs')) {
    add(
      'https://uploads.pinata.cloud',
      'https://api.pinata.cloud',
      originOf(env.VITE_PINATA_GATEWAY || 'gateway.pinata.cloud'),
      originOf(env.VITE_PINATA_PRESIGN_URL),
    );
  }
  if (identityOf(env) === 'zkpassport') {
    // relay, registries, OPRF nodes and the proving library's reference-string downloads
    add(
      'https://*.zkpassport.id',
      'wss://bridge.zkpassport.id',
      'https://*.taceo.network',
      'https://crs.aztec-cdn.foundation',
      'https://crs.aztec-labs.com',
      'https://*.g.alchemy.com',
    );
  }
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${[...connect].join(' ')}`,
    "worker-src 'self' blob:",
    'frame-src blob:',
    "media-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}
