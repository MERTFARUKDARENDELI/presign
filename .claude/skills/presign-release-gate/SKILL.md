---
name: presign-release-gate
description: Presign's pre-merge / pre-release checklist — the CI jobs to reproduce locally, the security scans, the routes and APIs that must keep working, and the rule that a push to main deploys production. Use before saying work is done, before opening or merging a PR, before any release, and when asked whether a change is ready to ship.
---

# Presign release gate

**A push to `main` deploys both Vercel production projects at once** (presign-app = mainnet,
presign-devnet = devnet), independent of CI, and `main` has no branch protection
(PROJECT_STATUS.md). Never push or merge to `main` without the user's explicit go-ahead.

## 1. Reproduce CI locally (`.github/workflows/ci.yml`)

```
npm ci
npm run typecheck        # next typegen && tsc --noEmit
npm run lint
npm test                 # vitest, ~840 tests
npm run build
npm run build:extension
node scripts/audit-gate.mjs   # blocking: high/critical without an allowlist entry fails
```
Guard job (WSL, from `guard/`): `cargo build-sbf --manifest-path programs/presign-guard/Cargo.toml` and `cargo test -p presign-guard`.
Extension e2e: `npm run build && npm run build:extension:dev && node scripts/e2e/local.mjs` (headless Chrome, local mock RPC, every non-loopback request refused; set `CHROME_PATH`).

Report each result as it is. A failing step is reported with its output, never summarized as passed.

## 2. Security scans for the change

- Secrets: `gitleaks git . --redact` (and `gitleaks dir` on new files). `.env*` except `.env.example` must never be committed.
- Dependencies: the audit gate above; for Rust `cargo audit` / `cargo deny check` in WSL. New dependency → licence, maintenance and install scripts reviewed (`supply-chain-risk-auditor`).
- Workflow changes: `actionlint` and `agentic-actions-auditor`; third-party actions pinned to full commit SHAs.
- Security-relevant diff: `differential-review` or `claude-security` on the branch; findings checked with `fp-check` before they are reported as real.
- Risk-engine changes: `npx stryker run --mutate <changed files>`; investigate surviving mutants in comparisons and severities.

## 3. Behaviour that must not regress (CLAUDE.md §24–25, §42)

Routes: `/`, `/verify`, `/transaction`, `/case/drift`, `/docs`, `/dashboard`, `/demo` (and `/demo/sign` flows SAFE / HIGH / CRITICAL / INVALID).
APIs: `POST /api/transaction/analyze`, `POST /api/multisig/inspect`, `POST /api/guard/prepare`, `GET /api/token`, `GET /api/health`, `POST /api/transaction/submit`, and the `/api/presign/*` signing flow.
Semantics: machine gate still `block`s HIGH/CRITICAL for automation and MCP; humans can override only technically VALID requests; payload-hash binding rejects any changed payload; nothing signs server-side (`tests/security/no-server-signing.test.ts`); Watchtower and Guard assumptions intact.

## 4. Release notes

- Update `PROJECT_STATUS.md` when a capability, a verified deployment or a known limit changes (the repo's "Status:" commits do this).
- State what was verified, how, and what was not (e.g. "e2e not run: no Chrome on this machine").
- Mainnet-affecting changes (risk rules, gate, signing flow, wallet integration) get a human review before merge.
