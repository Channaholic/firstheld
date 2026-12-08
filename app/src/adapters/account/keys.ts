/**
 * Deterministic secp256k1 keys derived via HKDF. Never shown to the user.
 *
 *  - recovery owner: HKDF(Recovery Key) → an owner of the smart account. With the printed
 *    Recovery Kit alone, a user who lost every passkey can sign, add a new passkey and remove
 *    the old one. No guardians, no backend.
 *  - vault signer (demo / local dev only): HKDF(VMK) → sends ledger writes in modes that have
 *    no smart account. Labelled DEV in the UI.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { privateKeyToAccount } from 'viem/accounts';
import { type Hex, toHex } from '../../core/bytes';
import { hkdfBytes } from '../../core/crypto/kdf';

async function deriveKey(ikm: Uint8Array, label: string): Promise<Hex> {
  for (let i = 0; i < 8; i++) {
    const k = await hkdfBytes(ikm, `${label}/${i}`);
    if (secp256k1.utils.isValidSecretKey(k)) return toHex(k) as Hex;
  }
  throw new Error('key derivation failed');
}

export const deriveRecoveryOwnerKey = (recoverySecret: Uint8Array) => deriveKey(recoverySecret, 'vaultmark/v1/recovery-owner');

export const deriveVaultSignerKey = (vmk: Uint8Array) => deriveKey(vmk, 'vaultmark/v1/dev-signer');

export async function recoveryOwnerAddress(recoverySecret: Uint8Array): Promise<Hex> {
  return privateKeyToAccount(await deriveRecoveryOwnerKey(recoverySecret)).address as Hex;
}

export async function vaultSignerAddress(vmk: Uint8Array): Promise<Hex> {
  return privateKeyToAccount(await deriveVaultSignerKey(vmk)).address as Hex;
}

/** Signs Arweave/Turbo data items for this vault (credits are recoverable with the vault). */
export const deriveStorageSignerKey = (vmk: Uint8Array) => deriveKey(vmk, 'vaultmark/v1/storage-signer');
