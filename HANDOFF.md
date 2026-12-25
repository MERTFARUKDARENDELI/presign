# Presign — Project handoff

Written 2026-12-02, last updated 2026-12-25 (`main` at `ce6340c`), from the code, the repository's own documents,
the live `/api/health` endpoints, GitHub (PRs, CI) and the history of earlier Claude Code sessions on this project.
Purpose: a new Claude session (Mert's or Tarık's) should be able to work on Presign like a developer who has been
on the project from the start. Facts that could not be confirmed are marked **[unverified]**.

## How to use this set of documents

A new session loads `CLAUDE.md` automatically. Then read, in this order:

1. **This file** — overview, history, decisions and why, what is in flight, open questions.
2. [ARCHITECTURE.md](ARCHITECTURE.md) — stack, modules, routes, data flows, Presign Guard, integrations, critical files.
3. [PROJECT_STATUS.md](PROJECT_STATUS.md) — the snapshot at the top (completed, partial, known issues, to test).
4. [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md) — priorities, the rest of stage A5, the lane split, later stages.
5. The skill for the area you touch (`.claude/skills/presign-*`), then the code itself.

| Requested section | Where |
|---|---|
| 1 Project overview | §1 below |
| 2 Tech stack | ARCHITECTURE.md §1 |
| 3 System architecture | ARCHITECTURE.md §2–§10, §17 |
| 4 Project structure | ARCHITECTURE.md §18 |
| 5 Features and workflow | §2 below, ARCHITECTURE.md §6–§9 |
| 6 Smart contract details | ARCHITECTURE.md §11, `guard/DESIGN.md` |
| 7 API and integrations | ARCHITECTURE.md §5, §16, `/docs`, `public/openapi.json` |
| 8 Current project status | PROJECT_STATUS.md (snapshot) |
| 9 Technical decisions | §4–§5 below, `docs/adr/` |
| 10 Development roadmap | DEVELOPMENT_ROADMAP.md |
| 11 Development rules | CLAUDE.md |

---

## 1. Project overview

**What Presign is.** A pre-sign verification layer for Solana. It takes what someone is about to sign — a Squads v4
multisig proposal, a serialized transaction, a message — reads it straight from chain, decodes every instruction,
simulates it, runs deterministic rules, and tells the signer in one screen, with evidence, **what it does and who
controls what afterwards**. Tagline: "Know exactly what you sign." (a goal, not a guarantee). Public beta, Apache-2.0.

