---
name: presign-risk-scoring
description: Presign's deterministic risk model — signals, evidence, SAFE/LOW/MEDIUM/HIGH/CRITICAL/UNKNOWN, score, the automated gate and the human signing decision. Use before adding or changing a risk rule, a severity, the score, the gate, the "sign anyway" logic, or any code under lib/security/, lib/agent/gate.ts or lib/presign/decision.ts.
---

# Presign risk scoring

The verdict is computed by code, never by a model. Same input → same output.
Read the files below before changing behaviour; this skill is the map, the code is the truth.

| Concern | File |
|---|---|
| Levels, `RiskSignal`, `RiskAssessment`, `maxRisk` | `lib/security/risk.ts` |
| Aggregation, score, evidence check | `lib/security/engine.ts` (`buildAssessment`) |
| `AnalysisStatus`, `Evidence`, `DataSource`, `combineStatuses` | `lib/security/types.ts` |
| Rule families | `lib/security/rules/*.ts`, `lib/presign/{message,domain,context-rules,received-tokens,recipient-history}.ts` |
| Public rule list | `lib/security/catalog.ts` (kept in sync by `tests/unit/catalog.test.ts`) |
| Automated gate (bots, agents, MCP) | `lib/agent/gate.ts` (`gateFor`) |
| Human decision (sign / continue / override / stop) | `lib/presign/decision.ts` (`deriveDecision`, `transactionIssues`) |
| Team policy signals | `lib/policy/evaluate.ts` (`policySignals`, `applyPolicy`) |

## Invariants — never break these

1. **Every signal has evidence.** `assertSignalsHaveEvidence` throws on a signal with no `evidenceIds` or an id that is not in `evidence`. Create evidence with the rule's `ev({ source, label, observed, condition })` helper first, then the signal.
2. **SAFE needs a COMPLETE analysis and zero signals.** No signals + `PARTIAL` / `INSUFFICIENT_DATA` / `UNAVAILABLE` → `UNKNOWN`, score `null`. Missing data is never evidence of safety (CLAUDE.md §1.3, §44).
3. **Level = highest signal severity** (`maxRisk`). Score = capped sum of `SEVERITY_WEIGHT` (LOW 10, MEDIUM 25, HIGH 50, CRITICAL 90), max 100. No random numbers, no hand-picked scores.
4. **The AI never decides.** It receives findings after the verdict and cannot change level, evidence, simulation or what the user may do (see `presign-prompt-injection-defense`).
5. **Evidence `observed` is `string | boolean | null`** — never a bigint. Call `.toString()` on lamports, raw amounts and slots before they enter evidence or JSON.
6. **Provider opinions are kept apart from on-chain facts** via `DataSource` (`RUGCHECK`, `VERIFIED_BUILDS` are opinions; `ONCHAIN_RPC`, `SIMULATION`, `TRANSACTION_DECODER` are observations). RugCheck "$0 liquidity / 0 holders" is `INSUFFICIENT_DATA`, not HIGH (CLAUDE.md §1.3).
7. **A team policy only adds signals** (violation → policy severity, unverifiable → MEDIUM). It can never lower a verdict.

## Two decision layers — keep them separate

| Verdict | Machine gate (`gateFor`) | Human (`deriveDecision`, technically VALID request) |
|---|---|---|
| CRITICAL / HIGH | `block` | may override after ONE explicit confirmation (`EXPLICIT_OVERRIDE`) |
| MEDIUM / UNKNOWN, or status ≠ COMPLETE | `require_human_review` | may continue (`ACKNOWLEDGE`) |
| LOW / SAFE with COMPLETE | `no_known_risk` | may sign |

- `technicalValidation` INVALID or UNVERIFIABLE (`transactionIssues`: demo, already executed, v1 not signable yet, wallet not signer, no payload hash, unresolved lookup tables, simulation unavailable / failed / stale, expired blockhash, incomplete risk) → `CANNOT_VERIFY`, `userCanOverride: false`, **no "sign anyway"**. Dangerous-but-understood and cannot-be-verified never share a code path (CLAUDE.md §16, §38).
- Never weaken `gateFor` to make the human UI easier. `gate === "block"` means "automation must not sign", not "the human is forbidden".
- The server, not the client, computes the expected choice (`expectedChoiceFor`) and `approveSigning` re-checks it against the payload hash; a client cannot upgrade its own permission.

## Adding or changing a rule

1. Find the family file in `lib/security/rules/` (or `lib/presign/` for messages, domains and context).
2. Emit evidence with `ev(...)`, then push `{ code, title, description, severity, evidenceIds }`.
   - `code`: stable SCREAMING_SNAKE id with the family prefix (`TX_`, `MS_`, `GUARD_`, `POLICY_`, `MSG_`, `DOMAIN_`…). A per-instance suffix (`:<index>`, `:<mint>`) is fine; the catalog then lists the pattern.
   - `title` / `description`: plain language for the signer; state the consequence, not the mechanism.
   - Severity: CRITICAL = funds or control can be taken now; HIGH = likely loss or authority change the user did not ask for; MEDIUM = needs a human look; LOW = informational / expected effect.
3. Add the entry to `RULE_CATALOG` in `lib/security/catalog.ts` with `family`, `severity` and `when`.
4. Tests: a positive case **and** a near-miss that must not fire, in the matching `tests/unit/*.test.ts` (transaction rules: `transaction.test.ts`, `transaction-extra.test.ts`; Token-2022: `token2022.test.ts`; multisig: `multisig-*.test.ts`; guard: `guard.test.ts`; policy: `policy.test.ts`). False SAFE and false CRITICAL are both bugs.
5. Run `npm test` (includes the catalog sync test) and, for rule or engine changes, `npx stryker run --mutate <changed file>` (Stryker config from the `chore/dev-tooling` branch) — surviving mutants in a severity comparison are missing tests.

## Before you finish

- [ ] No signal without evidence; no evidence with a bigint.
- [ ] No path turns missing / failed data into SAFE or `no_known_risk`.
- [ ] Gate semantics for automated signers unchanged unless the task was to change them.
- [ ] Catalog entry added; positive and negative tests added; `npm test` green.
