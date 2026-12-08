# Architecture

## 1. Overview

```
 Browser (all plaintext and keys live here)                          Outside the device
 ┌──────────────────────────────────────────────────────────┐
 │ UI (React, hash routes)                                  │
 │   │                                                      │
 │ VaultSession ── core/ (pure, tested)                      │
 │   │   hash · commitment · VMF1 encrypt · metadata · PDF   │
 │   │                                                      │
 │   ├─ Ledger adapter ─────── commitments, encrypted ──────┼──▶ ProofRegistry / AccessGrants /
 │   │                         metadata, grants, keyring    │    KeyringRegistry / IdentityRegistry
 │   ├─ Account adapter ────── sponsored operations ────────┼──▶ bundler + paymaster (ERC-4337)
 │   ├─ Storage adapter ────── ciphertext only ─────────────┼──▶ this browser | Arweave (Turbo) | IPFS (Pinata)
 │   └─ Identity adapter ───── ZK proof (no document data) ─┼──▶ ZKPassport app / relay / prover
 └──────────────────────────────────────────────────────────┘
```

**Rule:** nothing that leaves the device is plaintext file content, readable metadata, or key
material. The only exceptions are the user's deliberate actions: a share link carries one file's
key, and an export archive contains readable proof files (both say so in the UI).

There is no Vaultmark backend. The app is static files. Optional infrastructure that operators
run (a paymaster proxy, a Pinata presign function) never sees keys or plaintext.

## 2. Modules

| Layer | Path | Responsibility |
|---|---|---|
| Core | `app/src/core/` | Pure functions with no I/O: byte helpers, AES-GCM, HKDF, the VMF1 container, keyring, Recovery Key, commitments and Merkle trees, metadata, proof bundles, PDF signature inspection, share-link encoding |
| Adapters | `app/src/adapters/` | Interfaces in `types.ts` (`Ledger`, `AccountAdapter`, `StorageAdapter`, `IdentityAdapter`, `KeyReleaseAdapter`) plus one implementation per provider |
| Vault | `app/src/vault/` | `session.ts` (an unlocked vault: add, list, decrypt, share, rotate, folder proofs, identity), `onboarding.ts` (create, unlock, restore, passkeys), `wiring.ts` (configuration → adapters; the only place that knows providers), `export.ts` |
| UI | `app/src/ui/` | React views in an iOS-style design system (`styles.css`, `components/ui.tsx`). Public routes `#/verify` and `#/s/<link>` work without a vault |
| Web app | `app/src/pwa.ts`, `app/build/sw.template.js`, `app/public/manifest.webmanifest` | Installable app: offline app shell, update prompt, install instructions, persistent-storage request. `app/src/policy.ts` derives each build's storage options and Content-Security-Policy |
| Tools | `app/tools/` | Dependency-free Node scripts shipped inside every export. `vaultmark-decrypt.mjs` doubles as the format specification |
| Contracts | `contracts/src/` | Four minimal registries + identity adapters (Solidity 0.8.28, no upgradeability, no admin) |

Adding a provider means implementing one interface and adding one case in `wiring.ts`.

## 3. Data formats

### Commitment (what goes on the ledger)

```
commitment = SHA-256( "VAULTMARK-v1" || owner (20 bytes) || salt (32) || SHA-256(file) (32) )
salt       = HMAC-SHA-256( saltKey, "commitment-salt" || fileHash )      (deterministic per vault)
           = 0x00…00 for a "public proof"
```

- **The owner is bound in:** someone copying a commitment from the mempool proves nothing for
  their own account.
- **The salt is secret:** an observer who has a candidate file cannot test whether a vault
  holds it (no "confirmation of file" attack). Public proofs opt out, so that anyone holding the
  file can find the proof.
- The salt is deterministic, so adding the same file twice is detected.
- Test vector (shared by the Solidity and TypeScript tests): owner `0x11…11`, salt `0x22…22`,
  fileHash `sha256("hello")` → `0xf057cb558b0d60a4003a980e9d661ff4801951ec0e49f413be5bcfd0a8e718a0`.

