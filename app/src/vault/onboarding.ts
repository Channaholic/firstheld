/**
 * Create / unlock / restore a vault, and manage its passkeys.
 *
 * Unlock methods (any one opens the vault; see core/crypto/keyring.ts):
 *   passkey (PRF) · Recovery Key (printed kit) · device key (this browser, fallback)
 * The local "profile" caches the public keyring and account info for this browser only.
 *
 * Account control on smart-account networks (Base / Base Sepolia):
 *   owner 0 = recovery owner (derived from the Recovery Key), owner ≥1 = passkeys.
 *   Lost every passkey? Restore with Recovery Key + Vault ID → the session signs with the
 *   recovery owner → add a new passkey (optionally removing all others).
 */
import { deriveRecoveryOwnerKey, recoveryOwnerAddress } from '../adapters/account/keys';
import {
  createPasskey,
  decodeUserHandle,
  getAssertion,
  recoverPublicKeyCandidates,
  type StoredCredential,
  webauthnAvailable,
} from '../adapters/account/passkey';
import {
  addPasskeyCall,
  computeAccountAddress,
  findPasskeyOwnerIndex,
  nextOwnerIndex,
  recoverySmartAccount,
  removeOtherPasskeysCalls,
} from '../adapters/account/smartAccount';
import { createKv } from '../adapters/kv';
import type { AccountAdapter } from '../adapters/types';
import type { AppConfig, UserSettings } from '../config';
import { type Bytes, type Hex, randomBytes, toB64u } from '../core/bytes';
import {
  addEntry,
  deriveVaultKeys,
  emptyKeyring,
  generateVmk,
  type Keyring,
  mergeKeyrings,
  parseKeyring,
  serializeKeyring,
  unlockWith,
  unwrapEntry,
} from '../core/crypto/keyring';
import { generateRecoveryKey, parseRecoveryKey } from '../core/crypto/recovery';
import { VaultSession } from './session';
import { accountFor, identityFor, ledgerFor, needsSmartAccount, publicClient, storageFor, storageForRef } from './wiring';

export interface Profile {
  v: 1;
  network: AppConfig['network'];
  address: Hex;
  createdAt: number;
  keyring: Keyring;
  credential?: StoredCredential;
  deviceKeyId?: string;
}

const kv = createKv('firstheld-profile');

export const loadProfile = (c: AppConfig) => kv.get<Profile>(`profile:${c.network}`);
const saveProfile = (p: Profile) => kv.set(`profile:${p.network}`, p);
export const forgetThisDevice = async (c: AppConfig) => {
  const p = await loadProfile(c);
  if (p?.deviceKeyId) await kv.del(`devicekey:${p.deviceKeyId}`);
  await kv.del(`profile:${c.network}`);
};

async function newDeviceKey(): Promise<{ id: string; key: CryptoKey }> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const id = toB64u(randomBytes(12));
  await kv.set(`devicekey:${id}`, key);
  return { id, key };
}

async function openSession(
  c: AppConfig,
  s: UserSettings,
  vmk: Bytes,
  keyring: Keyring,
  opts: { credential?: StoredCredential | undefined; address?: Hex; account?: AccountAdapter } = {},
) {
  const keys = await deriveVaultKeys(vmk);
  const account = opts.account ?? (await accountFor(c, vmk, opts.credential, opts.address));
  const ledger = ledgerFor(c, account);
  return new VaultSession({
    ledger,
    account,
    storage: storageFor(s.storage, s, c, vmk),
    storageForRef: (ref) => storageForRef(ref, s, c, vmk),
    identity: identityFor(c),
    keys,
    keyring,
    ...(opts.credential ? { credential: opts.credential } : {}),
    appBaseUrl: typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : 'http://localhost/',
  });
}

export type CreateStep = 'keys' | 'passkey' | 'account' | 'publishing' | 'done';

