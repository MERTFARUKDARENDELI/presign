# Module status with evidence (2026-11-30)

One row per module of the product requirements (D1 §1.2). "Tests" counts the `it` cases of the main test files from
a JSON run of the full suite on `integration/local-branches` (1,278 tests in 87 files, all passing). A module listed
here is implemented and tested; it is not "production-ready" unless the last column says nothing is left to verify.

| Module | Code | Main tests (cases) | Live evidence | Still to verify (plan item) |
|---|---|---|---|---|
| Transaction analyzer | `lib/transaction/` (decoder, inner, token2022, offline-signers, input, analyze) | transaction 21, transaction-extra 22, decoder-semantics 14, token2022 16, v1-transactions 16, offline-signers 9, cpi-and-text-signals 11, analyze-pipeline 8 = **117** | Drift exploit bytes decoded CRITICAL; mainnet read-only validation (2026-09-25) | CPI depth 8 (A5-02), transaction v1 limits (A5-03), Token-2022 gaps (A6-05), batch view (A6-01) |
| Transaction simulation | `lib/transaction/simulate.ts`, `effects.ts` | simulation-drift 18, effects-completeness 7 = **25** | Devnet demo multisig proposal #2 simulated end to end (2026-11-30) | Static vs. simulated divergence (A6-12), second RPC (A18) |
| Risk engine and gate | `lib/security/` (engine, risk, catalog, rules), `lib/agent/gate.ts`, `lib/presign/decision.ts` | amount-and-engine 13, gate-consistency 20, regressions 14, live-regressions 7, catalog 4 = **58** | 124 catalogued rules (`/rules`) | Separate risk/confidence/completeness/freshness in the UI (A19-01), shadow mode for new rules (A19-06) |
| Squads v4 | `lib/squads/`, `lib/multisig/` | squads 17, multisig-pipeline 19, multisig-inspect 21, multisig-config-outcome 15, proposal-history 8, proposal-history-completeness 9, multiple-multisigs 3, direct-privileged 10 = **102** | Drift Security Council proposals #7–#9 (mainnet); devnet demo multisig | Real mainnet proposal corpus (A10-01) |
| Presign Guard | `guard/programs/presign-guard/` (Anchor), `lib/guard/` | Rust LiteSVM 11; guard 22, guard-idl 3 = **36** | Devnet program `A8cpj1d7…`: schedule → CRITICAL → veto | Devnet still runs the older veto rule; independent audit, mainnet prerequisites (A15) |
| Team policy | `lib/policy/` | policy **16** | Drift #7 against a council policy (4 rules broken) | Per-organization policies (A3-05) |
| Trade Guard (perps and prediction orders; branch `hackathon/trade-guard`, 2026-12-03) | `lib/trade/`, `lib/transaction/ed25519.ts`, `lib/security/rules/trade.ts`, `lib/policy/trading.ts`, `components/trade/`, `scripts/demo/trade-guard-scenarios.ts` | jupiter-perps 44, jupiter-prediction 18, ed25519-doves 15, trade-rules 40, policy-trading 28, policy-trading-pipeline 8, trade-guard-demo 11, pyth-lazer 18, doves-price 5, trade-summary 15, mcp-trading 5, ui/trade-summary 7 = **214** | Recorded mainnet data only (14 executed transactions, unsigned orders from Jupiter's APIs); not deployed | A live order simulated by Presign, a wallet run with a trading order, other venues |
| Browser extension | `extension/src/` | intercept 44, hostile-page 44, late-providers 12, bytes-store 15, routing-and-handshake 11, message-signatures 8, fail-closed 6, provider-shapes 5, channel 4, presign-extension 9 = **158**; e2e job in CI | Phantom on devnet in part (2026-10-10, 2026-10-17) | Solflare, Backpack, Ledger (A8-02); Chrome Web Store (A8-11); signed approvals (A2-04) |
| Payload integrity | `lib/presign/signing.ts`, `replay.ts`, `tokens.ts`, `extension/src/lib/` (hash before the wallet call) | payload-integrity 18, approval-confirm 7, sha256 3, signing 16, presign-signing 31, submit 21, session-binding 7 = **103** | Production e2e 64/64 (2026-10-10) | Origin as trust anchor (A2-04) |
| Watchtower | `watchtower/` (main, core, store, limits, io) | watchtower 24, watchtower-delivery 7 = **31** | Railway, Telegram alerts (2026-10-11, 2026-10-17) | Streaming, recovery, heartbeat (A9) |
| Telegram bot | `watchtower/bot.ts` | covered in watchtower 24 (commands and limits) | /help, /check, /watch in a test group (2026-10-03) | Slack/Discord delivery (A9-05) |
| HTTP API | `app/api/`, `lib/api/` | routes 23, shared-state 11, same-origin 13, trusted-proxy 7, body-limit 3, session-secret 9, alerts 7, ai-global-cap 8 = **81** | Both live sites answer `/api/health` (2026-11-30) | API keys and quotas (A1-12, A3-07), versioning (A3-22) |
| MCP server | `mcp/server.ts`, `mcp/protocol.ts` | mcp **6** | stdio session returned `gate: block` on Drift #7 | Stays on stdio; auth if HTTP is ever added (A16-06) |
| AI explanation | `lib/ai/`, `lib/presign/explain.ts` | ai-reassurance 31, ai-security 11, ai-gemini 9, ai-status 9, ai-budget 4, presign-demo-explain 22, sign-checks-explain 11, invisible-regex 23 = **120** | Live Claude explanation (2026-10-17); Gemini backup never produced one | Production data terms of the Gemini backup (A1-11); red-team evals (A16-01) |
| Burn & reclaim | `lib/cleanup/`, `app/api/cleanup/` | cleanup 22, prepare 24 = **46** | — | Mainnet safety review and rent values (A12-06, A5-11) |
| Scam & junk token center | `lib/token/` (scanner, rugcheck, age, well-known) | token-security 17, token-age 19, url-reputation 17, phishing-integration 5 = **58** | Mainnet read-only validation (2026-09-25) | Data freshness (A12-07) |

Supporting tests outside these rows: claude-hooks 168 (Claude Code hooks), presign-connect 19, presign-context 12,
presign-decision-flow 19, presign-extra 18, presign-ui-honesty 6, review-components 7, cluster-config 10,
no-server-signing 6, claims 3, csp 4, decision-overview 4, timeline 8, navigation 6, node-runtime 7,
anchor-metadata 3, validation 8, audit-gate 6, providers (integration) 18.