**Folder proofs (mode 2)** anchor a Merkle root over per-file commitments: sorted-pair SHA-256,
and an odd node is promoted unchanged. The file list (paths, sizes, hashes, salts, Merkle paths)
is stored as an encrypted manifest. Each file can be proven alone with its Merkle path, without
revealing its siblings.

### Anchor record (ProofRegistry)

`owner, timestamp, mode (0 proof-only, 1 vault, 2 folder), flags, blockNumber, metadataBlock, identity`.

- `flags` are **client-reported** and not verified on-chain: PDF has signatures (1), signatures
  intact (2), public proof (4), identity linked (8).
- `identity` is stamped by the contract from IdentityRegistry at anchoring time, so it is not
  client-reported.
- Encrypted metadata is emitted in the `Anchored` / `MetadataUpdated` events and is not stored.
  `metadataBlock` lets readers fetch the latest metadata with a single-block log query, which
  avoids provider `getLogs` range limits.

### Encrypted metadata

JSON (`FileMetadata` in `core/proof/metadata.ts`): name, MIME type, size, tags, note, fileHash,
salt, the storage pointer **including the per-file key (DEK)**, a PDF signature summary, and for
folders the manifest pointer.

- Encrypted with AES-256-GCM under `metadataKey`, AAD = the commitment.
- Padded with spaces to a multiple of 256 bytes, and capped at 4 096 bytes on-chain.

### VMF1 container (file ciphertext)

```
header (16 B) = "VMF1" | version 1 | chunkLog2 | noncePrefix (7 B) | 3 reserved   (= AAD of every chunk)
chunk i       = AES-256-GCM(contentKey, iv = noncePrefix || u32be(i) || lastFlag, plaintext chunk)
plaintext     = u64be(length) || file || Padmé padding
contentKey    = HKDF(DEK, "vaultmark/v1/content")        DEK = 32 random bytes per file (and per rotation)
```

- The counter in the IV rejects reordering, and the last-chunk flag rejects truncation.
- Default chunk size is 1 MiB, so memory use stays flat for large files.
- Padmé padding hides exact sizes (≤ 12 % overhead).

### Keyring (KeyringRegistry, ≤ 2 KiB)

```
{ v: 1, entries: [ { type: "recovery-key" | "passkey-prf", id, salt, wrapped, createdAt } ] }
wrapped = AES-256-GCM(KEK, VMK, aad = "vaultmark/v1/keyring/<type>/<id>")
KEK     = HKDF(secret, salt, "vaultmark/v1/kek/<type>")
```

- Device-key entries and user-chosen labels are **never published**. They exist only in the local
  profile.
- The public keyring is what lets a new device restore with a synced passkey, or with Recovery
  Key + Vault ID, without any server.

### Share link

`https://<app>/#/s/<base64url(JSON {v, net, o, c, r, k, t, n, m, h})>`. The fields are chain id,
owner, commitment, storage ref, DEK, link token, name, MIME type and plaintext hash.

- The fragment is never sent to servers, and the page sets `referrer: no-referrer`.
- `grantId = keccak256(token)` is recorded in AccessGrants with an expiry and can be revoked.
- The viewer checks the grant (grantor = owner, not revoked, not expired), decrypts, and checks
  the plaintext against `h`.

### Proof bundle (`*.proof.json`)

Contains the statement, network and registry, owner, file hash, salt, commitment, the anchor
record, an optional Merkle path, an optional PDF summary (labelled client-reported), and
step-by-step verification commands (`sha256sum`, `cast call verify(...)`).
`app/test/evm.e2e.test.ts` runs these commands against a real chain.

### Export archive

`vault/keyring.json`, `vault/anchors.json` (records + encrypted metadata), `vault/blobs/*.vmf`,
`proofs/**.proof.json`, `tools/vaultmark-{decrypt,verify}.mjs`, `README.md`.
`node tools/vaultmark-decrypt.mjs <dir>` needs only the Recovery Key (tested).

### Arweave upload (ANS-104 data item)

Arweave backups are uploaded without any Arweave or Turbo SDK. `adapters/storage/ans104.ts`
builds the envelope and `adapters/storage/arweave.ts` talks to Turbo's HTTP API with `fetch`.

