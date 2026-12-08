# Contributing

Thanks for helping. Firstheld is small on purpose: lean code, few dependencies, everything
sensitive happens on the user's device.

## Set up

Requires Node.js 22 (see `.nvmrc`).

```bash
cd app && npm install && npm run dev          # demo mode at http://localhost:5173
cd contracts && npm install && npm run setup  # Foundry via npm, forge-std v1.17.0
```

## Before you open a pull request

```bash
cd app && npm run lint && npm test && npm run build
cd contracts && npm run fmt:check && npm test
cd app && npm run test:e2e                    # optional: full flow against a local chain
```

CI runs the same checks, plus CodeQL and a dependency audit. `npm run format` (app) and `npm run fmt`
(contracts) fix formatting. Run tools through the npm scripts rather than `npx`, which downloads a
registry package of the same name when the local tool is missing.

## Ground rules

- **No secrets in the repository or in `VITE_*` variables.** Everything in the web bundle is public.
- **Plain words in the interface.** `test/wording.test.ts` rejects blockchain jargon in user-facing text.
- **Cryptography, key handling, contracts and the proof format** need tests, and an update to
  `docs/ARCHITECTURE.md` or `docs/THREAT_MODEL.md` when behaviour changes.
- **New dependencies** need a reason in the pull request. Prefer the platform (Web Crypto, fetch) or
  what is already installed.
- Keep pull requests small and focused; describe what you checked.
- Security problems: follow [SECURITY.md](SECURITY.md), not the issue tracker.

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE), like the rest of the project.
