# Threat model

Scope: the Vaultmark web app (static files), its contracts, and the third-party services it
talks to. This document is meant to be read by anyone deploying Vaultmark for other people.
It is not legal advice.

## 1. Assets

| Asset | Where it lives |
|---|---|
| File contents | User's device; optionally as VMF1 ciphertext in storage |
| File metadata (names, tags, notes, sizes, PDF signer names) | Encrypted in ledger events, decrypted on the device |
| Vault Master Key (VMK) and derived keys | Memory while unlocked; wrapped copies in the public keyring and local profile |
| Recovery Key | On paper (the user's responsibility) |
| Passkeys | User's platform authenticator / password manager |
| Proof integrity ("this account had this file by time T") | Public ledger |
| Identity link (pseudonymous nullifier) | Public ledger |

## 2. Adversaries and what they get

| Adversary | Capability | Outcome |
|---|---|---|
| **Public observer** (anyone reading the chain, Arweave, IPFS) | Reads every transaction, event and stored blob | Sees only commitments, ciphertext and encrypted metadata, plus the **metadata in §3**. Cannot read contents or names, and cannot test whether a vault holds a given file (salted commitments), except for public proofs |
| **Someone holding a candidate file** | Can compute its SHA-256 | Learns nothing for salted proofs. For **public proofs** (opt-in), learns that the owner recorded that file and when |
| **Storage provider** (Turbo, Pinata) | Stores ciphertext, sees uploader IP, signer and timing | Sizes (padded), timing, and that the same storage signer uploaded several blobs (§3) |
| **Ledger endpoint / bundler / paymaster** | Sees IP, the operations, and the commitments you look up | Can link your IP to your vault address and activity. They cannot read anything encrypted |
| **ZKPassport infrastructure** | Relay, cloud prover, OPRF nodes | Sees network metadata (IP, timing) and the proof, not document data. Its root verifier is admin-upgradable: a malicious upgrade could accept forged proofs (Vaultmark's adapter adds domain/scope/binding checks but must trust the root verifier's validity flag) |
| **Malicious front-end operator / compromised build** | Serves the JavaScript | **Full compromise**: it could exfiltrate keys and plaintext at the next unlock. This is the main trust assumption of any web-based E2EE app (§7) |
| **Device thief (locked vault)** | Has the device | Needs the device's own unlock (OS login) to use the device key. The device key is a non-extractable WebCrypto key, but any code running in the origin on that browser profile can *use* it. Treat the browser profile as a key holder |
| **Recovery Key thief** | Has the printed kit | **Full compromise**: decrypts everything and controls the account (recovery owner). Keep the kit offline |
| **Passkey thief** (synced account compromise) | Can use the passkey | Can unlock (PRF) and sign. Removing the passkey (Settings) stops future signing, but see §5 on past decryption |
| **Share-link holder** | Has a link | Can read that one file until the link expires or is revoked in the viewer. Can keep a copy forever. With their own tools, can decrypt that ciphertext version even after revocation (§4) |

## 3. Metadata that is public by design

Encryption hides contents and names, but a public ledger is public. An observer learns:

| Signal | Visible to | Notes / mitigation |
|---|---|---|
| Vault address and number of proofs | everyone | One address per vault. Users who need unlinkable activities should use separate vaults |
| Time of every proof, rotation, share and revocation | everyone | Inherent to timestamping |
| Mode per proof (proof-only / backup / folder) | everyone | Needed by verifiers |
| Flags: "PDF has signatures", "signatures intact", "public proof", "identity linked" | everyone | Client-reported convenience bits for verifiers. They reveal that a proof concerns a signed PDF; there is no opt-out in the MVP |
| Encrypted metadata length (256-byte buckets) | everyone | Coarse size only |
| Ciphertext size (Padmé buckets, ≤ 12 % overhead) | storage observers | Hides exact size, not the order of magnitude |
| Link between a proof and its stored ciphertext | storage observers with timing | The pointer is encrypted, but an upload shortly before an anchor is correlatable |
| All Arweave uploads of a vault share one storage signer (derived from the VMK) | Arweave observers | Uploads are linkable **to each other**, not directly to the vault address (timing aside). Data items carry only `Content-Type: application/octet-stream`, no app tag |
| Keyring: number and types of unlock methods, passkey credential IDs, creation times | everyone | Labels and device entries are not published. Credential IDs are random but stable identifiers |
| Share grants: count, creation, expiry, revocation | everyone | The link token itself is not published (only its hash) |
| Identity nullifier, and that later proofs carry it | everyone | See §6 |
| IP address ↔ vault address | ledger endpoint, bundler, paymaster, storage, ZKPassport relay | Use a privacy-respecting endpoint, VPN or Tor; operators should disclose providers in their privacy notice |

## 4. Revocation is cooperative

`AccessGrants` records expiry and revocation publicly, and **the Vaultmark viewer** refuses
inactive links. It cannot:

- recall a file someone already downloaded;
- stop someone who kept the link from fetching the same ciphertext and decrypting it with their
  own tools.

**Key rotation** ("Re-encrypt with a new key") re-encrypts under a fresh DEK, stores a new copy and
points the proof at it.
- Device-stored copies: the old ciphertext is deleted.
- Pinata: the old copy can be unpinned, though other IPFS nodes may have cached it.
- **Arweave: the old ciphertext is permanent**, so a holder of an old link can always decrypt
  *that* version.

The UI states this. Strong, tool-independent revocation needs a key-release network
(`KeyReleaseAdapter`, see ARCHITECTURE §8).

## 5. Key recovery: limits

- **Three independent ways in:** a passkey (PRF), the Recovery Key, and a device key (one browser
  only). Losing any two is survivable. **Losing all three means the encrypted data is gone for
  good.** Vaultmark has no reset, by design. The proofs themselves stay valid and verifiable with
  the original files.
- **Synced passkeys** (iCloud Keychain, Google Password Manager) restore on new devices. PRF
  support varies by provider (VERIFICATION.md §2); without PRF, the passkey can sign but not
  unlock, and the Recovery Key is needed on new devices.
- **The passport is never a key source.** Identity linking cannot lock anyone out and cannot help
  anyone in.
- **No master-key rotation yet.** If the VMK leaks (Recovery Key theft, a compromised passkey
  whose PRF output was used, a malicious front end), every past and future metadata blob and
  every file key it protects is exposed. The keyring history on-chain is permanent, so removing
  an unlock method stops *future* use only; anyone who obtained the old secret can unwrap the VMK
  from old keyring versions. A full response requires a new vault: export, create, re-add. VMK
  rotation with re-encryption is future work.
- **The recovery owner key is derived from the Recovery Key** and controls the account. That is
  what makes guardian-free recovery possible, and it is also why the kit must stay offline.
- **Changing the app's domain** (passkey rpId) orphans passkeys. The Recovery Key still works.

## 6. Identity link (ZKPassport)

- The document's data stays on the phone. The ledger stores a **nullifier**: a pseudonymous
  identifier derived from the document and the app's domain and scope.
- The nullifier is **per document**, not per person. A new passport gives a new nullifier. One
  document can be linked to one vault at a time; after re-linking, old nullifiers stay reserved.
- **NON_SALTED** nullifiers can be recomputed by anyone holding the chip data (the issuing state,
  anyone who once read the chip), and could then **de-anonymise the link**. The default is
  **SALTED** (OPRF, needs strict FaceMatch). NON_SALTED must be explicitly allowed at deployment.
- Unlinking stops future stamping. Past proofs keep their identity stamp forever.
- What a linked identity proves: that some valid passport (or ID card) controlled by the user was
  bound to this vault at link time. It does **not** prove authorship or the truth of documents.
- German ID cards are only partly supported by ZKPassport; the passport is recommended.

## 7. Supply chain and the web-app problem

Web E2EE apps are only as trustworthy as the code the server sends at each visit.
Recommendations for operators:

- Serve over HTTPS. Every build writes its own Content-Security-Policy into `index.html`
  (`app/src/policy.ts`): scripts only from the app's origin, no plugins, no forms, and
  `connect-src` limited to the ledger endpoint, bundler, paymaster, the storage services that
  build offers and, when identity linking is on, the ZKPassport hosts. The demo build may connect
  nowhere but its own origin. Where you control HTTP headers, also send the policy as a header
  and add `frame-ancestors 'none'`; the app additionally refuses to run inside a frame.
- The service worker only handles same-origin GET requests: ledger, storage and identity
  traffic never passes through its cache.
- Publish reproducible builds and the build hash. Consider IPFS-pinned, versioned releases that
  users can pin.
- Keep dependencies pinned (`package-lock.json`) and few. Arweave uploads use a small
  built-in signer instead of the Turbo SDK, which removed about 340 packages and the Node
  polyfills from the bundle. CI fails on high-severity advisories in production dependencies;
  Dependabot proposes updates only after a 7-day cooldown; GitHub Actions are pinned to commit
  SHAs with read-only default permissions; CodeQL scans every change.
- Run no analytics or third-party scripts in the app origin.

## 8. Sponsorship abuse

A paymaster key in the browser is public. The failure mode is financial (budget drained), not a
confidentiality breach. Mitigations are in ARCHITECTURE §6 (policy caps, allowlists, a stateless
proxy).

## 9. GDPR, health data and immutable storage

This section is orientation for operators, not legal advice. Have a data protection officer or
counsel review your deployment.

**Roles.** Whoever operates a Vaultmark deployment (hosts the front end, pays for sponsorship,
chooses providers) is likely a controller for the processing they determine: provider calls, the
paymaster proxy, and the published app. Users who store third parties' documents (e.g. a
landlord's lease) may have their own obligations.

**What counts as personal data.**
- Pseudonymised data is still personal data (GDPR Recital 26, Art. 4(5)). Vault addresses,
  commitments, timestamps, grants, keyring entries and identity nullifiers should be treated as
  personal data.
- Encrypted contents and metadata are personal data for anyone holding the key. For others, the
  question is debated; plan for the strict reading.

**Right to erasure (Art. 17) and immutability.**
- Ledger records and Arweave uploads **cannot be deleted**, by anyone.
- Vaultmark minimises what is immutable: no plaintext, no names, padded encrypted metadata,
  salted commitments.
- After a deletion request the operator can: stop processing; remove copies it controls
  (device storage, Pinata unpinning); and point users to **crypto-shredding** (destroying keys so
  that ciphertext becomes unreadable). Whether crypto-shredding satisfies Art. 17 is not settled;
  the EDPB's guidance on blockchain processing stresses avoiding personal data on-chain by
  design. Vaultmark's design follows that advice, but it cannot make public records disappear.
- **Inform users before they choose Arweave.** The UI describes it as "can never be deleted,
  even by you".

**Health data and other special categories (Art. 9).**
- Medical reports, prescriptions and similar documents are special-category data. Recommended
  defaults for such files: **proof-only mode** (nothing stored), or encrypted backup on **this
  device or IPFS**, *not* Arweave.
- An operator offering Vaultmark for health records at scale should expect to need explicit
  consent or another Art. 9(2) basis, a **DPIA (Art. 35)**, data processing agreements with the
  providers, and possibly sector rules (e.g. medical confidentiality). Long-term confidentiality
  of permanently stored ciphertext depends on today's cryptography (AES-256-GCM is considered
  robust, including against known quantum attacks at this key size), but "permanent" is a long
  time.

**Identity data.** Passport data is processed on the user's phone by the ZKPassport app. Only the
nullifier and the fact of linking reach the ledger. The disclosures screen lists the ZKPassport
services involved; operators should name them in their privacy notice.

**Data protection by design (Art. 25).** Client-side encryption, salted commitments, metadata
padding, opt-in public proofs, labels kept local, no backend, and one-click export.

## 10. Out of scope / known gaps

- External audit of the contracts and cryptography.
- Validating PDF signatures against EU trust lists (no CORS; would need a server or a bundled
  snapshot). Trust is shown as "not evaluated".
- Hiding the IP address from infrastructure providers.
- VMK rotation; strong (non-cooperative) revocation; a social or guardian recovery alternative to
  the Recovery Key.
