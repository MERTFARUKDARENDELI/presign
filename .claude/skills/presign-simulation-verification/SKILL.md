---
name: presign-simulation-verification
description: How Presign simulates an unsigned transaction and turns the result into trustworthy effects — pre-state snapshots, slot drift, stale results, concurrent changes, failed vs unavailable simulation, unexpected effects. Use when changing lib/transaction/simulate.ts, lib/transaction/effects.ts, simulationSummary in lib/presign/decision.ts, or when judging what a simulation proves.
---

# Presign simulation verification

A successful simulation is evidence about one moment of chain state — not proof of safety.
State can change before the real transaction lands, and a simulation can be gamed (time- or
slot-dependent programs, accounts changed by other transactions).

## What the code guarantees (`lib/transaction/simulate.ts`)

- Pre-state is snapshotted **before and after** the simulation. A diff is the transaction's own effect only if the pre-state is the state the simulation started from.
- Accounts that differ between the two snapshots were changed by other transactions; they are reported in `preStateConsistency` after one more simulation from the later snapshot (`MAX_SIMULATION_ROUNDS = 2`).
- Slot drift beyond `MAX_SLOT_DRIFT` (150 slots ≈ 1 min) marks the result `stale`.
- `effects.ts` diffs snapshots into SOL changes, token changes (raw + decimals), owner / delegate changes, creations and closes. `boundedOutflow` treats as unexplained only the outflow that no reading of concurrent activity explains.
- Lookup tables are resolved first; if not, the effects are incomplete and the request is UNVERIFIABLE.

## How results map to outcomes

| Simulation | `simulationSummary.status` | Technical validation | Risk status |
|---|---|---|---|
| Could not run (RPC error, unsupported) | `UNAVAILABLE` | UNVERIFIABLE (`SIMULATION_UNAVAILABLE`) | not COMPLETE → never SAFE |
| Ran, transaction failed | `FAILED` | UNVERIFIABLE (`SIMULATION_FAILED`) | — |
| Ran on stale state | `WARNING` | UNVERIFIABLE (`SIMULATION_STALE`) | — |
| Ran, unexpected effects | `WARNING` | VALID | signals decide the level |
| Ran, only expected effects | `PASS` | VALID | signals decide the level |

Never label `UNAVAILABLE` as passed and never let `FAILED` read as safe (CLAUDE.md §12).

## Discrepancy checks (the reason simulation exists)

- The user expects "swap 10 USDC → SOL" but the simulation shows 250 USDC out, a delegate approval, an owner change or an authority change → that difference is the finding. Expected outflows (`TX_SOL_OUTFLOW`, `TX_TOKEN_OUTFLOW`, `TX_RENT_DEPOSIT` at LOW) are not "unexpected".
- Full-balance drains, owner reassignment, close-to-another-rent-receiver, cNFT transfers, stake withdrawals and abnormal priority fees are matched in `simulationSummary` (`unexpectedEffects`). Add a new pattern there **and** a rule, not only one of them.
- Compare simulated effects with what the decoder says the instructions do. An effect no instruction explains (or an instruction whose effect is missing) is suspicious.

## When you change simulation code

- Keep the before/after snapshot logic; a single snapshot silently attributes other transactions' changes to the user.
- Keep amounts as bigint until the boundary; serialize with `.toString()`.
- Tests: `tests/unit/simulation-drift.test.ts`, `analyze-pipeline.test.ts`, `sign-checks-explain.test.ts`. Tests mock the RPC edge; do not call mainnet from tests.
- Show the user the slot / time of the simulation and its limits; "simulation completed" is not "protected".
