# Phase 0 — Pre-build verification findings

Checked **2026-12-07** against primary sources: npm tarballs and type definitions, official docs and changelogs, MDN browser-compat-data 8.1.12, and live calls (`eth_getCode`, `eth_call`, HTTP/CORS probes). Items marked **UNVERIFIED** could not be confirmed and are flagged as such in the code and the UI.

## Summary: outdated assumptions and blockers in the original spec

| # | Assumption in spec | Finding | Fix adopted |
|---|---|---|---|
| 1 | "Arweave via Irys" | **Wrong since 2026-11-01.** Irys retired its Arweave bundler endpoints (`node1.irys.xyz`, `mainnet.arweave.irys.xyz`). `uploader.irys.xyz` now uploads to Irys L1. ([migration guide](https://docs.irys.xyz/build/d/migrating)) | Arweave via **ArDrive Turbo**, through its HTTP API with a built-in ANS-104 signer (the SDK was dropped for its dependency footprint, see §4). Irys removed. |
| 2 | Turbo uploads under 100 KiB are free | Partly. Live `upload.ardrive.io/v1/info` returns `maxItemBytes 107520` (≤105 KiB/item) with a **10 MiB lifetime cap per wallet *and* per subnet/IP** that "never resets". | The UI shows remaining free bytes (`getFreeStatus()`) and offers a card top-up (`createCheckoutSession`). Ciphertext size is checked before upload. |
| 3 | Optional IPFS pinning "via Pinata", no backend | Pinata works (`pinata` 2.8.0; REST `POST uploads.pinata.cloud/v3/files`). However, a browser upload **without exposing an admin JWT needs a server** to sign URLs or mint limited-use keys. | Two modes: (a) the user pastes their *own* Pinata JWT, stored only on their device; (b) a deployer-provided presign endpoint (a tiny serverless function). Reads use the Pinata dedicated gateway, not `ipfs.io`/`dweb.link` (timeouts and 429s observed). |
| 4 | (implicit) web3.storage / Storacha as an alternative | **Shut down.** `storacha.network` now 301-redirects to `fil.one`, and `@web3-storage/w3up-client` is deprecated. Infura IPFS closed on 2026-08-15. | Not used. |
| 5 | File System Access API for local folders | **Chromium only** (`showDirectoryPicker`). Firefox and Safari have no pickers, and Mozilla/WebKit oppose them. | Feature-detected. Fallback: `<input webkitdirectory>` for reading (all engines) and downloads for writing. |
| 6 | Passkey → smart account → paymaster is fully client-side | The building blocks are real: viem 2.58.10 has `createWebAuthnCredential`, `toWebAuthnAccount`, `toCoinbaseSmartAccount`, `createBundlerClient` and `createPaymasterClient`. However, **a paymaster URL/API key in browser code is public and can be drained.** Origin checks are forgeable, per-address caps don't stop sybils (counterfactual accounts are free), and CDP's docs say "Always use a proxy in production". | Supported, with a loud warning. Recommended setup: a sponsorship policy limited to Vaultmark's contracts and functions, a low global cap, and preferably a ~30-line stateless proxy. See `docs/ARCHITECTURE.md`. |
| 7 | (implicit) EIP-7702 for passkey users | 7702 is live on Base and Arbitrum, but an authorization must be signed by a **secp256k1 EOA key**. Passkey-only users have none, and a throwaway EOA leaves a permanent root key. | **ERC-4337 counterfactual account** (Coinbase Smart Wallet v1.1, EntryPoint 0.6) owned by the passkey. 7702 is not used. |
| 8 | (implicit) the passkey public key is available on a new device | A WebAuthn assertion **does not return the public key**, and viem/Coinbase/ZeroDev offer no backend-free solution. | **P-256 public-key recovery** from a fresh assertion (2 candidates). The passkey's `userHandle` carries the recovery owner (first passkey) or the account address (passkeys added later). The candidate whose account has a keyring in `KeyringRegistry` (or that is an owner of the named account) wins. No squattable on-chain directory. |
| 9 | "ZK passport, no backend" | The raw ID never leaves the phone. However, **ZKPassport-operated services are in the loop**: an E2E-encrypted bridge (it sees IP, timing and topic), `dashboard-api`, a cloud prover for `compressed-evm`, the circuits CDN, a verifier-API fallback, and OPRF nodes for salted nullifiers. | `verifierMode: "local"` with our own RPC. These services are disclosed in the UI and in `THREAT_MODEL.md`. |
| 10 | The nullifier is a pseudonymous *person* ID | It is a **per-document** ID: a renewed passport or a switch to an ID card gives a new nullifier. The default `NON_SALTED` nullifier **can be recomputed by anyone holding the chip data** (the issuing state, anyone who dumped the chip), which could de-anonymise an on-chain link. | The contract allows re-linking. We recommend `SALTED` (OPRF, needs strict FaceMatch), and `NON_SALTED` is labelled with its risk. Docs say "one document, one link", not "unique person". |
| 11 | ZK identity "on Base or Arbitrum" | The ZKPassport verifier `0x1D000001000EFD9a6371f4d90bB8920D5431c0D8` has bytecode on **Ethereum, Base and Ethereum Sepolia only**: **not Base Sepolia, not Arbitrum**. It is admin-upgradable and pausable. | On-chain identity on **Base mainnet** only. On testnets the identity feature runs against `MockIdentityVerifier` (labelled DEV). The trust in ZKPassport's admin is documented. |
| 12 | German eID (Personalausweis) via ZK | The ZKPassport coverage file rates the German ID card **0.5 (partial)** and the German passport **1 (full)**. The eID function needs a BVA Berechtigungszertifikat (€80 + €115, 3 years) plus an eID server, so it is impossible without a backend. The card's photo is EAC-protected, so FaceMatch (and hence SALTED nullifiers) very likely fails on it. | Recommend the **passport**. The ID card is marked "may not work". The official eID path is documented as out of scope. |
| 13 | (future) EUDI wallet for Germany | The German wallet is planned for **early 2027** (target 2 Jan). It is app-only, relying parties need EUDI-Hub registration certificates and a German legal entity, and pseudonymous login comes later. The Digital Credentials API is in Chrome/Edge 141+ and Safari 26+ (mdoc only), not Firefox. No ZK path for an EU PID from the browser exists today. | Documented as a future `IdentityAdapter`. Not implemented. |
| 14 | PDF signature verification client-side | Feasible for the *math*: PKI.js 4.0.1. **EU Trusted Lists (LOTL + national TLs) and Adobe AATL send no CORS headers**, and no free RFC 3161 TSA sends CORS either. pdf.js does not verify signatures; node-forge cannot verify PKCS#7/ECDSA. | We check integrity and report signer certificate details. Trust is reported as **"not evaluated"**. No eIDAS claims. A CI-built trust-anchor snapshot is a documented future option. |
| 15 | P-256 precompile gas | RIP-7212 / EIP-7951 at `0x100` is live on Base, Base Sepolia, Arbitrum One, Arbitrum Sepolia and Ethereum L1 (live `eth_call` check). **It costs 6,900 gas now** (Base Azul, Arbitrum ArbOS 51, Fusaka), not 3,450. | Gas is not hard-coded. The bundler estimates it. |

## 1. ZK identity: passports and ID cards

- **ZKPassport**: `@zkpassport/sdk` **0.22.1** (2026-12-01), Apache-2.0. The source lives in `zkpassport/zkpassport-packages`; circuits are Noir/UltraHonk. The docs say there has been **no external audit**.
  - Flow: `new ZKPassport(domain)`, then `await zk.request({ name, logo, purpose, scope, mode: "compressed-evm", uniqueIdentifierType, verifierMode: "local", config: { rpcUrl } })`. Then `.gte("age", 18).bind("user_address", account).bind("chain", "base").done()` returns `{ url, onRequestReceived, onGeneratingProof, onProofGenerated, onSuccess, onReject, onError }`.
  - Next, `await zk.verify({ proofs, queryResult, scope, ... })` returns `{ verified, uniqueIdentifier }`. `onResult` is deprecated (its `verified` flag can be tampered with).
  - The user needs the **ZKPassport mobile app** (QR code or deep link to `zkpassport.id/r?...`).
  - Nullifier: `Poseidon2(privateNullifier, H(domain), H(scope)[, OPRF secret])`, where `privateNullifier = Poseidon2(DG1 ‖ eContent ‖ SOD signature)`. It is therefore **document-bound and domain-bound**, so the app must use one canonical domain.
  - On-chain: `ZKPassportVerifier.verify(params) → (bool, bytes32 uniqueIdentifier, helper)`. The helper offers `verifyScopes` and `getBoundData` (sender address, chainId, custom data).
- **Self (self.xyz)**: "Self Pass is now legacy". New integrations use Self Enterprise, a managed service that sends webhooks to *your backend*, under BUSL-1.1. On-chain verification is on **Celo only**. Not suitable.
- **Rarimo**: its registry lives on Rarimo L2, and other chains need a replicator plus relayer (a backend). Its SDK is semi-stale.
- **OpenPassport** has become Self and is dead.

## 2. Smart accounts, passkeys and gas sponsorship

- **viem 2.58.10** (pinned to 2.58.x; viem 3 is a prerelease that renames these APIs).
  - `createWebAuthnCredential` returns `{ id, publicKey: 64-byte x‖y, raw }`. Set a **random `user.id`** and **`residentKey: 'required'`**; ox defaults `user.id = keccak(name)` would overwrite earlier passkeys.
  - `toWebAuthnAccount({ credential, rpId, getFn })` has no `extensions` option. PRF could be requested through a custom `getFn` so that signing and key derivation share one Face ID / Touch ID prompt. **The MVP does not do this yet**: unlocking and each signature are separate prompts.
  - `toCoinbaseSmartAccount({ client, owners: [webAuthnAccount], version: '1.1' })` uses **EntryPoint 0.6**, factory `0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842`, deployed on Base, Base Sepolia, Arbitrum One and Arbitrum Sepolia.
  - Alternatives for EntryPoint 0.7+: permissionless 0.5.2 `toKernelSmartAccount` or `toSafeSmartAccount` with a WebAuthn owner.
- **Bundlers and paymasters**:
  - **Pimlico** supports EntryPoints 0.6–0.9 on Base, Base Sepolia and Arbitrum. Its sponsorship policies offer USD/count caps, but its docs describe no contract allowlist.
  - **CDP Paymaster** works on Base only, EntryPoint 0.6 only, with contract allowlists. It requires a proxy.
  - **ZeroDev** (acquired by Offchain Labs, 2025-08) is designed for a public project ID plus gas policies.
  - **Alchemy** is now branded "Smart Wallets" (v5). Its passkeys go through a hosted signer.
  - **Privy** (Stripe) uses an embedded EOA on Privy's service, which conflicts with "no custodial dependency".
- **WebAuthn PRF**:
  - Supported by iCloud Keychain (iOS/macOS 18+; cross-device QR flow reliable from 18.4), Google Password Manager, Windows Hello (Chrome/Edge 147+, Firefox 148+, device-bound), 1Password and Firefox 139+.
  - Bitwarden support is patchy, Microsoft Password Manager fails, and security keys often have no PRF at creation.
  - The output is stable for the same credential, rpId and salt across synced devices (iCloud and GPM confirmed by a community matrix). **UNVERIFIED**: Apple forum reports of mismatches.
  - We therefore check `prf.results` at creation and fall back to `get()`. The app **never relies on PRF alone** (envelope encryption plus a Recovery Key).

## 3. Client-side encryption and key recovery

- Web Crypto AES-GCM is still **one-shot**; there is no streaming spec. We use a STREAM-style chunked container (per-chunk nonce = prefix ‖ counter ‖ last-flag).
- X25519 ships in Chrome 133, Firefox 130 and Safari 17; Ed25519 in Chrome 137, Firefox 129 and Safari 17. Not needed for the MVP (link sharing).
- Key design (details in `ARCHITECTURE.md`): a random Vault Master Key is **wrapped independently** under the passkey PRF, a 160-bit app-generated Recovery Key, and optionally a device-bound key. **The identity document is never a key source**, so an expired passport cannot lock anyone out.

## 4. Storage and local files

- **ArDrive Turbo, without its SDK.**
  - `@ardrive/turbo-sdk` 2.2.0 works in the browser, but only with Node polyfills in Vite
    (`crypto`, `stream`, `buffer`, `process`).
  - It also brings in about 340 packages: Solana, ethers v5, `elliptic`, `ws` and others. They
    produced all 25 production findings of `npm audit`, and `npm audit fix --force` would only
    downgrade the SDK.
  - Vaultmark instead builds and signs the ANS-104 data item itself and calls Turbo's HTTP API
    directly (ARCHITECTURE §3, "Arweave upload"). That uses 2 small files, on top of
    `@noble/hashes` and viem, which the app already uses.
  - **Result:** `npm audit` reports 0 vulnerabilities; 339 packages and the polyfills are gone.
- **How the replacement was checked.** Before uninstalling the SDK:
  - Our items matched `arbundles` byte for byte and passed its verifier.
  - The SDK's real `upload`, `getBalance`, `getFreeStatus` and `createCheckoutSession` were run
    against a fake `fetch`. Our client sends the same URLs and the same body bytes.
  - In the browser, signing reproduces the pinned vector.
  - The Settings page shows live credit status read from `payment.ardrive.io` (read-only
    requests).
  - **One live upload (2026-12-07):** 32 random bytes, signed with a throwaway key (not a vault
    key), uploaded from the browser through `ArweaveTurboStorage.put`.
    - Turbo accepted it in about 0.2 s and returned the ID the client had computed:
      `o9evyg0U9Ku3nc0gVgHwTJMybwKBAw4VxX5W5Vc8jes`.
    - Turbo's status endpoint answered `CONFIRMED`, cost `winc 0` (free allowance).
    - `turbo-gateway.com` served the same 32 bytes at once, with the `Content-Type` tag applied,
      and the adapter's `get()` read them back.
    - `arweave.net` answered 404 at first. Items reach it only after Turbo has bundled them and
      posted them to Arweave, so reads keep falling back to the Turbo gateway.
  - **Still untested live:** the chunked flow (items above 10 MiB, tested only against the fake
    service), paid uploads and the card checkout.
- **Credit sharing:** another account can approve paying for the vault's uploads; the client
  then sends the `x-paid-by` header (the `paidBy` option). The UI does not offer this yet.
- **Card top-up:** a Stripe checkout session from the payment service, opened in a new tab.
- **Reading:** `turbo-gateway.com/raw/<id>`, with `arweave.net` as fallback. Both send
  `ACAO: *`. Exactly when uploaded data becomes readable is **UNVERIFIED**, so reads retry.
- **Pinata** 2.8.0: `network` defaults to **private**. We use `public` because the payload is already encrypted. Files over 100 MB use TUS. The free plan allows 1 GB / 500 files.
- **File System Access**: see table row 5. Chrome 122+ supports persistent permissions for stored handles.

## 5. PDF signature inspection

- **PKI.js 4.0.1** + asn1js 4.1.0 (maintained, ESM, Web Crypto): `SignedData.verify({ data, checkChain, extendedMode })`.
- **@peculiar/pdf-doc 2.0.1** offers richer validation but is AGPL-3.0, which would force this project's licence. Not used.
- pdf.js only displays signature fields. node-forge cannot verify. @signpdf, pdf-lib and @libpdf/core don't verify.
- **What Vaultmark claims:** "signature mathematically valid over the covered bytes", "content added after signing", and the signer certificate subject, issuer and validity. A QcStatement is shown as a *claim*.
- **What Vaultmark never claims:** that a signature is "qualified per eIDAS", that the chain is trusted, or that the certificate was not revoked.
- **Self-attestation vs. authenticity:** a Vaultmark proof shows that *this account committed to these exact bytes no later than block time T*. It does **not** show who authored the document, that its content is true, or that a third party issued it. Third-party authenticity can only come from the issuer's own signature, which is validated against trust lists by a qualified validation service.
