/**
 * Passkey-owned ERC-4337 smart account (Coinbase Smart Wallet v1.1, EntryPoint 0.6) with
 * sponsored execution through an ERC-7677 paymaster (Pimlico, CDP, ...).
 *
 * Owners at deployment: [recoveryOwner (EOA from Recovery Key), passkey (P-256)].
 *   - daily use signs with the passkey (ownerIndex 1, or the index of a passkey added later);
 *   - account recovery signs with the recovery owner (ownerIndex 0): it can keep working
 *     without any passkey, add a new passkey and remove lost ones.
 *
 * STATUS: implemented against viem 2.58.10 types; NOT exercised against a live bundler in
 * this repository's tests (needs API keys). See docs/ARCHITECTURE.md for the paymaster
 * drain risk of client-side keys and the recommended proxy.
 */
import { encodeFunctionData, http, type PublicClient, parseAbi } from 'viem';
import { createBundlerClient, createPaymasterClient, toCoinbaseSmartAccount, toWebAuthnAccount } from 'viem/account-abstraction';
import { privateKeyToAccount, toAccount } from 'viem/accounts';
import type { Hex } from '../../core/bytes';
import type { AccountAdapter, Call, TxResult } from '../types';
import type { StoredCredential } from './passkey';

export interface SponsorConfig {
  bundlerUrl: string;
  paymasterUrl?: string;
  /** e.g. { sponsorshipPolicyId: 'sp_...' } for Pimlico */
  paymasterContext?: Record<string, unknown>;
}

/** Address-only stand-in for the recovery owner (its key is not needed for daily use). */
function addressOnlyOwner(address: Hex) {
  const refuse = async (): Promise<never> => {
    throw new Error('Recovery owner key not loaded');
  };
  return toAccount({ address, signMessage: refuse, signTransaction: refuse, signTypedData: refuse });
}

export async function computeAccountAddress(client: PublicClient, recoveryOwner: Hex, passkeyPublicKey: Hex) {
  const account = await toCoinbaseSmartAccount({
    client,
    version: '1.1',
    owners: [addressOnlyOwner(recoveryOwner), toWebAuthnAccount({ credential: { id: 'discovery', publicKey: passkeyPublicKey } })],
    ownerIndex: 1,
  });
  return (await account.getAddress()) as Hex;
}

function makeSender(
  bundler: ReturnType<typeof createBundlerClient>,
  address: Hex,
  kind: AccountAdapter['kind'] = 'passkey-smart-account',
): AccountAdapter {
  return {
    kind,
    address,
    async sendCalls(calls: Call[]): Promise<TxResult> {
      const hash = await bundler.sendUserOperation({ calls: calls.map((c) => ({ to: c.to, data: c.data })) } as never);
      const receipt = await bundler.waitForUserOperationReceipt({ hash });
      if (!receipt.success) throw new Error('The operation was rejected by the network');
      return { txHash: receipt.receipt.transactionHash as Hex };
    },
  };
}

function bundlerFor(client: PublicClient, account: Awaited<ReturnType<typeof toCoinbaseSmartAccount>>, s: SponsorConfig) {
  return createBundlerClient({
    account,
    client,
    transport: http(s.bundlerUrl),
    ...(s.paymasterUrl
      ? {
          paymaster: createPaymasterClient({ transport: http(s.paymasterUrl) }),
          ...(s.paymasterContext ? { paymasterContext: s.paymasterContext } : {}),
        }
      : {}),
  });
}

