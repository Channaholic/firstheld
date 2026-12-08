# Security policy

Vaultmark handles encryption keys and evidence documents, so security reports are welcome and
taken seriously.

> **Status:** pre-release and **not yet independently audited**. See
> [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) for what Vaultmark does and does not protect against.

## Reporting a vulnerability

**Please do not open a public issue.** Report privately through GitHub:
[Report a vulnerability](https://github.com/Channaholic/vaultmark/security/advisories/new)
(Security tab → "Report a vulnerability").

Helpful details:

- what an attacker can do, and what they need (access, user interaction, network position);
- steps or a proof of concept against the **demo** or a **local** setup;
- affected files, versions or commits.

Never test against other people's vaults, and never upload real personal data to public storage
(Arweave, IPFS) while testing.

## What to expect

- We aim to acknowledge reports within **7 days** and to agree on a fix and disclosure date with you.
- Fixes are released on `main`; the advisory credits you unless you prefer otherwise.
- There is no bug bounty at this time.

## Scope

In scope: the web app (`app/`), the contracts (`contracts/`), the export tools (`app/tools/`) and
the build and deployment configuration in this repository.

Out of scope: the third-party services the app can use (ledger endpoints, bundlers and paymasters,
ArDrive Turbo, Pinata, ZKPassport); please report issues in those to their maintainers. The demo
at GitHub Pages simulates the ledger in your browser and holds no shared data.

## Supported versions

Only the latest commit on `main` receives fixes until the first stable release.
