---
name: presign-transaction-analysis
description: How Presign decodes a Solana transaction before it is signed — versions, lookup tables, instructions, CPIs, SOL/SPL/Token-2022 transfers, approvals, authority changes, durable nonces — and the questions every analysis must answer. Use when touching lib/transaction/ (decoder, inner, token2022, offline-signers, input, analyze), adding support for a program or instruction, or reviewing what a transaction does.
---

# Presign transaction analysis

Pipeline (`lib/transaction/analyze.ts` → `analyzeTransaction`):
input (`input.ts`) → decode (`decoder.ts`) → simulate or load the executed result (`simulate.ts`) → effects diff (`effects.ts`) → deterministic rules (`lib/security/rules/transaction*.ts`) → `RiskAssessment`.
A simulation that cannot RUN yields `INSUFFICIENT_DATA`, never SAFE.

## Decoder rules

- **Report only what the bytes say.** Instructions of unknown programs are listed with their accounts and data length; their intent is never guessed (`decoder.ts` header). An unknown program is a signal source, not a reason to skip.
- **Versions:** legacy, v0 and v1 are decoded (`SUPPORTED_TX_VERSION = 1`, web3.js 1.99). v1 can be analyzed but not signed yet (`UNSUPPORTED_VERSION` is INVALID in `transactionIssues`). Do not migrate to `@solana/kit` or web3.js 3.x as part of a fix — that is a planned migration (CLAUDE.md: keep the architecture).
- **Address lookup tables:** `resolveLookupTables` returns null if any table fails to load → `lookupTablesResolved: false` → UNVERIFIABLE. Never fill unresolved accounts with guesses.
- **CPIs:** inner instructions are decoded with `decodeInnerRaw` / `mergeCpiEffects` and flagged `cpi: true` with the parent index. Effects inside CPIs count exactly like top-level ones.
- **Token amounts are raw bigints with explicit decimals.** Format with `lib/token/amount.ts` (`formatRawAmount`, `formatLamports`). Never mix decimals across mints; never use floating point for amounts. `U64_MAX` approvals are "unlimited".
- **Token-2022:** two places. Mint extensions read from chain (permanent delegate, transfer hook, default account state frozen, mint/freeze authority) are token rules in `lib/security/rules/token.ts`. Extension *instructions* inside the transaction are typed `token-2022:*` (`lib/transaction/token2022.ts`) and judged in `lib/security/rules/transaction.ts` (e.g. `disableCpiGuard`, confidential transfers). Names alone never count — only instructions of the Token-2022 program id.
- **Durable nonce** (`usesDurableNonce`): the transaction does not expire with the blockhash. It matters for pre-signed approvals (the Drift case) and lifts `BLOCKHASH_EXPIRED`.
- **Offline signers / envelopes** (`offline-signers.ts`): who else must sign, and whether the connected wallet is a signer (`WALLET_NOT_SIGNER` is INVALID).
- **BigInt never reaches JSON or the AI raw** (CLAUDE.md §1.4). Convert at the boundary.
- Helius RPC: at most 4 concurrent requests (CLAUDE.md §1.2). Every RPC call goes through the per-provider slot queue in `lib/solana/client.ts` (429 and 5xx are retried with backoff); never create a separate `Connection` that bypasses it.

## Questions every analysis must answer (and show)

1. Which programs are called, top level and via CPI? Which are unknown / unverified?
2. Which accounts are signers and writable, and is the user's wallet one of them?
3. What does the user send (SOL, tokens, NFTs/cNFTs, stake) and what do they receive — from the **simulation**, not from the instruction list alone?
4. Are decimals and mints right for every amount?
5. Is any authority changed (mint, freeze, owner, close, upgrade, multisig/admin)? Who receives it?
6. Is any delegate or approval granted, and is it unlimited?
7. Are accounts created or closed, and where does the rent go?
8. Is there a durable nonce, an unusual priority fee, a memo with a link?
9. Can every effect be confirmed by simulation? If not, say "unable to verify" — not "safe".

## Adding a program or instruction

1. Decode it in `decoder.ts` (or a dedicated module) into the shared effect records (`solTransfers`, `tokenTransfers`, `approvals`, `authorityChanges`, `closes`) so existing rules apply automatically.
2. Add rules only for risks the shared records cannot express (see `presign-risk-scoring`).
3. Tests with real-shaped fixtures in `tests/fixtures/`; cover v0 with lookup tables and the CPI path, not only a top-level legacy transaction. Related suites: `tests/unit/transaction.test.ts`, `v1-transactions.test.ts`, `token2022.test.ts`, `offline-signers.test.ts`, `analyze-pipeline.test.ts`, `live-regressions.test.ts`.
4. For on-chain facts you are unsure about, ask the Solana docs MCP (`solana-mcp-server`) or the `solana-dev` skill — but follow this project's stack, not the skill's default stack.