/** Daily-use account: signs with the passkey. */
export async function passkeySmartAccount(client: PublicClient, cred: StoredCredential, sponsor: SponsorConfig): Promise<AccountAdapter> {
  const owner = toWebAuthnAccount({ credential: { id: cred.id, publicKey: cred.publicKey }, rpId: cred.rpId });
  if (cred.account && cred.ownerIndex !== undefined) {
    // Passkey added after deployment: the account exists, so the owners array only has to put
    // this passkey at its index (factory data is never used for a deployed account).
    const idx = cred.ownerIndex;
    const filler = addressOnlyOwner(cred.account);
    const account = await toCoinbaseSmartAccount({
      client,
      version: '1.1',
      owners: Array.from({ length: idx + 1 }, (_, i) => (i === idx ? owner : filler)),
      ownerIndex: idx,
      address: cred.account,
    });
    return makeSender(bundlerFor(client, account, sponsor), cred.account);
  }
  if (!cred.recoveryOwner) throw new Error('Passkey record is incomplete; unlock with your Recovery Key');
  const account = await toCoinbaseSmartAccount({
    client,
    version: '1.1',
    owners: [addressOnlyOwner(cred.recoveryOwner), owner],
    ownerIndex: 1,
  });
  return makeSender(bundlerFor(client, account, sponsor), (await account.getAddress()) as Hex);
}

/**
 * Recovery signer: the Recovery-Key-derived owner (index 0) of an EXISTING account. Used after
 * restoring with the Recovery Key on a device without a passkey, e.g. to add a new passkey.
 * The key lives in memory for this session only.
 */
export async function recoverySmartAccount(
  client: PublicClient,
  recoveryOwnerKey: Hex,
  address: Hex,
  sponsor: SponsorConfig,
): Promise<AccountAdapter> {
  const account = await toCoinbaseSmartAccount({
    client,
    version: '1.1',
    owners: [privateKeyToAccount(recoveryOwnerKey)],
    ownerIndex: 0,
    address,
  });
  return makeSender(bundlerFor(client, account, sponsor), address, 'recovery-key');
}

const multiOwnableAbi = parseAbi([
  'function addOwnerPublicKey(bytes32 x, bytes32 y)',
  'function removeOwnerAtIndex(uint256 index, bytes owner)',
  'function nextOwnerIndex() view returns (uint256)',
  'function ownerAtIndex(uint256 index) view returns (bytes)',
]);

const xyOf = (publicKey: Hex): [Hex, Hex] => {
  const xy = publicKey.slice(2);
  return [`0x${xy.slice(0, 64)}`, `0x${xy.slice(64, 128)}`];
};

export async function nextOwnerIndex(client: PublicClient, account: Hex): Promise<number> {
  return Number(await client.readContract({ address: account, abi: multiOwnableAbi, functionName: 'nextOwnerIndex' }));
}

async function owners(client: PublicClient, account: Hex): Promise<{ index: number; owner: Hex }[]> {
  const n = await nextOwnerIndex(client, account);
  const out: { index: number; owner: Hex }[] = [];
  for (let i = 0; i < n; i++) {
    const owner = (await client.readContract({
      address: account,
      abi: multiOwnableAbi,
      functionName: 'ownerAtIndex',
      args: [BigInt(i)],
    })) as Hex;
    if (owner !== '0x') out.push({ index: i, owner }); // removed owners read as empty bytes
  }
  return out;
}

/** Owner index of a passkey public key on a deployed account, or null. */
export async function findPasskeyOwnerIndex(client: PublicClient, account: Hex, publicKey: Hex): Promise<number | null> {
  const want = publicKey.toLowerCase();
  for (const o of await owners(client, account)) if (o.owner.toLowerCase() === want) return o.index;
  return null;
}

export function addPasskeyCall(account: Hex, publicKey: Hex): Call {
  return {
    to: account,
    data: encodeFunctionData({ abi: multiOwnableAbi, functionName: 'addOwnerPublicKey', args: xyOf(publicKey) }),
  };
}

/**
 * Calls removing every passkey owner except `keep` (and except address owners such as the
 * recovery owner). Used after a device was lost or stolen.
 */
export async function removeOtherPasskeysCalls(client: PublicClient, account: Hex, keep: Hex): Promise<Call[]> {
  return (await owners(client, account))
    .filter((o) => o.owner.length === 2 + 128 && o.owner.toLowerCase() !== keep.toLowerCase())
    .map((o) => ({
      to: account,
      data: encodeFunctionData({
        abi: multiOwnableAbi,
        functionName: 'removeOwnerAtIndex',
        args: [BigInt(o.index), o.owner],
      }),
    }));
}
