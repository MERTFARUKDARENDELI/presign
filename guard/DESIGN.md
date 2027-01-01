# Presign Guard — design

Presign tells signers what a proposal does. **Presign Guard makes the dangerous ones wait, and lets any one honest signer stop them.**

Status: the source is **version 2**, with its own program id `2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46`, and is **deployed on devnet since 2026-12-27** (slot 537607941, IDL published; one demo guard). It builds with Anchor 1.x as sBPF v3 (`cargo-build-sbf` 4.6.0); 19 LiteSVM tests cover the plan below; the IDL (`idl/presign_guard.json`) is checked against Presign's TypeScript codec in `tests/unit/guard-idl.test.ts`. Unaudited.

Devnet still runs **version 1**: `A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS` (IDL published through the Program Metadata program, kept here as `idl/presign_guard_v1.json`). Presign reads the accounts of both versions. Read [Version 2](#version-2) before deploying anything.

```bash
anchor build && cargo test -p presign-guard   # in guard/, on Linux or WSL
```

## Problem it solves

Drift's admin role sat in a 2-of-5 Squads vault with no time lock. Two pre-signed approvals were enough to hand the protocol to an attacker in one second. Squads offers a time lock, but it applies to *every* transaction and cancelling needs a threshold of cancel votes — so 98.2% of Squads multisigs on mainnet run without one (census, 2026-09-27).

Guard separates **critical authorities** from routine operations:

- The multisig keeps its routine authorities (treasury transfers, parameter tweaks) and stays fast.
- **Critical authorities** — protocol admin, program upgrade authority, mint / freeze authority — are handed to a Guard-controlled PDA. Anything done with them is **scheduled**, waits a fixed **delay**, and can be **vetoed by any single guardian** during the delay.

With Guard holding Drift's admin role, the attacker's approvals would only have *scheduled* `updateAdmin`; Watchtower would have alerted every signer; any of the three untouched members could have vetoed it with one signature.

## Roles

| Role | Who | Can |
|---|---|---|
| Proposer | The multisig vault (Squads vault PDA) | Schedule actions; cancel its own pending actions |
| Guardian (1–10) | Individual multisig members, a security firm, an ops key | Veto any pending action, alone |
| Anyone | Keeper, member, bot | Execute an action once its delay has passed and it was not vetoed |
| Guard signer | PDA `["signer", guard]` | Holds the critical authorities; signs only inside `execute` |

Nobody can make Guard sign immediately — including the proposer. Guardians can stop things; they can never execute anything.

## Accounts

- **Guard** — PDA `["guard", create_key]`: `create_key`, `proposer`, `guardians` (≤10), `delay_seconds`, `action_count`, `config_version`, bumps.
- **Action** — PDA `["action", guard, index u64 LE]`: `guard`, `index`, `proposer`, `rent_payer`, `scheduled_at`, `eta`, `expires_at`, `config_version`, `status` (Pending / Executed / Vetoed / Cancelled / Expired), `vetoed_by`, `executed_at`, `memo` (≤128 bytes), `instructions` (≤4, each: program id, account metas, data).

## Instructions

| Instruction | Signer | Effect |
|---|---|---|
| `create_guard(proposer, guardians, delay)` | create key, payer | New guard; `delay ≥ 1h` (recommend ≥ 24h in production) |
| `schedule(instructions, memo)` | proposer | New pending action with `eta = now + delay`, executable until `expires_at = eta + 7 days`, bound to the current `config_version` |
| `veto()` | a guardian | Pending → Vetoed |
| `cancel()` | proposer | Pending → Cancelled |
| `execute()` | anyone | Pending, `eta ≤ now < expires_at` and the configuration unchanged since scheduling → Executed; each instruction is invoked with the guard signer's seeds |
| `update_config(config)` | guard signer only | New proposer / guardians / delay, `config_version + 1` — reachable **only** through a scheduled, delayed, vetoable action |
| `close_action()` | anyone | For an action that is finished or can no longer execute: drops the memo and the instructions, returns their rent to whoever paid it and **keeps the outcome** (status, `vetoed_by`, times) on chain. A pending action that can no longer execute becomes Expired |

## Invariants

1. The guard signer signs only in `execute`, only for an action that is Pending, past its `eta`, before its `expires_at`, scheduled under the current configuration, and was never vetoed or cancelled.
2. A scheduled instruction may request exactly one signer: the guard signer. Any other signer flag is rejected at scheduling time — nothing can smuggle in extra authority.
3. The only instruction an action may call on Guard itself is `update_config`. Configuration therefore changes only with the same delay and veto as everything else; there is no admin bypass.
4. The only action a guardian cannot veto is one whose single instruction removes *that* guardian and nothing else: same proposer, delay not shortened, and the new guardian set is exactly the current one minus that guardian — no key added, in its place or anywhere else — and at least two guardians remain. A rogue guardian therefore cannot block its own removal while other guardians remain, and a compromised proposer cannot strip the guardians: swapping a guardian for another key, replacing them all, removing two or more at once, adding any guardian alongside a removal, shortening the delay or bundling anything with a removal stays vetoable by every guardian, and removing honest guardians one at a time is vetoable by the others. A guard with a single guardian has no removal-only action at all (a config needs at least one guardian), so that guardian can veto every config change, including its own replacement. With two guardians, either can veto its own removal: if the other one is offline, a proposer could otherwise remove the only guardian who is watching. The protection still rests on the other guardians: if none of them vetoes, the proposer can remove honest guardians one at a time down to two; from there each of them can veto its own removal.
5. The status is set to Executed before any cross-program call.
6. Bounds: ≤4 instructions per action, ≤24 accounts per instruction, ≤900 bytes of data per instruction, ≤10 guardians, delay 1 hour – 30 days, execution window 7 days.
7. A configuration change invalidates every action scheduled before it. An older configuration change can therefore never undo a newer one, and an action scheduled by a replaced proposer never runs.
8. The proposer and the guardians are different keys, and never the zero key, the guard or its signer, which nobody can sign with.
9. The outcome of an action stays on chain; nobody can delete it.

## How it fits Squads

1. Create a guard with `proposer = <Squads vault>` and the members (plus, optionally, an external security key) as guardians.
2. Move each critical authority to the guard signer PDA (BPF loader `SetAuthority`, SPL `SetAuthority`, or the protocol's own admin setter). Presign recognizes the signer of a guard whose proposer is the proposal's vault (found with `getProgramAccounts` on the proposer field) and reports the move as staying under the multisig's control, with the guard's delay and guardian count — not as the authority leaving the multisig. A guard proposed by anyone else stays "outside" (CRITICAL).
3. To use a critical authority, the team creates a normal Squads proposal whose vault instruction is `guard.schedule(...)`. After the Squads vote executes it, the action waits `delay`.
4. Presign decodes the schedule — including the instructions inside it — shows it in the Signer Brief and pushes it to Watchtower with the countdown and a veto link.
5. After the delay, anyone calls `execute`.

## Test plan (program)

Implemented in `programs/presign-guard/tests/guard.rs` (LiteSVM); each is a property the program must hold:

1. `schedule` by anyone but the proposer fails; with a foreign signer in a scheduled instruction fails; a self-call other than `update_config` fails; an `update_config` with trailing bytes or an invalid config fails, including unusable keys and a proposer who is a guardian.
2. `execute` before `eta` fails; after `eta` succeeds for anyone; a second `execute` fails (status is written before the CPIs).
3. Any guardian can `veto` a pending action, including after `eta` until it is executed; a non-guardian cannot; vetoed and cancelled actions cannot execute.
4. Guardian stripping: a config that replaces all guardians, swaps one guardian for another key, removes two at once, shortens the delay, changes the proposer, or bundles a removal with another instruction is vetoable by every current guardian (including the removed ones); a sole guardian can veto a config that replaces it with another key.
5. A config that only removes guardian G (the others kept, in any order) cannot be vetoed by G, but can by every other guardian.
6. `update_config` cannot be called directly (the guard signer PDA must sign); through a scheduled action it waits the delay like anything else.
7. `execute` with a missing referenced account fails without changing state; the guard signer can pay (writable) when the outer instruction marks it writable.
8. `close_action` refuses actions that can still execute, returns rent only to the payer, keeps the outcome and works once.
9. `execute` works in the last second of the window and fails in the next one.
10. After a configuration change every older action fails, also an older configuration change. A configuration change followed by other instructions in the same action runs as one.
11. Either of two guardians can veto its own removal.
12. A version 1 account is refused, not misread.

## Known limits

- Scheduled instructions cannot require additional keypair signers (e.g. a fresh account keypair). Use PDAs or pre-created accounts.
- `execute` passes every referenced account in one transaction (about 30 distinct accounts fit). The program accepts larger actions (4 instructions × 24 accounts); Presign refuses to prepare an execute that does not fit and says so. Split large actions.
- Execution happens with chain state at execution time; the delay is the review window, not a snapshot.
- A guardian set of one is allowed but only one veto key then protects the protocol; the UI warns about it. That guardian can also veto its own replacement, so if it goes rogue it can block every action, config changes included, and the authorities the guard holds stay frozen (never taken). The same holds for either of two guardians. **Use three or more guardians**: then a rogue one can be removed.
- The execution window (7 days) and the invalidation by a configuration change are fixed rules: after either, the action has to be scheduled, and reviewed, again.
- A closed action keeps about 0.002 SOL of rent for its record. What it would have done is in the transaction that scheduled it, not in the record.
- Unaudited hackathon code. Devnet only until audited.

## Version 2

What changed, and why. Each version 1 behaviour was reproduced in LiteSVM first.

| Version 1 | Version 2 |
|---|---|
| A pending action never expires: it still executes a year later | `expires_at`, 7 days after `eta` |
| An action survives a configuration change: an old change can undo a newer one | `config_version`: any change invalidates what was scheduled before it |
| With two guardians, the one who is online cannot veto its own removal | The exemption needs two guardians to remain |
| The zero key, the guard's signer and the proposer are accepted as guardians | Refused, at creation and in every configuration change |
| The delay can be 60 seconds | At least one hour |
| `close_action` deletes the outcome | The outcome stays; only the contents and their rent are released |

The instructions, their arguments and their accounts are unchanged. The two accounts have new names (`GuardV2`, `ActionV2`) and therefore new discriminators, so version 1 accounts are refused instead of being misread.

**Do not put this source over the version 1 program.** An upgrade in place would make every existing guard unreadable, and the authorities those guards hold would be stuck until the old program is put back. Version 2 therefore has a new program id, `2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46` (`declare_id!` and `Anchor.toml`; the owner created the key on 2026-12-27). What is left, each step with the owner's approval:

1. Done on 2026-12-27: deployed to devnet. The bytes on chain are the tested sBPF v3 build of commit `6ce0ab7` (221,184 bytes, sha256 `0b1df6080cb79f5c00ecf5b8c9abe6e18747e88dce4154e6dd384276e6fc240d`); the upgrade authority is a single devnet wallet, `5XSWEAJ42LZMqcrKMF66Cj3s39174gMucNP9UtLMQbGq`. A v0 build was refused first: since SIMD-0500 devnet and mainnet accept no older format for a deploy or an upgrade, which also holds for any upgrade of version 1. Version 1 stays where it is and its guards keep working. The IDL is published, and the guardian swap that version 1 lets through was vetoed on devnet by the guardian being replaced (`docs/guides/devnet-demo.md`).
2. Create new guards and move the authorities to them through the old guards.
3. Set the Guard program id of the deployments (`NEXT_PUBLIC_GUARD_PROGRAM_ID`). A deployment knows one Guard program: after the switch it no longer recognizes guards of version 1.

## Before mainnet

**The version 1 program on devnet does not have the current veto rule.** It was built before 2026-10-18, when invariant 4 was tightened: the deployed rule exempts a config that drops the vetoing guardian without checking that no key is added, so a compromised proposer can swap a guardian for its own key without that guardian being able to veto — and on a single-guardian guard nobody else can either, so the swap executes after the delay. It also has every version 1 behaviour in the table above. Use two or more guardians on devnet and veto any such swap from another guardian. To fix only the veto rule within version 1, build commit `ce6340c`, not this source.

Still open before mainnet: an independent audit, a verifiable build, fuzz and mainnet-fork tests, and the program's upgrade authority in a multisig (on devnet prepared, not moved yet: `scripts/devnet/upgrade-authority.ts`, `docs/ops/manual-follow-up.md` item 10).