export async function createVault(
  c: AppConfig,
  s: UserSettings,
  opts: { usePasskey: boolean; name: string },
  onStep: (s: CreateStep) => void,
): Promise<{ session: VaultSession; recoveryKey: string; address: Hex; warnings: string[] }> {
  const warnings: string[] = [];
  onStep('keys');
  const vmk = generateVmk();
  const rk = await generateRecoveryKey();
  let keyring = await addEntry(emptyKeyring(), vmk, { type: 'recovery-key', id: 'recovery' }, rk.secret);

  let credential: StoredCredential | undefined;
  if (opts.usePasskey) {
    onStep('passkey');
    const { credential: cred, prf } = await createPasskey({
      rpId: c.rpId,
      rpName: 'Firstheld',
      userName: opts.name || 'My vault',
      handle: { kind: 'first', recoveryOwner: await recoveryOwnerAddress(rk.secret) },
    });
    credential = cred;
    if (prf) keyring = await addEntry(keyring, vmk, { type: 'passkey-prf', id: cred.id, label: 'Passkey' }, prf);
    else
      warnings.push(
        'Your passkey provider does not support key derivation (PRF). This browser keeps a device key instead; on other devices use your Recovery Key.',
      );
  } else if (needsSmartAccount(c)) {
    throw new Error('A passkey is required on this network.');
  }

  let deviceKeyId: string | undefined;
  if (!keyring.entries.some((e) => e.type === 'passkey-prf')) {
    const dk = await newDeviceKey();
    deviceKeyId = dk.id;
    keyring = await addEntry(keyring, vmk, { type: 'device-key', id: dk.id, label: 'This browser' }, dk.key);
  }

  onStep('account');
  const session = await openSession(c, s, vmk, keyring, { credential });
  onStep('publishing');
  await session.ctx.ledger.setKeyring(serializeKeyring(keyring, { syncableOnly: true }));
  await saveProfile({
    v: 1,
    network: c.network,
    address: session.address,
    createdAt: Date.now(),
    keyring,
    ...(credential ? { credential } : {}),
    ...(deviceKeyId ? { deviceKeyId } : {}),
  });
  onStep('done');
  return { session, recoveryKey: rk.formatted, address: session.address, warnings };
}

export async function unlockWithDevice(c: AppConfig, s: UserSettings, p: Profile) {
  if (!p.deviceKeyId) throw new Error('No device key on this browser');
  const key = await kv.get<CryptoKey>(`devicekey:${p.deviceKeyId}`);
  const entry = p.keyring.entries.find((x) => x.type === 'device-key' && x.id === p.deviceKeyId);
  if (!key || !entry) throw new Error('Device key missing — use your passkey or Recovery Key');
  const vmk = await unwrapEntry(entry, key);
  return openSession(c, s, vmk, p.keyring, { credential: p.credential, address: p.address });
}

export async function unlockWithPasskey(c: AppConfig, s: UserSettings, p: Profile) {
  if (!p.credential) throw new Error('No passkey registered on this browser');
  const a = await getAssertion({ rpId: p.credential.rpId, credentialId: p.credential.id });
  if (!a.prf) throw new Error('Your passkey did not return a key (PRF unsupported here). Use your Recovery Key.');
  const vmk = await unlockWith(p.keyring, 'passkey-prf', a.prf, p.credential.id);
  return openSession(c, s, vmk, p.keyring, { credential: p.credential, address: p.address });
}

/** Fresh device, synced passkey only: discover the account, fetch its keyring, unlock. */
export async function restoreWithPasskey(c: AppConfig, s: UserSettings) {
  if (!webauthnAvailable()) throw new Error('Passkeys are not available in this browser');
  if (!needsSmartAccount(c)) throw new Error('In this mode, restore with your Recovery Key and Vault ID.');
  const a = await getAssertion({ rpId: c.rpId });
  if (!a.prf) throw new Error('Your passkey did not return a key (PRF unsupported here). Use your Recovery Key.');
  const handle = decodeUserHandle(a.userHandle);
  if (!handle) throw new Error('This passkey was not created by Firstheld');
  const client = publicClient(c);
  const reader = ledgerFor(c, null);
  for (const publicKey of await recoverPublicKeyCandidates(a)) {
    let address: Hex;
    let credential: StoredCredential;
    if (handle.kind === 'first') {
      address = await computeAccountAddress(client, handle.recoveryOwner, publicKey);
      credential = { id: a.credentialId, publicKey, rpId: c.rpId, recoveryOwner: handle.recoveryOwner };
    } else {
      const ownerIndex = await findPasskeyOwnerIndex(client, handle.account, publicKey);
      if (ownerIndex === null) continue;
      address = handle.account;
      credential = { id: a.credentialId, publicKey, rpId: c.rpId, account: address, ownerIndex };
    }
    const blob = await reader.getKeyring(address);
    if (!blob) continue;
    const keyring = parseKeyring(blob);
    const vmk = await unlockWith(keyring, 'passkey-prf', a.prf, a.credentialId);
    await saveProfile({ v: 1, network: c.network, address, createdAt: Date.now(), keyring, credential });
    return openSession(c, s, vmk, keyring, { credential, address });
  }
  throw new Error('No vault found for this passkey on this network');
}

/**
 * Recovery Key + Vault ID (both on the printed Recovery Kit). On smart-account networks
 * without a passkey on this device, the session signs with the recovery owner for as long as
 * it is open; the UI then offers to add a passkey.
 */