- **Envelope:** an ANS-104 data item with signature type 3 (Ethereum). Layout, little-endian:
  `u16 type=3 | signature 65 | owner 65 (uncompressed public key) | target flag 0 | anchor flag 0
  | u64 tag count | u64 tag bytes | tags (Avro) | VMF1 ciphertext`.
- **The only tag** is `Content-Type: application/octet-stream`.
- **Signature:** EIP-191 `personal_sign` (viem) over the SHA-384 deep hash of
  `["dataitem","1","3", owner, target, anchor, tags, data]`. The data is hashed in 4 MiB slices,
  so large files are never held in memory whole.
- **ID:** `base64url(SHA-256(signature))`. The client checks that the ID Turbo returns is the
  one it computed.
- **Signer:** the vault's `storage-signer` key (§4).
- **Requests:**
  - Items up to 10 MiB: one `POST /v1/tx/ethereum`.
  - Larger items: chunked upload (version 2) in 5 MiB parts, then finalize, then the status is
    polled until `FINALIZED`.
  - Credit: `GET /v1/account/balance/ethereum` and `/v1/account/free` on the payment service.
  - Card top-up: `GET /v1/top-up/checkout-session/<address>/usd/<cents>`.
  - Unlike the SDK, the client sends no `x-turbo-source-*` identification headers.
- **Conformance:** before the SDK was removed, items from `ans104.ts` were compared byte for
  byte with `@dha-team/arbundles` 1.2.0 (four cases, up to 9 MiB, multi-byte UTF-8 tags) and
  passed its `DataItem.verify`. The SDK's own upload, credit and checkout requests were captured
  and matched ours: same URLs, same body bytes. `test/ans104.test.ts` pins the reference vector;
  `test/turbo.test.ts` runs the request flows against a fake service.

## 4. Key hierarchy

```
Recovery Key (160-bit, Crockford base32 + 20-bit checksum, printed)
 ├─ KEK ─ wraps ─▶ VMK (Vault Master Key, 32 random bytes)
 └─ HKDF "recovery-owner" ─▶ secp256k1 key = owner #0 of the smart account

Passkey ── PRF(sha256("vaultmark/v1/prf-input")) ─▶ KEK ─ wraps ─▶ VMK
       └── P-256 key = owner #1.. of the smart account (signs operations)

Device key (non-extractable AES key in IndexedDB, this browser only) ─ wraps ─▶ VMK

VMK ─ HKDF ─┬─ "metadata"        AES key: per-anchor metadata
            ├─ "salt"            HMAC key: commitment salts
            ├─ "storage-signer"  secp256k1 key that signs Arweave uploads (pays with Turbo credit)
            ├─ "dev-signer"      local anvil account (local mode only)
            └─ "local-cache"     reserved
per file: DEK (random) ─ HKDF "content" ─▶ VMF1 content key      (DEK lives in encrypted metadata)
```

The **identity document is never a key source**. An expired or lost passport cannot lock anyone
out, and the nullifier reveals nothing that helps decryption.

## 5. Accounts, passkeys and recovery

| Network | Account | Who signs |
|---|---|---|
| demo | simulated address (from VMK) | nobody (simulated ledger) |
| local | EOA from VMK (`dev-signer`), auto-funded on chain 31337 only | the VMK-derived key |
| base-sepolia / base | Coinbase Smart Wallet v1.1 (ERC-4337, EntryPoint 0.6) | passkey (daily), recovery owner (recovery) |

**Creation.**
1. Generate the VMK and Recovery Key.
2. Create the passkey. Its `userHandle` = `0x01 ‖ recoveryOwner ‖ random`.
3. The account address is counterfactual over the owners `[recoveryOwner, passkey]`.
4. The first sponsored operation publishes the keyring, which deploys the account.

**New device with a synced passkey.**
1. One assertion yields the PRF output and a signature.
2. P-256 public-key recovery gives two candidates.
3. The `userHandle` gives the recovery owner (first passkey) or the account address (passkeys
   added later, `0x02 ‖ account ‖ random`).
