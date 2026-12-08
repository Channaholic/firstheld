/**
 * DEV ONLY: simulates the identity flow and produces the MockIdentityVerifier encoding
 * abi.encode(address account, bytes32 nullifier). Verifies nothing about any real person.
 */
import { encodeAbiParameters, keccak256, toBytes } from 'viem';
import type { Hex } from '../../core/bytes';
import type { IdentityAdapter, IdentityProgress, IdentityResult } from '../types';

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new Error('Cancelled'));
    });
  });

export class MockIdentity implements IdentityAdapter {
  readonly id = 'mock' as const;
  readonly label = 'Simulated passport check (development only)';
  readonly disclosures = ['Nothing leaves this browser. No real document is checked.'];

  async start(account: Hex, onProgress: (p: IdentityProgress) => void, signal?: AbortSignal): Promise<IdentityResult> {
    onProgress({ stage: 'waiting-for-scan', url: `https://example.invalid/mock-scan?acct=${account}` });
    await wait(1200, signal);
    onProgress({ stage: 'scanned' });
    await wait(800, signal);
    onProgress({ stage: 'generating-proof' });
    await wait(1200, signal);
    const nullifier = keccak256(toBytes(`firstheld-mock-document:${account.toLowerCase()}`)) as Hex;
    const chainProof = encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [account, nullifier]) as Hex;
    onProgress({ stage: 'done' });
    return { disclosed: { documentType: 'simulated passport' }, chainProof, nullifier };
  }
}
