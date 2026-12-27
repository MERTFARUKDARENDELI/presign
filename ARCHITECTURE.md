# Presign — Architecture

Snapshot of the code at `026703a` (branch `plan/a5-network-compat`, 2026-12-02). The three A5 commits on top of
`e5bed08` (A5-01 mainnet naming, A5-02 CPI call tree, A5-03 v1 limits) were **merged into `main` through PR #21 on
2026-12-03** (merge commit `51b3d1a`). Where this document and the code disagree, the code wins; fix the document in the
same PR.

Contents: 1 Tech stack · 2 System overview · 3 Deployments · 4 Frontend · 5 Backend and API · 6 Analysis pipeline ·
7 Squads multisig inspection · 8 Secure Connect and the pre-sign review · 9 Browser extension · 10 AI layer ·
11 Presign Guard (on-chain program) · 12 Team policy · 13 Watchtower · 14 MCP server · 15 Wallet and token tools ·
16 External integrations · 17 Data flows · 18 Project structure and critical files · 19 Security architecture ·
20 Testing architecture

---

## 1. Tech stack

Versions are the ranges in `package.json`; "locked" is what `package-lock.json` / `Cargo.lock` resolves today.

### Web app, API, extension (TypeScript)

| Technology | Version | Used for |
|---|---|---|
| Node.js | `>=24` (`engines`); Docker images `node:24.22.3-slim` (pinned by digest) | Runtime for Next.js, Watchtower, MCP, scripts. Watchtower/MCP run `.ts` directly (type stripping) |
| Next.js | `16.4.5` (App Router, Turbopack) | Pages and API routes (`app/`), `proxy.ts` for CSP nonce and canonical-origin redirect |
| React / React DOM | `19.2.8` | UI |
| TypeScript | `^5` (locked 5.9.3; Dependabot PR #19 to 7.0.2 fails CI) | Everything except the Guard program |
| Tailwind CSS | `^4` (`@tailwindcss/postcss`) + `tw-animate-css` | Styling |
| shadcn/ui | CLI `^4.23.1` (dev), primitives on `@base-ui/react ^1.8.0`, `class-variance-authority`, `lucide-react` | `components/ui/*` |
| zod | `^4.6.6` (locked 4.6.7) | Every API input schema; OpenAPI request bodies are generated from them |
| @solana/web3.js | `^1.99.0` (v1, deliberately; `@solana/kit` migration is plan A5-09) | Transactions, messages, RPC types |
| @solana/spl-token | `^0.4.15` | SPL Token / Token-2022 layouts |
| @solana/wallet-adapter-base / -react | `^0.9.28` / `^0.15.40` | Wallet connection in the web app (Wallet Standard discovery, `wallets={[]}`) |
| @anthropic-ai/sdk | `^0.131.0` (Dependabot PR #16 to 1.10.0 open) | Claude explanations and the chat agent |
| Google Gemini | REST (`generativelanguage.googleapis.com`), no SDK | Backup explainer for pre-sign reviews only |
| @noble/curves | `^2.4.0` | Ed25519 (approval-confirmation signatures, signature checks) |
| bs58, buffer | `^6` | Encoding |
| @vercel/functions | `^3.12.0` | Vercel Custom Metrics (`lib/api/metrics.ts`) |
| server-only | `^0.0.1` | Keeps server modules out of client bundles |
| @sqds/multisig | `^2.1.4` (dev only) | Tests and scripts (building real Squads transactions); the app decodes Squads itself |
| rolldown | `^1.2.9` (dev) | Bundles the browser extension (`scripts/build-extension.mjs`) |
| Vitest | `^5.0.1` + jsdom 30, Testing Library | Unit, integration, security, UI and extension tests |
| fast-check | `4.11.0` | Property-based tests |
| Stryker | `10.1.1` (+ vitest runner) | Mutation testing (`npm run test:mutation`) |
| ESLint | `^9` + `eslint-config-next 16.4.5` (PR #18 to 10.x open) | Lint |
| node:sqlite (`DatabaseSync`) | built into Node 24 | Watchtower state |

### Presign Guard (Rust)

| Technology | Version | Used for |
|---|---|---|
| Rust toolchain | `1.89.0` (`guard/rust-toolchain.toml`) | Program build |
| anchor-lang | `"1.1.2"` in `Cargo.toml`, locked `1.2.0` (PR #12 to 1.2.2 open) | Program framework |
| Agave / `cargo build-sbf` | 3.1.10 | SBF build (CI and WSL) |
| litesvm | `0.10.0` (+ solana-message / -transaction / -signer / -keypair 3.x) | In-process program tests. PRs #13/#14 (solana-message 6, solana-keypair 4) fail the Guard CI job |

### Infrastructure and tooling

Vercel (two production projects, Git-connected to `main`), Railway (Watchtower, Docker, SQLite on a volume),
Upstash Redis REST or Vercel KV (shared single-use store and rate limits), GitHub Actions (CI, CodeQL, post-deploy
smoke, Dependabot), Claude Code (project hooks, skills and agents in `.claude/`).

---

## 2. System overview

```text
                         ┌───────────────────────────── Vercel (Next.js 16) ─────────────────────────────┐
 Browser (signer) ──────▶│ pages: / /verify /transaction /case/drift /connect /demo/sign /dashboard ...   │
   wallet-adapter        │                                                                               │
                         │ API (withApi: zod, rate limit, envelope, metrics)                             │
 Presign extension ─────▶│   /api/presign/*  ── lib/presign (session, connect, ownership, signing,       │
 (MV3, any site)         │                      decision, approval signer, replay)                       │
                         │   /api/transaction/* /api/multisig/inspect /api/guard/prepare /api/token ...  │
 Watchtower (Railway) ──▶│          │                                                                    │
 MCP server (stdio)  ───▶│          ▼                                                                    │
 3rd-party API callers ─▶│   analysis core: lib/transaction · lib/multisig · lib/squads · lib/guard      │
   (/api/v1, OpenAPI)    │                  lib/security (rules, engine) · lib/agent/gate · lib/policy   │
                         │                  lib/ai (explain only)                                        │
                         └──────┬───────────────┬───────────────┬──────────────┬─────────────────────────┘
                                ▼               ▼               ▼              ▼
                     Helius RPC / DAS     RugCheck,        Anthropic /     Upstash Redis
                     (public RPC          OtterSec verify  Gemini          (single use,
                      fallback)                                             rate limits)
                                │
                                ▼
                     Solana (mainnet / devnet) ◀── Presign Guard program (devnet only)
```

Principles that shape every module: deterministic rules decide; the AI explains; risk level and analysis status
are separate; missing data is never SAFE; every signal has evidence; the analyzed bytes are the signed bytes; no
wallet keys anywhere.

---

## 3. Deployments and environments

| Deployment | URL / place | Cluster | Notes |
|---|---|---|---|
| presign-app (Vercel) | https://presign-app.vercel.app | mainnet (`cluster: "mainnet-beta"` in API output) | Production; redeploys on every push to `main` |
| presign-devnet (Vercel) | https://presign-devnet.vercel.app | devnet | Guard demo (`NEXT_PUBLIC_GUARD_PROGRAM_ID` set) |
| Old alias | https://solana-ai-defender.vercel.app | — | Still serves without a redirect (OPS-005, owner step) |
| Watchtower (Railway) | project `presign-watchtower`, `Dockerfile.watchtower` | asks `PRESIGN_API_URL` (last seen: devnet instance) | Telegram bot `@presign_watchtower_bot`; redeploys from `main` |
| Staging | planned Vercel project `presign-staging` (`PRESIGN_ENVIRONMENT=staging`) | — | Not created yet (owner, A3-01) |

Live `/api/health` on 2026-12-04 (both sites, commit `cc309d9`): helius true, AI `CONFIGURED`, `aiBackup` false
(held back: `GEMINI_PAID_TIER` not set), session secret set, shared store configured and reachable,
`singleUse: "shared"`, `approvalSigning: "configured"`, `canonicalOrigin: null`. See `PROJECT_STATUS.md`.

Configuration is environment variables only (`.env.example` lists every name; never commit values):
cluster (`SOLANA_CLUSTER`, `NEXT_PUBLIC_SOLANA_CLUSTER`: `mainnet` | `mainnet-beta` | `devnet`), RPC (`HELIUS_API_KEY`,
`SOLANA_FALLBACK_RPC_URL`, `SOLANA_DISABLE_PUBLIC_FALLBACK`; self-hosted: `PRESIGN_ONLY_RPC_URL`, one RPC and no other outside service, `lib/outbound.ts`), AI (`ANTHROPIC_API_KEY`, `AI_MODEL`, `GEMINI_API_KEY`,
`GEMINI_MODEL`, `GEMINI_PAID_TIER`, `PRESIGN_AI_DAILY_LIMIT`), sessions and approvals (`PRESIGN_SESSION_SECRET`,
`PRESIGN_SESSION_SECRET_PREVIOUS`, `PRESIGN_APPROVAL_SIGNING_KEY`, `PRESIGN_SINGLE_INSTANCE`), store
(`UPSTASH_REDIS_REST_URL` / `_TOKEN`, or Vercel KV `KV_REST_API_URL`), origin (`PRESIGN_CANONICAL_ORIGIN`,
`PRESIGN_PUBLIC_URL`, `PRESIGN_TRUSTED_PROXY_HOPS`, `PRESIGN_ENVIRONMENT`), alerts (`PRESIGN_ALERT_WEBHOOK_URL`),
token data (`RUGCHECK_API_KEY`, `RUGCHECK_DISABLED`), verified builds (`OTTERSEC_DISABLED`), Guard (`NEXT_PUBLIC_GUARD_PROGRAM_ID`), policy
(`PRESIGN_POLICY_FILE`), operator UI (`NEXT_PUBLIC_PRESIGN_OPERATOR_TOOLS`), Watchtower (`TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`, `WATCH_MULTISIGS`, `WATCH_GUARDS`, `POLL_SECONDS`, `ALERT_WEBHOOK_URL`, `ALERT_EXISTING`,
`PRESIGN_API_URL`, `PRESIGN_SERVICE_TOKEN`, `WATCH_DB`).

---

## 4. Frontend

Next.js App Router. Server components by default; interactive parts are `*Client.tsx` client components.
Wallet connection: `components/providers/WalletProviders.tsx` (wallet-adapter with Wallet Standard discovery, so
Phantom / Solflare / Backpack appear when installed; only Phantom has been exercised for real, on devnet).

| Route | File | Purpose |
|---|---|---|
| `/` | `app/page.tsx` (+ `components/home/*`) | Product home: signing path, decision table, wallet start |
| `/verify` | `app/verify/VerifyClient.tsx` | Squads proposal / multisig / guard inspection (Signer Brief, proposal report, guard views, policy card) |
| `/transaction` | `app/transaction/TransactionClient.tsx` | Paste a serialized transaction or signature → decode, simulate, rules, sign panel |
| `/your-data` | `app/your-data/page.tsx` | What happens to a visitor's data; each statement is tied to the code by `tests/security/your-data.test.tsx`. Not the legal notice |
| `/private` | `app/private/` | Private check (plan 2.1, first version): the transaction analysis in the visitor's browser, through their own RPC provider. `lib/private/engine.ts` is the server's `analyzeTransaction`, bundled by `scripts/build-private-engine.mjs` into the generated `public/private-engine.js` (server-only modules need an entry in its `REVIEWED` list). Before the page takes a transaction it locks itself with a second CSP and tests the lock (`lib/client/private-lock.ts`). RugCheck, OtterSec and AI are off; it does not sign |
| `/case/drift` | `app/case/drift/page.tsx`, `DriftReplay.tsx` | Replay of Drift's 2026-04-01 approvals from real bytes (`lib/demo/drift.ts`) |
| `/connect` | `app/connect/ConnectClient.tsx` | Secure Connect: context check → wallet picker → ownership signature |
| `/demo`, `/demo/sign` | `app/demo/*` | Wallet-scanner demo; pre-sign review demo generating real SAFE / suspicious / HIGH / CRITICAL / invalid requests |
| `/dashboard` | `components/dashboard/*` | Wallet dashboard: assets, token risk, security timeline (per tab), history |
| `/extension/review` | `app/extension/review/ExtensionReviewClient.tsx` | The review page the browser extension opens before the wallet |
| `/docs`, `/rules` | `app/docs/page.tsx`, `app/rules/page.tsx` | API / gate / MCP / Watchtower / policy docs; rule catalog from `lib/security/catalog.ts` |
| `/terms`, `/privacy`, `/privacy/kvkk` | `app/terms`, `app/privacy` | Legal texts from `lib/legal/texts.generated.ts`; 404 while `status` is not `final` |

Key components: `components/presign/SigningReview.tsx` (the evidence-first review and the Cancel / Sign /
"I understand the risk — sign anyway" buttons), `OwnershipGate.tsx`, `PresignConnectionCard.tsx`, `CheckList.tsx`;
`components/multisig/SignerBrief.tsx`, `ProposalReport.tsx`, `MultisigOverview.tsx`; `components/guard/GuardViews.tsx`,
`GuardActionButtons.tsx`; `components/transaction/TransactionReport.tsx`, `InstructionList.tsx` (CPI tree indented
by depth), `SignPanel.tsx`; `components/security/RiskDetails.tsx`, `badges.tsx`; `components/ai/AiChat.tsx`;
`components/policy/PolicyEditor.tsx` (policy kept in the browser, `lib/client/policy-store.ts`);
`components/layout/SiteNav.tsx` (`lib/navigation.ts`). Client API calls go through `lib/client/api.ts` and
`lib/presign/client.ts`.

Design language: dark, near-black backgrounds, white type, restrained violet/green accents, evidence-first cards;
no risk state shown by color alone.

---

## 5. Backend and API

All routes are Next.js route handlers under `app/api/**/route.ts`, each wrapped in `withApi` (`lib/api/handler.ts`):
per-client rate limit (`lib/api/rate-limit.ts`, shared store when configured), body size limit (`readJsonBody`),
zod validation, `AppError` → code/message, unknown errors → generic 500 (details only in redacted server logs,
`lib/api/logger.ts`), metrics (`lib/api/metrics.ts`), and the `{ success, data, error }` envelope
(`lib/api/response.ts`). Same-origin checks for browser-only routes (`lib/api/same-origin.ts`), client IP from a
configured number of trusted proxy hops (`lib/api/trusted-proxy.ts`), a global daily AI cap (`takeGlobalCap`).

| Route | Method | Library entry point | Notes |
|---|---|---|---|
| `/api/transaction/analyze` | POST | `analyzeTransaction` (`lib/transaction/analyze.ts`) | Machine gate in the result |
| `/api/transaction/submit` | POST | `submitAnalyzedTransaction` (`lib/transaction/submit.ts`) | Relays only a signed tx bound to a sealed approval or a prepared Guard tx; idempotent by bytes hash |
| `/api/transaction/status` | GET | — | Signature status |
| `/api/multisig/inspect` | POST | `inspect` (`lib/multisig/inspect.ts`) | Proposal, multisig or guard (by account kind) |
| `/api/guard/prepare` | POST | `prepareGuardTransaction` (`lib/guard/prepare.ts`) | Unsigned veto / execute / cancel for the user's wallet |
| `/api/token` | GET, POST | `lib/token/scanner.ts` | Token risk |
| `/api/wallet`, `/api/wallet/scan`, `/api/wallet/history` | GET, POST (the pages use POST: addresses stay out of request logs) | `lib/wallet/scan.ts`, `lib/solana/history.ts` | Public-address-only wallet tools |
| `/api/cleanup/prepare`, `/api/cleanup/submit` | POST | `lib/cleanup/*` | Burn / close / revoke (reclaim rent) |
| `/api/presign/session` | GET, DELETE | `ensureSession` (`lib/presign/tokens.ts`) | Session cookie |
| `/api/presign/connect` | POST | `createConnection` (`lib/presign/connection.ts`) | Validated connection request, domain analysis |
| `/api/presign/nonce` | POST | `createOwnershipChallenge` (`lib/presign/ownership.ts`) | Ownership message + sealed nonce |
| `/api/presign/connect/verify` | POST | `verifyOwnership` | Verifies the ownership signature, sets the wallet cookie |
| `/api/presign/signing/analyze` | POST | `analyzeSigning` (`lib/presign/signing.ts`) | Decode → simulate → rules → decision; returns a sealed analysis token |
| `/api/presign/signing/approve` | POST | `approveSigning` | Checks hash, wallet, session, expiry, single use, override; returns a short-lived approval |
| `/api/presign/signing/verify-approval` | POST | `confirmApprovalForExtension` | Extension asks before the wallet; answer signed with the approval key |
| `/api/presign/signing/explain` | POST | `explainSigningFindings` (`lib/presign/explain.ts`) | Optional AI explanation of sealed findings |
| `/api/presign/demo/request` | POST | `lib/presign/demo.ts`, `demo-scenarios.ts` | Real unsigned demo requests for `/demo/sign` |
| `/api/ai/chat`, `/api/ai/diagnose` | POST | `lib/ai/agent.ts`, `lib/ai/status.ts` | Chat agent with tool budget; provider readiness (no tokens spent) |
| `/api/demo`, `/api/demo/cleanup` | GET / POST | `lib/demo/scenario.ts` | Demo data |
| `/api/health` | GET | — | Cluster, providers, store, approval signing, environment, commit, open RPC circuits |
| `/api/v1/{transaction/analyze, multisig/inspect, token, health}` | as above | aliases of the unversioned routes | Public contract; `public/openapi.json` generated from `lib/api/openapi.ts` |

Sessions and tokens (`lib/presign/tokens.ts`): `base64url(JSON).base64url(HMAC-SHA256)` sealed with
`PRESIGN_SESSION_SECRET` (≥ 32 chars, required in production; rotation through `_PREVIOUS`); session 12 h,
connection request 10 min, ownership challenge 5 min, analysis 5 min, approval 2 min. Single use
(`consumeOnce`, `lib/presign/replay.ts` → `claimOnce` in `lib/api/shared-store.ts`): production refuses single-use
claims (503 `SHARED_STORE_NOT_CONFIGURED`) without a shared store unless `PRESIGN_SINGLE_INSTANCE=true`.

RPC (`lib/solana/client.ts`, `rpcCall`): Helius first, public RPC fallback (`api.mainnet.solana.com` /
`api.devnet.solana.com`) unless disabled; 4 requests in flight per provider, queue of 500, timeouts and bounded
retries; circuit breaker per provider (5 provider-down failures → skipped 30 s → one probe). Timeouts / 5xx count
only on methods without caller-chosen parameters, so a caller cannot switch a provider off for everyone.

---

## 6. Analysis pipeline (transactions)

```text
input (base64 / base58 bytes or a signature)        lib/transaction/input.ts  parseTransactionInput
  → size / limit checks                             lib/transaction/limits.ts (legacy & v0: 1,232 B; v1: 4,096 B;
                                                    ≤ 64 accounts, no duplicates; v1 ≤ 12 signatures, ≤ 64 ixs)
  → decode                                          lib/transaction/decoder.ts decodeTransaction
       lookup tables resolved                       simulate.ts resolveLookupTables
       System, SPL Token, Token-2022 (token2022.ts), Stake, Bubblegum, BPF upgradeable loader, Squads v4,
       Presign Guard, Memo, Compute Budget, any Anchor program through its on-chain IDL (lib/anchor/*:
       legacy IDL account or Anchor 1.x Program Metadata; URL-sourced IDLs refused)
       offline signers (offline-signers.ts): durable nonce, Anza programmatic signer, Blueshift Vector
  → simulate                                        lib/transaction/simulate.ts simulateTransaction
       pre-state snapshot, balance / token / account diffs (effects.ts), slot drift ≤ 150,
       concurrent-change bounds, inner instructions placed in a CPI call tree (inner.ts, stack height ≤ 9)
  → rules                                           lib/security/rules/{transaction,transaction-extra,asset,
                                                    token,wallet,multisig,guard}.ts, text-signals.ts,
                                                    url-reputation.ts, lib/verify/upgrade.ts
  → assessment                                      lib/security/engine.ts buildAssessment (evidence asserted,
                                                    score from SEVERITY_WEIGHT, level = max signal)
  → gate (machines)                                 lib/agent/gate.ts gateFor
  → decision (humans, pre-sign flow only)           lib/presign/decision.ts deriveDecision
  → explanation (optional)                          lib/transaction/explain.ts, lib/presign/explain.ts
```

- **Risk level** `SAFE | LOW | MEDIUM | HIGH | CRITICAL` (+ verdict `UNKNOWN`) and **analysis status**
  `COMPLETE | PARTIAL | INSUFFICIENT_DATA | UNAVAILABLE` are separate (`lib/security/risk.ts`, `types.ts`).
  SAFE needs COMPLETE.
- **Signals** have a code, a
  severity, a category and evidence (source such as `ONCHAIN_RPC`, observed value, rule); for example
  `TX_UNLIMITED_APPROVAL`, `TX_CPI_DEPTH_UNVERIFIED`. Authority changes use
  `MS_AUTHORITY_LEAVES_MULTISIG` / `_TO_SINGLE_KEY` / `_REMOVED` / `_INTERNAL` / `_TO_GUARD`. About 125 rules are
  catalogued in `lib/security/catalog.ts` and rendered at `/rules`.
- **Machine gate** (`gateFor`): HIGH/CRITICAL → `block`; MEDIUM, UNKNOWN, not COMPLETE, or a LOW signal listed in
  `LOW_SIGNALS_NEEDING_REVIEW` → `require_human_review`; otherwise `no_known_risk`. Overviews of a multisig's or a
  guard's standing setup carry no gate.
- **Human decision** (`deriveDecision`): `technicalValidation` `VALID | UNVERIFIABLE | INVALID`,
  `recommendedAction` `SIGN | REVIEW | CAUTION | DO_NOT_SIGN | CANNOT_VERIFY`, `requiredConfirmation`
  `NONE | ACKNOWLEDGE | EXPLICIT_OVERRIDE | NOT_ALLOWED`, `userCanOverride` (false when not VALID).
- Submitting v1 transactions is refused (`SUPPORTED_TX_VERSION`); they are decoded and analyzed.

---

## 7. Squads multisig inspection (the core use case)

Squads v4 program `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`.

```text
/verify input: Squads app link · proposal / transaction / multisig / guard address · "<multisig> #<n>"
  → lib/multisig/input.ts           parse the reference
  → lib/multisig/chain.ts           fetch multisig, proposal, vault / config / batch transaction, transaction buffer
  → lib/squads/decode.ts            Borsh decoders (lib/squads/borsh.ts), 36 instruction names, 7 account types,
                                    PDAs (lib/squads/pda.ts)
  → lib/multisig/payload.ts         rebuild the vault message; an executing member prepended as fee payer;
                                    lookup-table program ids promoted; signers the multisig cannot provide flagged
  → lib/transaction/*               decode + simulate the vault payload exactly as the vault would run it
  → lib/multisig/privileged.ts      every authority change classified: outside the multisig / single member /
                                    removed / internal / to its own Presign Guard
  → lib/multisig/history.ts         the proposal's own history: votes that landed through a durable nonce or an
                                    offline signer ("signed in advance", nonce idle time); up to 24 landed
                                    transactions per proposal (the oldest plus the most recent)
  → lib/security/rules/multisig.ts  governance weakening, timelock, threshold, config authority, drains, upgrades
  → lib/policy/evaluate.ts          optional team policy
  → lib/multisig/brief.ts           buildSignerBrief: one screen per signer ("what it does, who controls what after")
  → lib/multisig/inspect.ts         inspectProposal / inspectMultisig / inspect → API, Watchtower, MCP
```

Batches are inspected up to their first 10 transactions (larger ones are PARTIAL). A multisig address returns its
setup posture and recent proposals with verdicts (`OVERVIEW_LIMITS`).

Signer-facing explanation: the Signer Brief states the action, the state after execution (who holds each
authority), multisig control, time lock, durable-nonce exposure, simulation outcome, and the deterministic verdict
with evidence links; the AI can explain it in plain language but cannot change it.

---

## 8. Secure Connect and the pre-sign review (human signing)

Spec: `docs/product/pre-sign-gate-directive.md`. State machine: `lib/presign/flow.ts` (`FLOW_STATES`: IDLE →
PRE_CONNECT_CHECK → … → SECURITY_REVIEW → USER_APPROVAL → OPTIONAL_RISK_OVERRIDE → WALLET_SIGNING → SIGNED →
OPTIONAL_SUBMISSION → DASHBOARD, plus failure states; `transition()` throws on an illegal step;
`walletSigningAllowedFrom`).

```text
1 GET  /api/presign/session            session cookie (HMAC-sealed id)
2 POST /api/presign/connect            PresignConnectionRequest: target origin/name validated, return URL
                                       allow-listed, domain analysis (lib/presign/domain.ts: HTTPS, punycode,
                                       lookalikes, suspicious TLD/subdomain) — missing target = UNKNOWN, never SAFE
3 wallet picker (only after the user continues)
4 POST /api/presign/nonce              ownership message ("proves wallet control, does not authorize a transfer")
5 POST /api/presign/connect/verify     signature verified, nonce consumed once, wallet cookie
6 POST /api/presign/signing/analyze    exact payload → decode, simulate, rules, decision; sealed findings + payload
                                       hash + ANALYSIS_VERSION bound to session and wallet (5 min)
7 (optional) POST …/signing/explain    AI explains only the sealed findings
8 POST /api/presign/signing/approve    user's choice checked against the computed risk (HIGH/CRITICAL need the
                                       explicit override; UNVERIFIABLE/INVALID cannot be approved); 2-min approval
9 wallet signs the exact analyzed bytes (web app: wallet-adapter; extension: after step 9b)
9b POST …/signing/verify-approval      extension's challenge; Ed25519-signed confirmation (approval-signer.ts)
10 (optional) POST /api/transaction/submit  relay of the signed bytes, re-checked against the approval
```

Rejected at any step: payload changed, wallet changed, session changed, expired, replayed, analysis missing,
nonce invalid → "Signing request changed after security analysis. Presign will not sign an unverified payload."
Orchestration helpers: `lib/presign/controller.ts` (`executeDecision`, `executeForwardedDecision`),
`lib/presign/interceptor.ts` (the `SigningInterceptor` boundary the extension implements),
`lib/presign/extension-bridge.ts`. Extra signing checks: what the dApp declared vs. what the simulation shows,
received fake/honeypot tokens (`received-tokens.ts`), address-poisoning recipients (`recipient-history.ts`), message
analysis (`message.ts`: hidden transactions, invisible characters, seed-phrase requests, other sites' names).

---

## 9. Browser extension (`extension/`)

Chrome MV3, version 0.1.0, not on the Chrome Web Store. Permissions: `storage`, `activeTab`; host permissions only
for the two Presign origins.

| File | Role |
|---|---|
| `src/inject.ts` (MAIN world, `document_start`) | Wraps Wallet Standard wallets and known injected providers (`window.solana` etc., including late or replaced ones); holds `signMessage` / `signTransaction` / `signAllTransactions` / `signAndSendTransaction` / `signIn` until Presign decides. Uses saved built-ins (`lib/primordials.ts`) so a page cannot tamper |
| `src/content.ts` (isolated world) | Bridge between the page hook and the background (`lib/channel.ts`, `lib/protocol.ts`) |
| `src/background.ts` | Opens `/extension/review` on the Presign origin, stores request bytes (`lib/store.ts`), verifies the approval |
| `src/lib/intercept.ts` | The interception logic; refuses what it cannot review while protection is on |
| `src/lib/approval*.ts`, `ed25519.ts`, `sha256.ts` | Fresh 32-byte challenge; accepts only a confirmation signed with the key pinned for that origin (`approval-keys.ts`) over challenge, payload hash, type, wallet, site, request id, expiry |
| `src/lib/siws.ts` | Sign In With Solana handling |
| `popup.html`, `src/popup.ts` | Per-site on/off |

Limits stated in README: a site written for one wallet can still reach it through that wallet's own page code;
the wallet's own window stays the final check. **Production origins pin no approval key yet** (see status), so the
production extension refuses every approval until the owner generates `PRESIGN_APPROVAL_SIGNING_KEY` and pins the
public key in `extension/src/lib/approval-keys.ts`. Build: `npm run build:extension` → `extension/dist/`;
`npm run package:extension` → `extension/release/*.zip`.

---

## 10. AI layer (`lib/ai/`)

- Default model `claude-sonnet-5-5` (`DEFAULT_AI_MODEL`, override `AI_MODEL`) through the official SDK
  (`lib/ai/client.ts`). Backup `gemini-3.8-flash` (`lib/ai/gemini.ts`, override `GEMINI_MODEL`) only for pre-sign
  explanations, only after Claude cannot answer, and in production only with `GEMINI_PAID_TIER=true`.
- Input is the structured, sealed findings only; untrusted on-chain / dApp text is sanitized (`sanitize.ts`).
  Output is checked (`reassurance.ts`): citations must resolve to real evidence ids, no downgrade or contradiction
  of the verdict; a contradicting answer is dropped, not shown.
- Chat agent (`agent.ts`, `tools.ts`): tools call the same analysis routes; budget 4 tools per step, 8 per request,
  2 heavy; `deterministicSummary` when no model answers. Global daily cap `PRESIGN_AI_DAILY_LIMIT` (default 2000).
- `status.ts` / `/api/ai/diagnose`: readiness without spending tokens.

---

## 11. Presign Guard (on-chain program)

Source `guard/programs/presign-guard/src/lib.rs` (Anchor), design `guard/DESIGN.md`, IDL `guard/idl/presign_guard.json`.
Program id `A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS` (`declare_id!`, `Anchor.toml` devnet + localnet).
**Deployed on devnet only, unaudited.**

Purpose: critical authorities (protocol admin, program upgrade authority, mint / freeze authority) are handed to a
Guard PDA. Using them requires scheduling an action that waits a fixed delay, during which **any single guardian
can veto**. The multisig keeps its routine authorities and stays fast.

| Account | Seeds | Fields |
|---|---|---|
| `Guard` | `["guard", create_key]` | `create_key`, `proposer` (the Squads vault), `guardians` (1–10), `delay_seconds`, `action_count`, bumps |
| Guard signer (PDA, no data) | `["signer", guard]` | Holds the critical authorities; signs only inside `execute` |
| `Action` | `["action", guard, index u64 LE]` | `guard`, `index`, `proposer`, `rent_payer`, `scheduled_at`, `eta`, `status` (Pending / Executed / Vetoed / Cancelled), `vetoed_by`, `executed_at`, `memo` (≤ 128 B), `instructions` (≤ 4 × {program id, account metas, data}) |

| Instruction | Who signs | Effect |
|---|---|---|
| `create_guard(config)` | create key, payer | New guard; delay 60 s – 30 days |
| `schedule(instructions, memo)` | proposer | Pending action, `eta = now + delay` |
| `veto()` | any guardian | Pending → Vetoed (until executed, also after `eta`) |
| `cancel()` | proposer | Pending → Cancelled |
| `execute()` | anyone | Pending and `now ≥ eta` → Executed (status written **before** the CPIs), each instruction invoked with the guard signer's seeds |
| `update_config(config)` | guard signer only | New proposer / guardians / delay; reachable only through a scheduled, delayed, vetoable action |
| `close_action()` | anyone | Closes a finished action; rent only to its payer |

Security mechanisms (invariants, each covered by one of the 11 LiteSVM tests in `tests/guard.rs`): the guard signer
signs only in `execute` for a Pending, past-eta, never vetoed/cancelled action; a scheduled instruction may require
exactly one signer, the guard signer (no smuggled authority); the only self-call allowed is `update_config`; a
guardian cannot veto only the action that removes exactly itself and nothing else (no key added, delay not
shortened, same proposer); bounds ≤ 4 instructions, ≤ 24 accounts each, ≤ 900 data bytes, ≤ 10 guardians;
`overflow-checks = true`. Events: `GuardCreated`, `ActionScheduled`, `ActionVetoed`, `ActionCancelled`,
`ActionExecuted`, `ConfigUpdated`. Errors: `GuardError` (NotProposer, NotGuardian, NotPending, …).

Devnet state: demo multisig `4o3HbAWnHJXQQhvd5uzsAv4uGwCMKKMWu532m9WFJUyo`, guard
`6f39E3LLfii5twDt9QAyHYu3jpiUBfbJUEGyh2bay3Gs` (10-minute delay), demo token
`9fXtKYAQ3CQpjrWxgPpZmMYnT3qFHPDxKgtaGsTnQdsJ`; the full schedule → CRITICAL → veto → refused execute scenario ran
end to end (`docs/guides/devnet-demo.md`, `scripts/devnet/guard-demo.ts`).

**Known gap:** the deployed devnet binary predates the 2026-10-18 tightening of the veto rule (invariant 4): on it a
compromised proposer can swap a guardian for its own key without that guardian being able to veto (on a
single-guardian guard nobody can). Upgrading it needs the owner's approval. Before mainnet (plan stage A15): raise
`MIN_DELAY_SECONDS` (60 s is for the demo; Presign flags `GUARD_SHORT_DELAY` under one hour), decide how outcomes
survive `close_action`, independent audit, sBPFv3 build (A5-05).

TypeScript side: `lib/guard/codec.ts` (instruction / account codec, IDL-checked), `analyze.ts` (decode scheduled
instructions and classify them like immediate ones; one level lower only when delay and veto are verified
on-chain), `inspect.ts` (guard and action views; closed indexes listed as closed), `prepare.ts` (unsigned veto /
execute / cancel for the user's wallet, 5-min sealed token, `removesOnlyGuardian`), `holders.ts` (recognizes a guard
signer whose proposer is the proposal's vault as "staying under the multisig's control"), `lib/security/rules/guard.ts`.

---

## 12. Team policy (`lib/policy/`)

One JSON file (`PRESIGN_POLICY_FILE` on the server, or the browser-side editor): approved authority holders,
actions that must go through Guard, minimum time lock / threshold, approved programs and recipients, outflow caps,
verified upgrades, `forbidDurableNonce`. Checked on every proposal in `/verify`, the API, Watchtower and MCP
(`evaluatePolicy`, `applyPolicy`); a rule that cannot be checked is flagged, never assumed.

---

## 13. Watchtower (`watchtower/`)

Node process (`main.ts`), SQLite via `node:sqlite` (`store.ts`, file `WATCH_DB`), Telegram bot (`bot.ts`, commands
`/watch`, `/unwatch`, `/check` for multisigs and guards, `/list`, `/forget`, `/help`), Slack / Discord webhooks, delivery and the
"Seen" button for critical alerts (`io.ts`, `core.ts`), limits (`limits.ts`: 20 targets per chat, 500 in all,
6 inspections a minute per person, 4 concurrent), backup with `VACUUM INTO` (`backup.ts`). It **polls** the
Presign API (`POLL_SECONDS`, default 30) — new proposals, executions, votes landing through durable nonces,
scheduled / vetoed Guard actions — and informs; it does not enforce. Runs on Railway from `Dockerfile.watchtower`.

## 14. MCP server (`mcp/`)

`mcp/server.ts` + `mcp/protocol.ts`: JSON-RPC over stdio, no SDK dependency. Tools: `presign_verify_transaction`,
`presign_inspect_multisig`, `presign_check_token`. It calls a Presign instance's HTTP API (`PRESIGN_API_URL`) and
returns the deterministic `gate` for agents. stdio only; HTTP would need authentication first (A16-06).

## 15. Wallet and token tools (the original engine)

`lib/wallet/` (read-only scan of a public address), `lib/token/` (authorities, Token-2022 extensions,
concentration, age, metadata phishing; RugCheck as an external opinion, zero values treated as unknown — rule 3),
`lib/cleanup/` (burn / close / revoke with rent reclaim, prepared unsigned, relayed only after the wallet signs).

---

## 16. External integrations

| Service | Where | How it is used | Failure behaviour |
|---|---|---|---|
| Helius RPC + DAS | `lib/solana/config.ts`, `client.ts`, `das.ts` | All chain reads, simulation, assets (`{mainnet,devnet}.helius-rpc.com` with `HELIUS_API_KEY`) | Public RPC fallback; circuit breaker; never SAFE when data is missing |
| Public Solana RPC | `lib/solana/config.ts` | Fallback (`api.mainnet.solana.com`, `api.devnet.solana.com`) | Can be disabled |
| RugCheck | `lib/token/rugcheck.ts` | Token opinion (`api.rugcheck.xyz`) | Opinion only; zero values unknown; can be disabled |
| OtterSec verified builds | `lib/verify/upgrade.ts` | Program upgrade hash vs. verified build (`verify.osec.io`) | Unreadable buffer → HIGH; no answer or turned off (`OTTERSEC_DISABLED`) → "not checked", PARTIAL |
| Anthropic | `lib/ai/client.ts` | Explanations, chat | Deterministic summary; verdict unchanged |
| Google Gemini | `lib/ai/gemini.ts` | Backup explanations | Off in production without `GEMINI_PAID_TIER=true` |
| Upstash Redis / Vercel KV | `lib/api/shared-store.ts` | Single use, rate limits, relay results | Production refuses single use without it; unreachable → fail closed |
| Telegram Bot API | `watchtower/io.ts` | Alerts, commands | Retry-after handling |
| Slack / Discord webhooks | Watchtower, `lib/api/alerts.ts` | Alerts, operator alerts | Never tested live |
| Vercel | hosting, Custom Metrics | Production deploys from `main` | — |
| Railway | Watchtower hosting | Redeploys from `main` | Restarts on failure |
| GitHub Actions | `.github/workflows/` | CI, CodeQL, post-deploy smoke, Dependabot | CI does not gate Vercel deploys |

No server request takes its host from user input (`tests/security/outbound-requests.test.ts`).

---

## 17. Data flows

**A. Proposal verification (`/verify`, API, Watchtower, MCP)**: reference → chain loads (RPC) → Squads decode →
vault payload rebuilt → transaction decode + simulation → privileged / history / multisig rules → policy →
assessment + gate → Signer Brief → (optional) AI explanation of the attested findings.

**B. Human signing in the web app (`/connect`, `/demo/sign`, `/transaction` sign panel)**: §8 steps 1–10; the wallet
popup opens only after `approve` returns, for exactly the analyzed bytes.

**C. Signing on a third-party site (extension)**: site calls the wallet → `inject.ts` holds it → background stores
the bytes and opens `/extension/review` → steps 6–8 on the Presign origin → background sends a challenge to
`verify-approval` → checks the Ed25519 confirmation against the pinned key → forwards exactly the approved bytes to
the wallet; Cancel / close never reaches the wallet.

**D. Watchtower alert**: poll cycle → `/api/multisig/inspect` per target → diff against SQLite state → formatted
alert (escaped HTML, defanged links) → Telegram / webhooks → "Seen" acknowledgement.

**E. Guard action**: Squads proposal whose vault instruction is `guard.schedule(...)` → Presign decodes the scheduled
instructions (CRITICAL if they hand authority away) → Watchtower announces the countdown → a guardian vetoes
through `/api/guard/prepare` + their own wallet + `/api/transaction/submit`, or anyone executes after `eta`.

---

## 18. Project structure and critical files

```text
app/                  pages (§4) and API routes (§5); app/api/v1 aliases
components/           UI: ai, cleanup, dashboard, guard, home, layout, legal, multisig, policy, presign,
                      providers, security, transaction, ui (shadcn primitives), wallet
lib/
  agent/gate.ts       machine gate (block / require_human_review / no_known_risk)
  ai/                 providers, prompts, sanitize, reassurance check, chat agent, tools, status
  anchor/             on-chain IDL loading (legacy account, Program Metadata) and decoding
  api/                withApi, envelope, errors, rate limit, shared store, metrics, OpenAPI, logger, alerts
  cleanup/            burn / close / revoke
  client/             browser-side API client, policy store
  demo/               Drift replay facts and fixtures, demo scenarios
  guard/              Guard codec, analysis, inspection, transaction preparation
  legal/              legal texts (generated from docs/legal) and renderer
  multisig/           Squads proposal / multisig inspection, payload, privileged changes, history, brief
  policy/             team policy schema, file loading, evaluation
  presign/            Secure Connect, ownership, signing analysis / approval, decision, flow, tokens, replay,
                      approval signer, domain / message / recipient / received-token checks, explain
  security/           risk types, engine, catalog, rules/*, CSP, text signals, URL reputation, timeline
  solana/             RPC client (limits, breaker), cluster config, accounts, DAS, history, send, wallet
  squads/             Squads v4 constants, Borsh, decoders, PDAs
  token/, wallet/     original token and wallet scanners
  transaction/        input, limits, decoder, CPI tree, Token-2022, offline signers, simulate, effects,
                      analyze, submit, submissions (idempotent relays), explain
  validation/         zod schemas
  verify/upgrade.ts   program upgrade hash vs. verified builds
extension/            MV3 extension (§9)
guard/                Anchor workspace: programs/presign-guard (lib.rs, tests/guard.rs), idl/, DESIGN.md
watchtower/           alerting service (§13)
mcp/                  MCP server (§14)
scripts/              audit gate, extension build/package, e2e (local runner, mock RPC, no-network shim),
                      ops (approval key, smoke), devnet Guard demo, research (census, hash check)
tests/                unit, integration, security, ui, extension, fixtures (real mainnet / devnet bytes),
                      helpers, stubs, setup.ts
docs/                 adr/, api/, guides/, legal/, ops/, product/, research/, security/, status/, business/,
                      archive/hackathon/ (internal/ and colosseum/ are local-only)
.claude/              hooks (secret guard, command guard, typecheck on stop), skills, review agents
.github/              CI (ci.yml: web, audit, guard, extension-e2e, self-host), codeql.yml, post-deploy.yml,
                      CODEOWNERS, dependabot.yml
proxy.ts              per-request CSP nonce, canonical-origin 308 redirect
```

Most critical functions (change only with tests and the matching skill loaded):
`analyzeTransaction`, `decodeTransaction`, `applyInnerInstructions`, `simulateTransaction`, `diffSnapshots`,
`buildAssessment`, `gateFor`, `deriveDecision`, `inspect` / `inspectProposal`, `buildVaultPayload`,
`loadProposalHistory`, `buildSignerBrief`, `analyzeSigning`, `approveSigning`, `confirmApprovalForExtension`,
`verifyApprovalForSubmit`, `submitAnalyzedTransaction`, `sealToken` / `openToken`, `consumeOnce` / `claimOnce`,
`rpcCall`, `withApi`, `prepareGuardTransaction`, `evaluatePolicy`, `explainSigningFindings`, the extension's
`intercept.ts` and `approval.ts`, and the Guard program's `execute` / `veto` / `schedule`.

---

## 19. Security architecture

- Headers: CSP with a per-response nonce (`proxy.ts`, `lib/security/csp.ts`), `X-Frame-Options: DENY`, nosniff,
  strict referrer, restrictive Permissions-Policy (`next.config.ts`).
- Input: zod on every route, body limits, per-route rate limits, same-origin checks, trusted-proxy hop count.
- Output: envelope only; no internal error text; logs redact keys, tokens, cookies (`lib/api/logger.ts`).
- SSRF: fixed outbound hosts only; URL-sourced IDLs refused; metadata URIs never loaded by the UI.
- Integrity: sealed tokens, single use through the shared store, payload hash binding, Ed25519 approval
  confirmations with pinned keys, idempotent relays keyed by the signed bytes' hash.
- Supply chain: `npm run audit:gate` with a dated allowlist (`bigint-buffer` chain, review by 2027-01-10), Dependabot,
  CodeQL, pinned Docker base images, `persist-credentials: false` in CI.
- Repository: `SECURITY.md` (GitHub private vulnerability reporting), `public/.well-known/security.txt`,
  CODEOWNERS; branch protection on `main` is an owner setting not yet enabled.

## 20. Testing architecture

- Vitest (`vitest.config.mts`, setup `tests/setup.ts`): 1,442 tests in 105 files pass on `026703a` (2026-12-02,
  local, ~18 s). No network: RPC mocked at the edge; `scripts/e2e/no-network.mjs` can prove it.
- Security tests guard the architecture itself: route inputs and envelope, outbound hosts, claims, invisible
  characters, no server signing, log redaction, CSP, cluster config, Claude hooks.
- Drift fixtures are real mainnet bytes; Squads and Guard discriminators are recomputed from names in tests.
- Extension e2e in real Chrome (`scripts/extension-e2e.mjs`, isolated by `scripts/e2e/local.mjs` with a mock RPC and
  fake wallets): 96/96 checks locally on 2026-12-01; a CI job runs it headless.
- Guard: 11 LiteSVM tests (`cargo test -p presign-guard`), IDL checked against the TS codec.
- Mutation testing (Stryker, `npm run test:mutation`, not in CI) over `lib/security/**` and `lib/agent/gate.ts`;
  property tests (fast-check), e.g. on the CPI call tree.