4. The candidate whose account has a keyring (or is an owner of the named account) wins.
5. Unwrap the VMK. No directory is needed, so there is nothing to squat.

**Lost every passkey.**
1. Restore with Recovery Key + Vault ID. The VMK unwraps, and the session signs as the recovery
   owner (key in memory for this session only).
2. Settings → *Add a passkey* calls `addOwnerPublicKey`. With *Remove all other passkeys*, it also
   calls `removeOwnerAtIndex` for every other P-256 owner. The keyring is republished.
3. Without a passkey on the device, a later unlock with only the device key opens the vault
   **read-only**: files can be decrypted and exported, but nothing can be recorded until the user
   restores with the Recovery Key again.

**Known gaps.**
- Unlocking (PRF) and signing are separate passkey prompts. A custom `getFn` could merge them.
- VMK rotation (re-encrypting everything under a new master key after a compromise) is not
  implemented. See THREAT_MODEL.md.

## 6. Sponsorship (paying fees for users)

Users never hold funds. On Base, every write is an ERC-4337 operation sponsored through an
ERC-7677 paymaster. **Anything in the browser bundle is public**, so a raw paymaster API key can
be used by anyone, for anything the policy allows, until the budget is gone. Recommended setup,
from minimum to best:

1. **Provider policy:** set a low daily and global cap. Where the provider supports contract
   allowlists (CDP does; Pimlico's docs describe spend caps only, see VERIFICATION.md), restrict
   sponsorship to the Vaultmark contracts plus the account's own `addOwnerPublicKey` /
   `removeOwnerAtIndex`.
2. **A stateless proxy (≈ 30 lines, any serverless runtime)** in front of
   `pm_getPaymasterStubData` / `pm_getPaymasterData`:
   - decode the user operation's `callData` (`executeBatch`);
   - allow only calls whose target is one of the four registries (or the sender itself for owner
     management), with allowed function selectors and `value == 0`;
   - rate-limit per sender and per IP;
   - forward to the provider with the secret key held server-side.

   The proxy sees only public transaction data, never keys or plaintext.
3. Optionally, require that the sender already has a keyring (or is being created with one), so
   that throwaway counterfactual accounts cannot drain the budget.

`VITE_PAYMASTER_URL` should point at the proxy. The README marks this as a deployment
prerequisite.

## 7. Contracts

| Contract | State | Notes |
|---|---|---|
| `ProofRegistry` | `commitment → Anchor`, per-owner list | `anchor`, `anchorMany`, `updateMetadata` (owner only), `verify(owner, salt, fileHash)`, `verifyInBatch(..., proof)`. No overwrite, no delete |
| `AccessGrants` | `grantId → Grant` | `createGrant(id, expiresAt)`, `revoke`, `isActive(id, grantor)` |
| `KeyringRegistry` | `account → bytes` (≤ 2 KiB) + version | `setKeyring` |
| `IdentityRegistry` | `nullifier ↔ account` | `link(proof)`, `unlink()`. A nullifier stays reserved after re-linking |
| `ZKPassportIdentityVerifier` | immutable config | Pins domain and scope, caps proof age, requires bound `user_address == account` and `chain == block.chainid`, enforces the nullifier type (salted by default), and accepts passport/ID verification methods only |
| `MockIdentityVerifier` | none | Deployed automatically on chain 31337 only |

There are no owners, proxies or pause switches. A new version means new deployments and a
migration via export. The ZKPassport root verifier itself is upgradable by ZKPassport (see the
threat model).

## 8. Stronger revocation (future): `KeyReleaseAdapter`

Today a share link contains the DEK, so revocation can only stop the cooperative viewer.
Revocation that also holds against other tools needs the DEK to be released by third parties
*conditionally*: a threshold network (k-of-n key holders) releases a share of the DEK only while
`AccessGrants.isActive(grantId, grantor)` is true. The interface (`wrapForCondition`, `release`)
exists in `adapters/types.ts`. Any implementation adds a trust assumption (no k-of-n collusion)
and a network dependency, which is why it is not in the MVP. Until then, the honest tools are
short expiries and **key rotation** (`rotateKey`), which makes old links useless for every copy of
the ciphertext that can be deleted.
