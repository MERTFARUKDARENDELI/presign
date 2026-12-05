---
name: presign-guard-policy
description: Presign Guard (the Anchor program in guard/ that delays and lets a single guardian veto critical-authority actions) and team policies (lib/policy/). Use when changing guard/programs/presign-guard, lib/guard/, lib/policy/, the GUARD_* or POLICY_* rules, the devnet Guard demo, or when reviewing a multisig proposal that schedules through a guard.
---

# Presign Guard and team policy

## Guard in one paragraph

A Guard PDA (`["guard", create_key]`) holds critical authorities (protocol admin, upgrade, mint/freeze) through its signer PDA (`["signer", guard]`). The proposer (a Squads vault) can only **schedule** actions; each waits `delay_seconds` and any single guardian can **veto**; after the delay anyone can **execute**. Full design: `guard/DESIGN.md` — read its Invariants and Known limits before changing anything.

## Program invariants (guard/programs/presign-guard/src/lib.rs)

1. The guard signer signs only inside `execute`, for a Pending action past its `eta`, never vetoed or cancelled.
2. A scheduled instruction may request exactly one signer: the guard signer.
3. The only Guard instruction an action may call is `update_config` — no admin bypass.
4. Guardian-removal veto rule (DESIGN.md invariant 4) — removing one guardian alone is the only non-vetoable-by-that-guardian case.
5. Status is set to Executed **before** any CPI.
6. Bounds: ≤4 instructions, ≤24 accounts/instruction, ≤900 bytes data/instruction, ≤10 guardians, delay 60 s – 30 days.

Unaudited, **devnet only**. The DESIGN.md "Before mainnet" items (raise the delay floor, keep outcomes after `close_action`) are deliberate decisions requiring a new program version — not hot fixes.

## Working on the program

- Build and test in WSL Ubuntu, where the toolchain lives (Agave 3.1.10, Anchor CLI, rust-toolchain.toml pin):
  `cargo build-sbf --manifest-path programs/presign-guard/Cargo.toml` and `cargo test -p presign-guard` (LiteSVM), from `guard/`. CI runs the same two commands.
- **Do not use `anchor test` to run the tests.** `guard/Anchor.toml` sets `[provider] cluster = "devnet"`, so `anchor test` deploys the program to devnet with `~/.config/solana/id.json` before testing. The command guard hook asks before it for that reason.
- After any Rust change: run the Solana docs MCP `program_autofixer` on the changed file (loop until it no longer asks for another pass), then `building-secure-contracts:solana-vulnerability-scanner` and `rust-review`. Check signer, owner, PDA seeds/bumps and account-type validation on every account.
- `cargo audit` and `cargo deny check` in `guard/` (installed in WSL). Known transitive advisories (crypto-bigint, ctutils timing issues) come from Solana/Anchor dependencies; do not "fix" them by pinning unreviewed forks.
- Never deploy, upgrade or change authority on mainnet from a session. Devnet deploys only with an explicit request; the program id and IDL in `guard/idl/` must stay in sync with the TypeScript codec (`lib/guard/codec.ts`, test `tests/unit/guard-idl.test.ts`).

## Off-chain analysis (lib/guard/)

- `analyzeGuardSchedules` finds `schedule` instructions in a decoded transaction or multisig payload and decodes the scheduled instructions as a pseudo transaction (`decodeScheduled`); scheduled authority changes are classified exactly like immediate ones.
- Accounts are trusted only if the Guard program owns them (`fetchGuardProgramAccount`).
- A guard whose proposer is the proposal's own vault keeps authority "inside" the multisig (with its delay and guardian count); any other guard is "outside" → CRITICAL (`MS_AUTHORITY_LEAVES_MULTISIG`). A guard under one hour → `GUARD_SHORT_DELAY` (MEDIUM); a single guardian is flagged.
- `prepare.ts` refuses an `execute` that does not fit in one transaction (~30 accounts) and says so.

## Team policy (lib/policy/)

- Schema: `lib/policy/schema.ts` (version 1): `severity`, `authorityHolders`, `requireGuardFor`, `guards`, `minGuardDelaySeconds`, `minTimeLockSeconds`, `minThreshold`, `allowedPrograms`, `allowedRecipients`, per-asset limits, `requireVerifiedUpgrades`, `forbidDurableNonce`, `trading` (`venues`, `perpMarkets`, `maxLeverage`, `maxPerpSizeUsd`, `maxStakeUsd`, `requirePriceLimit`, `maxIntegratorFeeBps`; `EXAMPLE_TRADING_POLICY`, guide `docs/guides/trading-agent-policy.md`).
- `evaluatePolicy` yields pass / violation / **unverifiable** per rule; a payload that could not be decoded or simulated is never compliant by default. Violations → signals at the policy severity; unverifiable → MEDIUM. A policy only adds signals (`applyPolicy`).
- Trading (Trade Guard, `lib/policy/trading.ts`): `evaluateTrading` checks every Jupiter Perps / Prediction order decoded from its bytes (`lib/trade/`), whoever owns it — the transaction's own, a proposal payload's and a guard-scheduled action's. Broken limit → `POLICY_trading*` at the policy severity. What Presign cannot check → `POLICY_UNVERIFIED_trading*` (MEDIUM), never a pass: an order whose bytes lack the number (no collateral amount is unknown, not zero; only an explicit zero is nothing in), and every trading rule while `tradeCoverage` reports a place an order could hide (a venue instruction it could not parse, an unsimulated call into a non-core program, an undecoded payload, a scheduled action's calls). A venue Presign does not decode is not an order to these rules (the risk rules see an unknown program); `venues` limits only the decoded venues.
- Trading findings carry numbers, addresses and fixed words only — never text an order supplies (a prediction market id, an IDL name): they reach AI agents as they are (`mcp/protocol.ts`).
- Amounts: `toRawUnits` drops extra fraction digits, which only makes limits stricter — keep it that way.
- Tests: `tests/unit/policy.test.ts`, `policy-trading.test.ts`, `policy-trading-pipeline.test.ts`, `guard.test.ts`, `multisig-pipeline.test.ts`, `squads.test.ts`, `tests/security/prepare.test.ts`.
