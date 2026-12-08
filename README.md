# Firstheld

[![CI](https://github.com/Channaholic/firstheld/actions/workflows/ci.yml/badge.svg)](https://github.com/Channaholic/firstheld/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Channaholic/firstheld/actions/workflows/codeql.yml/badge.svg)](https://github.com/Channaholic/firstheld/actions/workflows/codeql.yml)

**Private proofs for your documents.** Firstheld records a tamper-proof fingerprint of a file on a
public ledger ("this exact file existed no later than time T, and this account had it") and can
keep an end-to-end-encrypted backup. Everything sensitive happens in the browser: files are hashed
and encrypted on the device, and only commitments, ciphertext and encrypted metadata leave it.
Users sign in with a passkey and never see seed phrases, fees or blockchain vocabulary.

> **Status: MVP, unaudited.** The cryptography and contracts are tested (see below), but nothing
> here has had an external security review. Do not rely on it for evidence you cannot afford to
> lose, and read [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) before deploying it for others.

**Try it:** [channaholic.github.io/firstheld](https://channaholic.github.io/firstheld/) runs the
demo (simulated ledger, backups stay in your browser). On a phone, add it to the Home Screen: it
opens like an app and works offline.

- [docs/VERIFICATION.md](docs/VERIFICATION.md): Phase 0 findings (what changed in the ecosystem,
  and the fix adopted for each outdated assumption)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data formats, key hierarchy, recovery, sponsorship
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md): guarantees, metadata leakage, revocation and
  recovery limits, third parties, GDPR and health data

## What a proof means

A Firstheld proof shows that **this account committed to a file with exactly this SHA-256 hash no
later than the recorded block time**. It does **not** prove who wrote the file, that its content
is true, or that a third party issued it. PDF signatures inside a document are a separate,
third-party claim: Firstheld checks that they mathematically match the document and reports
**"trust not evaluated"**. It never claims eIDAS qualification.

## Live, simulated, stubbed: the honest list

| Area | Status | How it was checked |
|---|---|---|
| Client crypto: SHA-256 streaming, FHF1 chunked AES-256-GCM, keyring, encrypted metadata, Recovery Key | **Live** | Unit tests, including tamper, truncation and reorder cases |
| Commitments, salts, folder Merkle proofs | **Live** | Cross-checked against Solidity with a shared test vector |
| Contracts: ProofRegistry, AccessGrants, KeyringRegistry, IdentityRegistry, ZKPassportIdentityVerifier | **Live (unaudited)** | 57 Foundry tests (incl. fuzz); deployed to a local anvil chain and exercised end to end by the app's `EvmLedger` |
| Demo mode (simulated ledger in IndexedDB) | **Simulated** | Proofs exist only in that browser. Smoke-tested in a browser: create, Recovery Kit, add, encrypt, share, revoke, verify, identity (mock), export |
| Local mode (anvil + auto-funded dev key derived from the vault key) | **Live on a dev chain** | `test/evm.e2e.test.ts` (6 tests) plus a browser run against anvil |
| Passkey smart account (Coinbase Smart Wallet v1.1, ERC-4337) + sponsored execution (bundler / ERC-7677 paymaster) | **Implemented, not exercised live** | Typechecked against viem 2.58.10. Not run against a real bundler or paymaster here (needs your API keys) |
| Passkey PRF unlock, passkey discovery on a new device | **Implemented, not exercised on real authenticators** | Logic unit-tested where possible; WebAuthn needs a human |
| Account recovery with the Recovery Key (recovery-owner signing, add passkey, remove other passkeys) | **Implemented, not exercised live** | Same as smart accounts |
| Encrypted backup: this browser | **Live** | Unit and browser tests |
| Encrypted backup: Arweave via ArDrive Turbo | **Live for files up to 10 MiB; larger files not exercised** | Built-in ANS-104 signer and HTTP client, no SDK. Items match the arbundles reference byte for byte, and requests match the Turbo SDK's. One live test upload from the browser (32 random bytes) was accepted and read back. Uploads above 10 MiB (sent in parts) and paid uploads are tested only against a fake service |
| Encrypted backup: IPFS via Pinata | **Implemented, not exercised** | Needs a Pinata JWT or your presign endpoint |
| Identity: mock verifier | **Live (dev only)** | Unit and e2e tests |
| Identity: ZKPassport (passport NFC, zero-knowledge) | **Implemented, not exercised** | The contract adapter has 11 tests against mocked ZKPassport contracts. The real flow needs the ZKPassport phone app, a passport, and Base mainnet (the only network with its verifier that Firstheld targets) |
| PDF signature inspection (PKI.js) | **Live** | Tests with generated CAdES signatures and document timestamps. Not yet run against a corpus of real-world signed PDFs |
| Share links with expiry and revocation | **Live** | Unit, e2e and browser tests. Revocation is **cooperative** (see threat model) |
| One-click export + standalone `firstheld-decrypt.mjs` / `firstheld-verify.mjs` | **Live** | The test decrypts a real export with only the Recovery Key and runs the documented `cast call` |
| Folder proofs and folder checks (File System Access API, `webkitdirectory` fallback) | **Live logic, picker untested** | Logic is unit- and e2e-tested; the native folder picker cannot be automated |
| Installable web app: Home Screen install, offline start, update prompt | **Live** | Built-in service worker and manifest; tested in a browser (offline reload, update flow). Not yet tried on every phone |
| Content-Security-Policy per build (demo: no outside connections) | **Live** | Unit tests for the policy; full browser flow ran without violations |
| Strong revocation (threshold key release) | **Interface only** | `KeyReleaseAdapter` in `app/src/adapters/types.ts` |
| EUDI wallet / German eID | **Not implemented** | See VERIFICATION.md rows 12–13 |

## Quick start: demo mode (no chain, no keys)

Requires Node.js 20+.

```bash
cd app
npm install
npm run dev
```

Open http://localhost:5173. Demo mode keeps a simulated ledger in the browser's IndexedDB, so
everything works offline, but proofs can only be checked in that browser.

## Local chain (real contracts on anvil)

```bash
cd contracts && npm install && npm run setup     # Foundry binaries via npm, forge-std v1.17.0
cd .. && node scripts/dev-local.mjs              # starts anvil, deploys, writes app/.env.local
```

In a second terminal:

```bash
cd app && npm run dev
```

In local mode the vault's account is a key derived from the vault master key and topped up from
anvil's faucet. That only works on chain 31337, and the code refuses any other chain. Delete
`app/.env.local` to return to demo mode.

## Tests

```bash
cd contracts && npm test                          # 57 Foundry tests
cd app && npm run lint                            # Biome: lint + formatting
cd app && npm test                                # 94 unit/integration tests (no network)
cd app && npm run test:e2e                        # 6 tests against a fresh anvil
cd app && npm run build                           # typecheck + production build
```

`app/test/wording.test.ts` fails the build if user-facing strings contain words such as gas,
seed phrase, RPC, minting, wallet or on-chain.

GitHub Actions run all of this on every push and pull request (`.github/workflows/ci.yml`), plus
CodeQL code scanning and weekly Dependabot updates. Every push to `main` also publishes the demo
to GitHub Pages (`pages.yml`).

## Deploying to Base Sepolia or Base

1. **Contracts.** Pick the identity mode (see the header of `contracts/script/Deploy.s.sol`):
   - Base mainnet with ZKPassport: `ZKPASSPORT_DOMAIN=<your canonical domain>`.
   - Base Sepolia: the ZKPassport verifier does not exist there, so identity is disabled unless
     you pass `IDENTITY_VERIFIER`.

   ```bash
   cd contracts
   ZKPASSPORT_DOMAIN=vault.example.org forge script script/Deploy.s.sol \
     --rpc-url https://mainnet.base.org --broadcast --account <your-keystore>
   ```

   Addresses are written to `contracts/deployments/<chainId>.json`.
2. **Sponsorship.** Create a bundler and paymaster project (Pimlico or CDP). Restrict the policy to
   the four Firstheld contracts and the account's own owner-management calls, and set a low spend
   cap. Preferably put the small proxy described in ARCHITECTURE.md › Sponsorship in front of it:
   **a paymaster key shipped in the bundle can be drained by anyone.**
3. **App.** Copy `app/.env.example` to `app/.env.local` (or set the variables in CI). Set
   `VITE_NETWORK`, the four contract addresses, `VITE_BUNDLER_URL`, `VITE_PAYMASTER_URL`
   (+ `VITE_PAYMASTER_CONTEXT`), `VITE_RP_ID` and, for identity, `VITE_ZKPASSPORT_DOMAIN`.
   Then build:

   ```bash
   cd app && npm run build
   ```

   Serve `app/dist/` over HTTPS from a stable origin: **changing the origin (the passkey rpId)
   orphans every passkey**, although users can still get in with their Recovery Key.

All variables are documented in [app/.env.example](app/.env.example). Everything in `VITE_*` is
public.

## Project structure

```
contracts/
  src/ProofRegistry.sol          commitments, modes, client-reported flags, encrypted metadata events, Merkle batch verify
  src/AccessGrants.sol           share-link grants: expiry + revocation (cooperative)
  src/KeyringRegistry.sol        public, wrapped vault-key backup per account (≤ 2 KiB)
  src/IdentityRegistry.sol       pseudonymous nullifier ↔ account (one document, one account)
  src/identity/                  ZKPassport adapter with Firstheld's extra checks
  src/dev/MockIdentityVerifier   local/testing only
  script/Deploy.s.sol            deployment; writes deployments/<chainId>.json
  test/                          Foundry tests
app/
  src/core/                      pure logic: bytes, crypto (aead, kdf, FHF1 stream, keyring, recovery key),
                                 proof (commitment, hash, metadata, bundle), pdf/signatures, share links
  src/adapters/                  everything provider-specific behind interfaces (types.ts):
    ledger/   simulated (IndexedDB) | evm (viem)
    account/  demo | dev key (anvil) | passkey smart account | recovery owner | read-only
    storage/  device (IndexedDB) | arweave (Turbo HTTP API + ans104 signer) | pinata (IPFS)
    identity/ mock | zkpassport
    localfs/  folder picking
  src/vault/                     session (unlocked vault), onboarding (create/unlock/restore/passkeys),
                                 wiring (config → adapters), export
  src/policy.ts                  per-build policy: storage options, identity mode, Content-Security-Policy
  src/pwa.ts                     installable app: service worker, update prompt, install, persistent storage
  build/sw.template.js           the service worker (precache list is filled in at build time)
  src/ui/                        React UI (hash routes; public /verify and share viewer /s/…)
  tools/                         dependency-free Node scripts shipped inside every export
  test/                          vitest (unit, session, export, wording, opt-in EVM e2e)
docs/                            VERIFICATION, ARCHITECTURE, THREAT_MODEL
scripts/dev-local.mjs            anvil + deploy + app/.env.local
```

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md), never in a public issue.

## Licence

Apache-2.0. See [LICENSE](LICENSE). Third-party components keep their own licences. AGPL
components were deliberately avoided (see VERIFICATION.md §5).
