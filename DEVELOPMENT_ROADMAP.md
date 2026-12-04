# Presign — Development roadmap

Last updated: 2026-12-03. Source: the founders' master plan v1.0 of 2026-11-30 (24 stages, 295 items,
`A<stage>-<n>` ids), which lives **locally** in `docs/internal/presign-master-plan.md` (excluded from git; share it
privately). This file is the public, engineering-level summary; when it and the plan disagree, ask the plan's owner
and fix this file. Current state: [PROJECT_STATUS.md](PROJECT_STATUS.md). How the code is built:
[ARCHITECTURE.md](ARCHITECTURE.md).

How items are typed in the plan: `YENİ` new · `TAMAMLA` finish a partial feature · `GÜNCELLE` change an existing one ·
`DOĞRULA` prove with tests first, fix if it falls short · `KARAR` a decision or document. Every item closes only with
the definition of done in [CLAUDE.md](CLAUDE.md) (tests, negative control, green checks, status updated, other
founder's review).

---

## 1. Where we are

| Stage | Theme | State |
|---|---|---|
| A0 | Inventory, scope decisions | Done (merged). ADR-001..003 proposed, waiting on both founders; GitHub Projects import (A0-07) waiting on the owner |
| A1 | Presign's own security | Done on the code side (merged). Owner steps open: hardware keys, branch protection, secret rotation, provider budgets, private vulnerability reporting |
| A2 | Domain and trust anchor | A2-04 signed approvals and A2-06 hostile-origin e2e merged. A2-01/02/03/05 wait on the domain purchase |
| A3 | Product foundation | Doable items merged (A3-01, 09–14, 17, 19, 20, 22). A3-02..08, 15, 16, 18, 21 wait on ADR-004 (database) or A4 |
| A4 | Company, legal, compliance | Drafts and retention merged; lawyer / accountant decisions with the owner |
| **A5** | **Solana network compatibility, dependencies** | **In progress:** A5-01, A5-02, A5-03 merged to `main` (PR #21, `51b3d1a`, 2026-12-03); A5-04..A5-14 next |
| A6–A23 | See §4–§6 | Not started (a few items exist partly in code; the plan marks them `DOĞRULA` / `TAMAMLA`) |

---

## 2. Immediate priorities (next 1–2 weeks)

In order. P0 items block users or production safety.

1. **P0 — Production extension approvals.** Both production sites report `approvalSigning: missing`; the extension
   refuses every approval there and the post-deploy check fails. Owner generates a key per project
   (`node scripts/ops/approval-key.mjs`), sets `PRESIGN_APPROVAL_SIGNING_KEY` in Vercel; one PR pins the public keys
   in `extension/src/lib/approval-keys.ts`; server and extension ship together; then a green post-deploy run and a
   manual extension check on production. (`docs/ops/manual-follow-up.md` item 14; 2026-12-04: keys set in Vercel and
   pinned on `plan/a2-04-pin-approval-keys`, merge and the `configured` check remain)
2. **P0 — Protect `main`.** Branch protection with required checks (`web`, `audit`, `guard`, `extension-e2e`,
   `self-host`) and CODEOWNERS review; ideally deploys gated on CI (A1-02, manual-follow-up item 6). Two developers
   pushing in parallel makes this urgent.
3. **A5-01..A5-03 are in `main`.** Merged through
   [PR #21](https://github.com/MERTFARUKDARENDELI/presign/pull/21) on 2026-12-03 (merge commit `51b3d1a`), by the
   owner's decision before the other founder's review; these handoff documents follow with PR #20. A5-04..A5-14 come
   in later PRs from `main` (the plan rule: one stage per PR, stacked when needed).
4. **Dependabot triage:** #19 TypeScript 7.0.2 (fails the web job — investigate or close), #13 / #14 Guard test
   crates (fail the Guard job — likely API changes in solana-message 6 / solana-keypair 4), #12 anchor-lang 1.2.2,
   #15 npm minor/patch group, #16 Anthropic SDK 1.x (major: check `lib/ai/client.ts`), #17 `@types/node` 26,
   #18 ESLint 10. One PR at a time; `npm run audit:gate` after each.
5. **Founder decisions that unblock engineering:** approve or amend ADR-001..004; ADR-004 unblocks the whole account /
   organization / API-key / billing stack (A3-02 → A3-03..08 → A20).
6. **Domain (A2-01)** → DNS/CT monitoring (A2-02), canonical origin and 308s (A2-03), new origins in the extension
   with old ones kept during the move (A2-05) → prerequisite for the Chrome Web Store (A8-11).
7. **Guard devnet upgrade** to the current veto rule (owner approval; run the demo again afterwards).
8. Close PR #4 (already contained in `main`) and prune stale branches / worktrees (manual-follow-up item 13).

---

## 3. Finish stage A5 (current stage)

| ID | Item | Type | Main files | Notes |
|---|---|---|---|---|
| A5-01 | `mainnet` and `mainnet-beta` both accepted; `api.mainnet.solana.com` | GÜNCELLE | `lib/solana/cluster.ts` | **Done, in `main`** (`fd88a3f`, PR #21) |
| A5-02 | CPI depth 4 → 8 (SIMD-0268), call tree, `TX_CPI_DEPTH_UNVERIFIED` | TAMAMLA | `lib/transaction/inner.ts` | **Done, in `main`** (`3e143b5`, PR #21) |
| A5-03 | Transaction v1 (SIMD-0385) 4,096 bytes, account / signature / instruction limits | TAMAMLA | `lib/transaction/input.ts`, `limits.ts` | **Done, in `main`** (`026703a`, PR #21). The 64 → 96 account limit mentioned in research is unconfirmed; code uses 64 |
| A5-04 | 200 ms slots / Alpenglow: blockhash lifetime on the review screen, approval TTL from measurement, review-latency metric | GÜNCELLE | `lib/presign/flow.ts`, `app/extension/review` | Touches UI (Lane B) and flow (Lane A) |
| A5-05 | sBPFv3 (SIMD-0500) build chain for Guard | GÜNCELLE | `.github/workflows/ci.yml`, `guard/rust-toolchain.toml` | Required for new deploys once the gate is active |
| A5-06 | Show the sBPF version on the program page | YENİ | `lib/verify/upgrade.ts` | |
| A5-07 | Weekly network watch (solana.com/upgrades, SIMDs, Agave / Firedancer, feature gates) | YENİ | `docs/ops/network-watch.md` (new) | Also tracks SIMD-0268 activation |
| A5-08 | Advisory tracking (RustSec, Solana changelog, OSV); `cargo audit` in CI | YENİ | CI | |
| A5-09 | `@solana/web3.js` v1 → `@solana/kit`, gradually: ADR first, new code with kit, then module by module | KARAR + GÜNCELLE | `lib/solana/` | Do not start without the ADR (CLAUDE.md rule 1) |
| A5-10 | Encrypted amounts (Token-2022 confidential transfer, Helius Privacy Rings): `TX_CONFIDENTIAL_AMOUNT_UNVERIFIABLE`, PARTIAL, never 0 | YENİ | `lib/transaction/token2022.ts`, `lib/security/rules/` | `TX_TOKEN2022_CONFIDENTIAL` exists today; check overlap first |
| A5-11 | Rent change: compare `DEFAULT_WALLET_RENT_EXEMPT_MINIMUM` and reclaim estimates with chain | DOĞRULA | `lib/cleanup/reclaim.ts`, `prepare.ts` | |
| A5-12 | Direct mapping activation followed in Guard tests | DOĞRULA | `guard/` | |
| A5-13 | Exit path for allowlisted advisories (`bigint-buffer`, review by 2027-01-10) | GÜNCELLE | `scripts/audit-allowlist.json` | Decide before the date |
| A5-14 | Next, React, MCP SDK, Anthropic SDK updates (Dependabot, grouped) | GÜNCELLE | `package.json` | Overlaps §2 item 4 |

---

## 4. Team MVP gate (the plan's week-12 exit)

Everything below must be done for the first paying teams; everything else is after the MVP.

| Scope | State |
|---|---|
| All of A1 and A2 | Code done; owner steps and the domain open |
| A3-01..08 (environments, database, identity with SIWS, multisig membership proof, per-org policy, immutable audit log, API keys, request / webhook signatures) | A3-01 done (staging project open); the rest wait on ADR-004 |
| A3-13 observability, A3-17 channels, A3-22 API versioning | Done on the code side; owner steps open |
| A3-15 billing (provider + Solana USDC; Free / Pro / Team / Enterprise), A3-16 onboarding (org → multisig → membership → Telegram/Slack) | Not started (need A4-01/A4-12 and the database) |
| A8-11 extension in the Chrome Web Store (+ Edge) | Not started (needs the domain, A4-04 privacy URL, store data declaration) |
| A9-01..06 Watchtower 2.0: Postgres, streaming (LaserStream / Yellowstone) with polling as backup, backfill and replay protection, alert pipeline, Slack / Discord / e-mail, heartbeat | Not started |
| A23-11 website and pricing page | Not started |

---

## 5. Parallel work split (two developers)

The plan suggested two lanes; both founders confirmed this split on 2026-12-04 (Lane A = Mert, Lane B = Tarık).
Record later changes here.

**Lane A — Mert: backend, security, infrastructure, chain.** Finish A5 (A5-05..A5-14; A5-04's flow part); A3-02..A3-08
once ADR-004 is approved; A9 Watchtower 2.0; A7 durable-nonce / offline-signer work (A7-01 authorization message
review, A7-02 Vector passthrough, A7-03 CPI-reached envelopes, A7-07 nonce early warning after A9-02); A18 RPC
integrity; A19 risk-model dimensions and shadow mode; A15 Guard mainnet preparation.

**Lane B — Tarık: interface, extension, go-to-market, content.** A8-02 real-wallet e2e (Phantom mainnet + devnet,
Solflare, Backpack, Phantom + Ledger; connect, signMessage, signTransaction, signAndSend, signIn); A8-09 / A8-12
popup and review UX (EN/TR, accessibility); A8-10 reproducible extension builds; A8-11 store listing; A5-04's review
screen part; A6-02 batch summary card; A3-16 onboarding UI; A12-05 Asset Permission Center UI; A13-06 program page;
A23-11 site and pricing; legal publishing with the lawyer (A4-03/04).

**A8-02 test limits (agreed 2026-12-04; A8-02 is assigned to Tarık).**
- *Scope:* Phantom (devnet + mainnet), Solflare, Backpack, Phantom + Ledger; flows connect, signMessage,
  signTransaction, signAndSend, signIn. Done = all 5 flows green on at least 3 wallets, plus Ledger.
- *Order:* local (`node scripts/e2e/local.mjs`) and devnet first. Production / mainnet only after PROJECT_STATUS
  known issue 1 (production `approvalSigning: missing`; owner fix in `docs/ops/manual-follow-up.md` item 14) is
  fixed and Mert confirms the key is live.
- *Mainnet:* a fresh test wallet only, no main wallets or real assets. signAndSend only small self-transfers
  (≤ 0.01 SOL per transaction, ≤ 0.05 SOL in total); no token, NFT or authority-changing transactions.
- *Secrets:* no seed phrases, private keys or `.env` contents in the repo, screenshots or logs.
- *Shared files:* do not change `lib/presign/`, `app/extension/review`, `extension/src/lib/approval-keys.ts` or
  `package-lock.json` as part of A8-02; report bugs there to Mert.
- *Process:* branch + PR, Mert reviews; never push `main`.
- *Evidence per run:* date, wallet + version, browser, cluster, flow, result, and the transaction signature where
  there is one; recorded in the `PROJECT_STATUS.md` "Real wallets" row and `docs/status/modules.md` (coordinate
  edits to `PROJECT_STATUS.md` rows).

Collision points to agree on before starting: `lib/presign/` and `app/extension/review` (A5-04, A6-01/02),
`extension/src/lib/approval-keys.ts` (P0 item 1), `PROJECT_STATUS.md` rows, `package-lock.json`.

---

## 6. Later stages (summary)

| Stage | Goal | Highlights |
|---|---|---|
| A6 Transaction analysis expansion | Batch risk aggregator and wider decoding | A6-01 batch aggregator (joint simulation, `BATCH_AGGREGATE_DRAIN`), A6-02 batch card, A6-05 Token-2022 completion, A6-08 instruction order, A6-10 recipient type, A6-12 static vs. simulated divergence |
| A7 Durable nonce and offline signers | Cover the nonce deprecation (SIMD-0723) | Authorization-message review, Vector passthrough, nonce early warning (stream), migration assistant, `forbidDurableNonce` covering replacements |
| A8 Extension v0.2 → store | Real wallets, store release, independent pentest | A8-02, A8-03 nightly wallet regression, A8-10 signed builds and SBOM, A8-11 stores, A8-15 recipient integrity, A8-18 pentest |
| A9 Watchtower 2.0 | Streaming, reliability, more channels | Postgres, LaserStream / Yellowstone, backfill, heartbeat, queue + 2 instances, alert-latency KPI (p95 < 10 s) |
| A10 Multisig and governance | Broader governance coverage | Real mainnet proposal corpus (≥ 50), Squads v3, SPL Governance / Realms, governance attack predictor, Squads v5 when released, scorecard, Smart Account decode |
| A11 Threat intelligence | IOC model and sources | Adapter + first provider, curated incident IOCs, `TI_*` rules, false-positive handling, domain intelligence, address poisoning 2.0, safe address book, wallet behavior v1 |
| A12 Authority lifecycle | Asset Permission Center | Authority inventory, history, revoke suggestions (user approval only), Burn & Reclaim mainnet review |
| A13 Program security | Program pages and change tracking | Upgrade / authority / hash tracking, verified builds, IDL trust, program `security.txt`, history |
| A14 NFT security | Decode Bubblegum v2 and Metaplex Core | Transfer / delegate / burn analysis, cNFT proofs, NFT phishing |
| A15 Presign Guard audit and mainnet | Safe mainnet launch | Delay floor ≥ 1 h, outcome records after `close_action`, sBPFv3, fuzz + mainnet-fork tests, guardian recovery, Guard's own upgrade authority, **independent audit**, bug bounty, verified build, then mainnet; Guard v2 (policy enforcement) after |
| A16 AI security, MCP, agent gate | Measure and productize | promptfoo red-team evals, cost dashboard, MCP stays stdio (auth if HTTP), agent signing-gate product and attack benchmark |
| A17 Testing and quality (continuous) | Measurable detection quality | Security regression corpus and historical attack replay, benign corpus (false-positive rate), decoder fuzzing, differential decoder tests, Playwright e2e, KPI dashboard, SAST / DAST / container scans |
| A18 RPC integrity and provenance | Do not trust one provider | Paid second RPC with slot-matched comparison, freshness, `SIMULATION_RPC_DIVERGENCE`, provenance on every finding |
| A19 Risk model and catalog | Separate the dimensions | Severity vs. confidence vs. completeness vs. freshness in the UI, risk profiles, shadow mode and rule versioning |
| A20 Team and Enterprise | Organisation features | Policy engine with approval workflows, Emergency Response Center, reports and exports, treasury monitoring, signer management, SOC 2 preparation |
| A21 Differentiators | New product lines | Ledger hash matching, clear-signing metadata (sRFC 41), policy co-signer / hot-wallet firewall, developer SDK, mobile (MWA), Security Radar, TrustGraph |
| A22 Conditional | Only when its start condition is met (ADR-001) | EVM (EIP-7702, ERC-4337), bridges, Bitcoin PSBT, Cosmos, Polkadot, TON, XRPL, MoveVM |
| A23 Business, GTM, community (continuous) | Customers and funding | Customer discovery, website, pricing, financing, first hire (would take over decoder work A6-03..14, A13, A14) |

Plan timeline (a planning range for two people, not a commitment): weeks 1–12 → Team MVP; weeks 13–24 → threat
intelligence v1, RPC reconciliation, governance coverage, Guard ready for audit; Q1 2027 → Guard audit and mainnet,
NFT decoders, agent gate, SDK; Q2 2027 → co-signer pilot, mobile prototype.

---

## 7. Critical path and dependencies

- A1 → A2 → A8-11 (store). A8-11 also needs A4-04 (privacy policy URL).
- A1 → A3-01..04 → A3-05..07 → A20.
- A4-01 + A4-12 → A3-15 (billing depends on the company and payment provider).
- A3-02 → A9-01 → A9-02 → A7-07 (nonce early warning needs the stream).
- A3-02 + A19-01 → A11.
- Funding (A23-05) → Guard audit budget (A15-09) and the first hire (A23-12).
- A4-08 (regulatory opinion) → A21-03 (co-signer).

## 8. Not in the plan (flagged)

- **"Presign Trade Guard"** (a perps pre-trade check module) was explored in sessions on 2026-12-02 for a hackathon;
  there is no code and no plan item. Treat it as an idea until both founders decide; if built, keep it a clearly
  separated module that does not touch the existing gate semantics.