export async function restoreWithRecoveryKey(c: AppConfig, s: UserSettings, input: string, vaultId: Hex) {
  const secret = await parseRecoveryKey(input);
  const local = await loadProfile(c);
  const sameVault = local?.address.toLowerCase() === vaultId.toLowerCase();
  const blob = await ledgerFor(c, null).getKeyring(vaultId);
  let keyring = blob ? parseKeyring(blob) : sameVault ? local!.keyring : null;
  if (!keyring) throw new Error('No vault found for this Vault ID on this network');
  if (sameVault && local) keyring = mergeKeyrings(keyring, local.keyring);
  const vmk = await unlockWith(keyring, 'recovery-key', secret);
  const credential = sameVault ? local?.credential : undefined;

  let account: AccountAdapter | undefined;
  if (needsSmartAccount(c) && !credential) {
    if (!c.sponsor) throw new Error('This app build has no transaction sponsor configured.');
    account = await recoverySmartAccount(publicClient(c), await deriveRecoveryOwnerKey(secret), vaultId, c.sponsor);
  }
  // Remember this browser with a device key so the next unlock is one click.
  const dk = await newDeviceKey();
  keyring = await addEntry(keyring, vmk, { type: 'device-key', id: dk.id, label: 'This browser' }, dk.key);
  const session = await openSession(c, s, vmk, keyring, {
    credential,
    address: vaultId,
    ...(account ? { account } : {}),
  });
  if (session.address.toLowerCase() !== vaultId.toLowerCase()) {
    throw new Error('Recovery Key and Vault ID do not belong together');
  }
  await saveProfile({
    v: 1,
    network: c.network,
    address: session.address,
    createdAt: Date.now(),
    keyring,
    ...(credential ? { credential } : {}),
    deviceKeyId: dk.id,
  });
  return session;
}

/**
 * Register a new passkey for this vault: an unlock method everywhere (PRF), and on
 * smart-account networks also a new account owner. `removeOthers` removes every other
 * passkey from the account and the keyring (lost or stolen device).
 *
 * Note: a passkey that was STOLEN could already have unwrapped the master key from the public
 * keyring history; removing it stops future account control, not past decryption. See
 * docs/THREAT_MODEL.md › Key recovery limits.
 */
export async function addPasskey(
  c: AppConfig,
  s: UserSettings,
  session: VaultSession,
  opts: { name: string; removeOthers: boolean },
): Promise<{ session: VaultSession; warnings: string[] }> {
  if (session.ctx.account.kind === 'read-only') {
    throw new Error('Unlock with your Recovery Key first; this device cannot change your account yet.');
  }
  const warnings: string[] = [];
  const vmk = session.ctx.keys.vmk;
  const { credential: cred, prf } = await createPasskey({
    rpId: c.rpId,
    rpName: 'Firstheld',
    userName: opts.name || 'My vault',
    handle: { kind: 'added', account: session.address },
  });
  let credential: StoredCredential = { ...cred, label: opts.name || 'Passkey' };

  let keyring = session.ctx.keyring;
  if (opts.removeOthers) keyring = { ...keyring, entries: keyring.entries.filter((e) => e.type !== 'passkey-prf') };
  if (prf) keyring = await addEntry(keyring, vmk, { type: 'passkey-prf', id: cred.id, label: opts.name || 'Passkey' }, prf);
  else warnings.push('This passkey cannot unlock the vault by itself (no PRF support). Keep your Recovery Key at hand.');
  // Publish the keyring while the current signer is still an owner.
  await session.ctx.ledger.setKeyring(serializeKeyring(keyring, { syncableOnly: true }));

  if (needsSmartAccount(c)) {
    const client = publicClient(c);
    const ownerIndex = await nextOwnerIndex(client, session.address);
    const calls = [addPasskeyCall(session.address, cred.publicKey)];
    if (opts.removeOthers) calls.push(...(await removeOtherPasskeysCalls(client, session.address, cred.publicKey)));
    await session.ctx.account.sendCalls(calls);
    credential = { ...credential, account: session.address, ownerIndex };
  }

  const local = await loadProfile(c);
  const deviceKeyId = local?.address.toLowerCase() === session.address.toLowerCase() ? local.deviceKeyId : undefined;
  const localKeyring = deviceKeyId ? mergeKeyrings(keyring, local!.keyring) : keyring;
  await saveProfile({
    v: 1,
    network: c.network,
    address: session.address,
    createdAt: local?.createdAt ?? Date.now(),
    keyring: opts.removeOthers
      ? { ...localKeyring, entries: localKeyring.entries.filter((e) => e.type !== 'passkey-prf' || e.id === cred.id) }
      : localKeyring,
    credential,
    ...(deviceKeyId ? { deviceKeyId } : {}),
  });
  const next = await openSession(c, s, vmk, keyring, { credential, address: session.address });
  return { session: next, warnings };
}
