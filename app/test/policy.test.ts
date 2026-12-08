/** Build policy: which storage a build offers and which hosts its Content-Security-Policy allows. */
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, identityOf, storageOptionsOf } from '../src/policy';

const connectSrc = (csp: string) =>
  csp
    .split('; ')
    .find((d) => d.startsWith('connect-src'))!
    .split(' ')
    .slice(1);

describe('deployment policy', () => {
  it('demo builds use this browser only and connect nowhere', () => {
    expect(storageOptionsOf({})).toEqual(['device']);
    expect(connectSrc(contentSecurityPolicy({}))).toEqual(["'self'"]);
    expect(contentSecurityPolicy({})).toContain("object-src 'none'");
  });

  it('real networks allow only the configured endpoints', () => {
    const env = {
      VITE_NETWORK: 'base-sepolia',
      VITE_BUNDLER_URL: 'https://api.pimlico.io/v2/84532/rpc?apikey=public',
      VITE_STORAGE_OPTIONS: 'device,arweave',
    };
    const hosts = connectSrc(contentSecurityPolicy(env));
    expect(hosts).toEqual(expect.arrayContaining(["'self'", 'https://sepolia.base.org', 'https://api.pimlico.io', 'https://upload.ardrive.io']));
    expect(hosts.some((h) => h.includes('pinata') || h.includes('zkpassport'))).toBe(false);
    expect(hosts.join(' ')).not.toContain('apikey'); // origins only, never paths or keys
  });

  it('identity defaults: passport check on Base, simulation elsewhere', () => {
    expect(identityOf({ VITE_NETWORK: 'base' })).toBe('zkpassport');
    expect(identityOf({ VITE_NETWORK: 'base-sepolia' })).toBe('mock');
    expect(connectSrc(contentSecurityPolicy({ VITE_NETWORK: 'base', VITE_STORAGE_OPTIONS: 'device' }))).toContain('wss://bridge.zkpassport.id');
  });
});