**Problem.** Multisig signers approve bytes and a UI summary. Wallet previews are built for dApp drainers, not
governance: they do not say that an `updateAdmin` argument hands the protocol to an address the multisig does not
control, or that a signature stays valid for weeks (durable nonce). Drift Protocol (2026-04-01, about $285–295M of
users' funds) is the reference case: no contract bug and no stolen key; two of five council members had pre-signed
durable-nonce transactions on a 2-of-5 multisig whose time lock had been removed, and the admin takeover proposal
was created and executed one second apart. Presign replays those exact bytes as CRITICAL ("Admin moves outside the
multisig", "This signature never expires") — a replay, never a claim that Presign would have stopped the attack.
Census (2026-09-27): 157,117 Squads v4 multisigs on mainnet, 98.2 % with no time lock.

**Target audience.** First customers (ADR-002, proposed): Squads multisig teams below the coverage of the big
security vendors' free programs, plus treasury / fund operations. Also: individual signers (web app, extension),
wallets, custodians, bots and AI agents (HTTP API, `/api/v1`, MCP with a deterministic gate).

**Core features.** `/verify` (proposal and multisig inspection, Signer Brief), `/transaction` (any transaction),
Secure Connect + pre-sign review with human override (`/connect`, `/demo/sign`), browser extension (review on any
site before the wallet), Watchtower (Telegram / webhook alerts for watched multisigs and guards), team policy,
HTTP API and MCP server with the machine gate, wallet and token tools (the original scanner), Drift case study,
rule catalog (`/rules`), optional AI explanation (Claude; Gemini backup).

**Presign Guard's role.** Presign shows; Guard makes the dangerous actions **wait** and lets **any one honest guardian
stop them**. It is an Anchor program that holds a protocol's critical authorities (admin, upgrade, mint / freeze);
anything done with them is scheduled, waits a fixed delay, and can be vetoed by a single guardian, while the
multisig keeps routine authorities and stays fast. Presign decodes scheduled actions, Watchtower announces the
countdown, and the web app prepares the veto. Status: devnet only, unaudited, the devnet binary still has the
pre-2026-10-18 veto rule.

**Team.** Two founders: Mert (repository owner, `MERTFARUKDARENDELI`) and Tarık (`koselertarik-cmyk`). The owner holds
the Vercel team, the Railway project and the GitHub settings; which of these Tarık can access is **[unverified]**.

## 2. Product workflows (short)

- **Signer verifies a proposal:** paste a Squads link, an address or `<multisig> #<n>` into `/verify` → brief with
  verdict and status (e.g. CRITICAL · PARTIAL), decoded vault instructions, simulated balance changes, authority
  changes classified (outside / single member / removed / internal / own guard), votes signed in advance, policy
  result → optional AI explanation → the signer decides in their own wallet / Squads UI. The message hash is shown
  to compare on a hardware wallet.
- **Human signs through Presign:** connect (context and domain check; unknown target is UNKNOWN) → ownership message
  (authorizes nothing) → analyze the exact payload → review → Cancel / Sign / "I understand the (critical) risk —
  sign anyway" (one explicit confirmation) → approval bound to hash, wallet, session, expiry → wallet signs exactly
  those bytes → optional submit. Unverifiable requests: Cancel only.
- **Extension on a third-party site:** the hook holds the wallet call, Presign's review opens, the wallet gets only
  bytes whose approval Presign's server confirmed (Ed25519, pinned key). Enabled on production since 2026-12-04
  (pinned keys, PROJECT_STATUS known issue 1); not yet tried with a real wallet there (A8-02).
- **Team watches its multisig:** add the bot to the signers' Telegram group, `/watch <multisig>` → each new proposal's
  brief and nonce-landed votes arrive within one poll (30 s default). Polling, not enforcement.
- **Agent / backend:** `POST /api/v1/transaction/analyze` or MCP `presign_verify_transaction` → `gate`:
  `block` / `require_human_review` / `no_known_risk`; an automated signer must obey it.

## 3. History (why the code looks the way it does)

| Date | Event |
|---|---|
| 2026-09 (to 09-26) | Original engine "AI Web3 Security Agent & Defender": wallet / token scanner, deterministic risk rules, AI explanation, audits of 09-23 and 09-24, live read-only validation on mainnet (09-25) |
| 2026-09-27 | Renamed **Presign**, refocused on pre-sign verification for Solana multisigs; mainnet multisig census |
| 2026-10-02 | Presign Guard deployed on devnet; AI moved from OpenAI to Claude; Drift nonce trail found (nonce accounts created by a non-member 8 and 1 days before) |
| 2026-10-03 | Live on Vercel (presign-app, presign-devnet); Watchtower on Railway |
| 2026-10-05 → 10-19 | Internal audits (10-05, 10-09, 10-18/19) and their remediation; release branch `release/2026-10-10`; Phantom devnet runs (10-10, 10-17); durable-nonce replacement programs supported (10-16) |
| 2026-10-13 → 11 | Colosseum Crypto World's Fair 2026 submission (due 2026-10-13); result: **2nd place, University Track** (added to the README on 2026-11-10) |
| 2026-11-29/30 | Next.js 16.4.5 security update; local branches integrated; master plan v1.0 (24 stages, 295 items) and productization report written |
| 2026-11-30 → 12-02 | Plan stages A0–A4 executed and merged (PRs #5–#11 on 2026-12-02, deployed); A5-01..03 committed on `plan/a5-network-compat` (pushed 2026-12-03) |
| 2026-12-02 | Decision to develop in parallel with two developers and separate Claude sessions; these handoff documents |
| 2026-12-03 | A5-01..03 merged to `main` through PR #21 (merge commit `51b3d1a`), by the owner's decision before the other founder's review; these handoff documents follow with PR #20 |
| 2026-12-04 | Production approval keys pinned and live (PR #26); lane split confirmed |
| 2026-12-06 | Trade Guard merged and deployed (PR #39); first run of the production extension with Phantom, on devnet; approve-time expiry check (PR #43) |
| 2026-12-07 | First mainnet transaction through the extension (Phantom, jup.ag); fix for wallets that listen before the hook (PR #44, `ce6340c`) |
| 2026-12-25 | Internal audit of `ce6340c`; its first fixes opened as PRs #48–#54 |

## 4. Technical decisions (and why)

| Decision | Why | Where |
|---|---|---|
| Deterministic rules decide; AI only explains attested findings; citations must resolve to evidence; contradicting output is dropped | A security verdict must be reproducible and cannot be argued away by an LLM or by injected on-chain text | CLAUDE.md rule 5, `lib/ai/reassurance.ts`, `lib/ai/sanitize.ts` |
| Risk level and analysis status are separate; missing data is never SAFE | Incomplete analysis presented as "no risk" is the worst failure of a pre-sign tool | `lib/security/risk.ts`, `types.ts`, `engine.ts` |
| Two decision layers: fail-closed machine gate vs. human decision with explicit override | Bots must never sign HIGH / CRITICAL; people keep control of their own wallet ("Presign advises, the user decides"), but only for requests Presign actually understands | `lib/agent/gate.ts`, `lib/presign/decision.ts`, `docs/product/pre-sign-gate-directive.md` |
| Exact payload integrity: HMAC-sealed tokens, payload hash bound to session / wallet / expiry, single use, short TTLs | Stops "analyze transaction A, sign transaction B" | `lib/presign/signing.ts`, `tokens.ts`, `replay.ts` |
| Production requires a shared store for single use (else 503) | Per-instance memory on serverless lets an approval be replayed on another instance (audit finding) | `lib/api/shared-store.ts` (A1-10) |
| Signed approval confirmations for the extension; key in an env var first, KMS later behind one signer interface | A hijacked or hostile Presign origin must not be able to approve; owner decision 2026-11-30 | `lib/presign/approval-signer.ts`, `extension/src/lib/approval*.ts` (A2-04) |
| Keep `@solana/web3.js` v1 + wallet-adapter; migrate to `@solana/kit` only through an ADR, module by module | Avoid a second wallet / RPC stack and a big-bang rewrite of security-critical code | CLAUDE.md rule 1, roadmap A5-09 |
| Decode Squads v4 in-house (Borsh decoders, discriminators recomputed from names in tests); `@sqds/multisig` only as a dev dependency | Independence from the interface that created the proposal is the product's point; fewer runtime dependencies | `lib/squads/` |
| One RPC path with concurrency 4, timeouts, public fallback, circuit breaker that callers cannot trip | Helius 429s (rule 2); provider outages must fail as "unavailable", never as SAFE | `lib/solana/client.ts` (A3-11) |
| Guard: per-action delay + single-guardian veto, not the Squads time lock | The Squads time lock applies to every transaction and cancelling needs a threshold of votes, so almost nobody uses it; Guard slows only critical authorities and one honest key can stop an attack | `guard/DESIGN.md` |
| Guard bounds and "status before CPI" | Re-entrancy and resource limits; nothing can smuggle another signer into a scheduled instruction | `guard/programs/presign-guard/src/lib.rs` |
| Watchtower polls (SQLite, single process) | Simple and cheap for the hackathon / beta; streaming comes with Watchtower 2.0 (A9) | `watchtower/` |
| MCP over stdio, no SDK | Smaller attack surface; MCP servers exposed over HTTP leaked keys in 2026 | `mcp/`, `docs/ops/ai-agents.md` |
| Gemini backup only with `GEMINI_PAID_TIER=true` in production | Free-tier requests may be used to improve Google's products | `lib/ai/gemini.ts` (A1-11) |
| Public API versioned at `/api/v1` with OpenAPI generated from the zod schemas; unversioned routes kept for the app, extension, Watchtower, MCP | Third parties need a stable contract; gate values never change within v1 | `lib/api/openapi.ts`, `docs/api/versioning.md` (A3-22) |
| API keeps `cluster: "mainnet-beta"` while accepting `mainnet` in configuration | Solana dropped "beta" on 2026-11-16; the API output is a public contract | `lib/solana/cluster.ts` (A5-01) |
| CPI records placed in a call tree up to depth 8; unplaceable records make the analysis PARTIAL (`TX_CPI_DEPTH_UNVERIFIED`) | SIMD-0268 raises the depth limit; an unverifiable call tree must not be trusted | `lib/transaction/inner.ts` (A5-02) |
| Legal pages render only when the document says `status: final` (404 otherwise) | Nothing unreviewed goes live through a merge | `lib/legal/` (A4-03/04) |
| Claims are tested | Marketing words drifted into untrue claims before; `tests/security/claims.test.ts` now fails them | audit of 2026-10-09 |
| Proposed ADRs: Solana first (ADR-001), first customers (ADR-002), open core — decoder, rules, extension, Guard open; org / billing code, IOC data, enterprise integrations hosted (ADR-003), Neon Postgres + Drizzle, RLS by `org_id` (ADR-004) | Scope and business model; none approved yet by both founders | `docs/adr/` |

## 5. Approaches we abandoned (do not reintroduce)

- **OpenAI as the AI provider** (replaced by Claude on 2026-10-02).
- **Blocking the human on HIGH / CRITICAL** — replaced by recommend + explicit override; the block stays for machines.
- **Treating $0 liquidity / 0 holders as a scam signal** (false positives; rule 3).
- **A static demo modal that just says "HIGH"** — demos generate real requests through the production pipeline.
- **A second decoder or simulation path for the signing flow** — everything reuses `lib/transaction/`.
- **Per-instance single use in production** (replay across serverless instances).
- **A static CSP in `next.config.ts`** next to the per-request nonce CSP (it blocked every script).
- **Nonce early warning over RPC** (`getProgramAccounts` by nonce authority is refused or never finishes on Helius;
  ~240 nonce transactions/s on mainnet) — needs a Geyser / LaserStream stream (A7-07, A9-02).
- **Building multichain engines now** (EVM, Bitcoin, Cosmos…) — deferred to conditional stage A22 (ADR-001).
- **Pitch claims** like "no tool does this", "would have stopped Drift", "verified with Phantom", "audited",
  "real-time": not true or not evidenced (competitors exist: e.g. TxScope, Range, Squads/STRIDE open-source tools,
  Vetowall).

## 6. What is in flight right now

| Work | Branch / place | State | Owner |
|---|---|---|---|
| Fixes from the 2026-12-25 audit | PRs [#48](https://github.com/MERTFARUKDARENDELI/presign/pull/48), [#49](https://github.com/MERTFARUKDARENDELI/presign/pull/49), [#50](https://github.com/MERTFARUKDARENDELI/presign/pull/50), [#51](https://github.com/MERTFARUKDARENDELI/presign/pull/51), [#52](https://github.com/MERTFARUKDARENDELI/presign/pull/52), [#53](https://github.com/MERTFARUKDARENDELI/presign/pull/53), [#54](https://github.com/MERTFARUKDARENDELI/presign/pull/54) | Open, CI green, not merged. Merging deploys production. After #49 everyone runs `npm ci`; #51 changes the extension's signing path and has not been tried with a real wallet | Mert; review: Tarık |
| Stage A5 | `main` has A5-01..03 (PR #21) | A5-13 is in PR #49; the rest of A5-04..A5-14 not started, on new branches from `main` | Mert (Lane A; lane split confirmed by both founders 2026-12-04) |
| A8-02 real-wallet e2e | `main` has the isolated local harness and the [evidence log](docs/status/a8-02-real-wallets.md) (PR #25) | The five flows on three wallets are not done. Phantom runs of 2026-12-06/07 (devnet, and one mainnet transaction) are recorded in `PROJECT_STATUS.md`; test limits in [DEVELOPMENT_ROADMAP.md §5](DEVELOPMENT_ROADMAP.md) | Tarık (Lane B) |
| Dependabot PRs #12–#14, #16–#19, #46, #47 | GitHub | #13, #14, #19 fail CI; the others pass and are not reviewed | unassigned |
| Presign Trade Guard (perps and prediction orders, built for the Solana Perps & Prediction Markets hackathon) | `main`: merged through [PR #39](https://github.com/MERTFARUKDARENDELI/presign/pull/39) on 2026-12-06 (`4b74be9`), live on both sites (`/trade-guard`) | Jupiter Perps / Prediction, Phoenix Perps and DFlow decoders, trade rules with evidence, `trading` policy limits, Pyth-signed price checks, MCP agent demo. Tried in a wallet once: a Jupiter Prediction buy on mainnet (2026-12-07). **[unverified]** whether the submission (target 2026-12-08) was sent and its result | Mert (Lane A); submission: Tarık |
| Trade Guard follow-ups | [PR #41](https://github.com/MERTFARUKDARENDELI/presign/pull/41) (Tarık's notes 1–3 on #39) and [PR #40](https://github.com/MERTFARUKDARENDELI/presign/pull/40) (status docs) | Merged 2026-12-06 after Tarık's review (`488f32b`, `8d2ab76`); live on both sites. Note 4 (carried over from #22) is listed in `PROJECT_STATUS.md` | Mert; review: Tarık |

## 7. Starting a new session (checklist)

1. `git fetch origin --prune`; `git status`; know which branch you are on. Branch from `origin/main` unless you stack
   on an open stage branch.
2. `gh pr list` and §6 above: is someone already on it?
3. `npm ci` (Node 24), then `npm run typecheck && npm run lint && npm test` to see a green baseline.
4. Copy `.env.example` to `.env.local` with **development / devnet** values only (never production secrets). The
   secret-guard hook will refuse to read env files; that is intended.
5. Add the local-only excludes to `.git/info/exclude` (they are not cloned):
   ```text
   .claude/worktrees/
   CLAUDE.md.local-backup
   /docs/colosseum/
   /docs/hackathon/pitch-video-v2.tr.md
   /docs/hackathon/pitch-video.duo.md
   /docs/internal/
   ```
   Then get `docs/internal/` (master plan, productization report, owner checklists) from the other founder privately.
6. Load the matching `.claude/skills/presign-*` skill, read the module, write the failing test first.
7. Finish with the definition of done (CLAUDE.md), update `PROJECT_STATUS.md` rows for your item, push your branch,
   open a PR, ask the other founder to review. Never push `main`.

## 8. Open questions and unverified facts

- **Confirmed 2026-12-04:** the lane split in [DEVELOPMENT_ROADMAP.md §5](DEVELOPMENT_ROADMAP.md) (Lane A = Mert,
  Lane B = Tarık) was confirmed by both founders, and A8-02 (real-wallet e2e) is assigned to Tarık.
- **[unverified]** Tarık's access to Vercel, Railway, Upstash, Anthropic, Helius and the Telegram bot.
- **[unverified]** Which Presign instance Watchtower's public bot asks today (last observed: devnet).
- **[unverified]** Whether `PRESIGN_SESSION_SECRET` was removed from Vercel Preview environments (owner step, item 15).
- **[unverified]** Whether A5-03's account limit should be 96 in a later Agave release (the code uses 64; re-check
  against official Solana sources before changing).
- **[unverified]** The SIMD-0268 (CPI depth 8) activation date on mainnet; not active on any cluster as of 2026-12-02.
- The Gemini backup has never produced a live explanation; Slack / Discord delivery has never been tested live;
  Solflare, Backpack, Ledger and mobile wallets have never been tested.
- ADR-001..004 are proposals, not decisions, until both founders approve them.

## 9. Glossary

| Term | Meaning |
|---|---|
| Gate | Machine decision: `block` / `require_human_review` / `no_known_risk` |
| Verdict / level | SAFE · LOW · MEDIUM · HIGH · CRITICAL · UNKNOWN |
| Status / completeness | COMPLETE · PARTIAL · INSUFFICIENT_DATA · UNAVAILABLE |
| Signer Brief | One-screen summary of a proposal for a signer |
| Signed in advance | A vote that landed through a durable nonce or an offline-signer program |
| Offline signers | Durable nonces and their replacements (Anza programmatic signer, Blueshift Vector) |
| Guard signer | The Guard PDA `["signer", guard]` that holds critical authorities |
| Plan item | `A<stage>-<n>` from the master plan (e.g. A5-03) |
| Owner step | A setting, secret, purchase or merge only the repository owner can do (`docs/ops/manual-follow-up.md`) |
