# Devnet demo — Presign Guard against a Drift-style takeover

Runbook for the pitch scene "a guardian vetoes the takeover" and the technical demo. Everything runs on **devnet**, from Linux or WSL (some networks block Solana devnet endpoints from Windows but not from WSL).

## 0. Toolchain (once)

Rust, Agave (Solana CLI) 4.5.2, `cargo install cargo-build-sbf --version 4.6.0 --locked` (sBPF v3; devnet refuses older formats), Anchor 1.2.x, Node 24 — inside WSL/Linux. Version 1 program id, used by this demo: `A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS` (its keypair stays outside the repository, in `~/.config/solana/presign_guard-program-keypair.json` on the build machine).

## Deployed (2026-10-02)

| What | Devnet address |
|---|---|
| Presign Guard program (IDL published) | `A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS` |
| Squads v4 multisig (2 of 3, no time lock) | `4o3HbAWnHJXQQhvd5uzsAv4uGwCMKKMWu532m9WFJUyo` |
| Token whose mint authority the guard holds | `9fXtKYAQ3CQpjrWxgPpZmMYnT3qFHPDxKgtaGsTnQdsJ` |
| Guard (proposer = vault, 3 guardians — two of them multisig members, one independent key — 10-minute delay) | `6f39E3LLfii5twDt9QAyHYu3jpiUBfbJUEGyh2bay3Gs` |
| First takeover action (vetoed) | `QHSLxBH68QBQWtY9G3EV3hYmXetWMS8ePf6hLv8ndsj` |
| Veto, prepared by Presign and signed by the guardian that is not a multisig member | `4j4s2dmfJudXeXmM76UBDy42hAbfY6VRKsK6d2eij3Esydd6hWt5HDbPJPnKGtm4UuBsesbzgTxoeiJgmWxu7N6T` |

Proposal #1 handed the mint authority to the guard (Presign: LOW, "moves to Presign Guard"); proposal #2 scheduled "mint authority → attacker" (Presign: HIGH, gate block, before the second approval); the pending action was CRITICAL; after the veto the program refused to execute it (`NotPending`). The setup state is reused: for a new take run `attack-propose` and `attack-execute` again (a new proposal and action index), and **always veto or let a guardian veto** — an action left alone executes after 10 minutes and the attacker key gets the mint authority.

## Rehearsal on a local validator (no SOL needed)

The whole scenario also runs against a local validator with the real Squads v4 program cloned from devnet — the way it was first verified (2026-09-28: setup, takeover proposal, pending action CRITICAL in Presign, veto prepared by `/api/guard/prepare` and submitted through `/api/transaction/submit`, a vetoed action refused with `NotPending`, and a non-vetoed one executed after the delay, moving the mint authority by CPI).

```bash
solana-test-validator --reset --url devnet --clone-upgradeable-program SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf --clone BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr --upgradeable-program A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS guard/target/deploy/presign_guard.so ~/.config/solana/id.json
```

```bash
SOLANA_RPC_URL=http://127.0.0.1:8899 PRESIGN_DEMO_DIR=~/.presign-demo-local GUARD_DELAY_SECONDS=120 npm run demo:guard -- setup
```

Presign against it: `SOLANA_CLUSTER=devnet HELIUS_API_KEY=" " SOLANA_FALLBACK_RPC_URL=http://127.0.0.1:8899 NEXT_PUBLIC_GUARD_PROGRAM_ID=A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS npm run dev`.

## 1. Fund the deployer

The deployer is `~/.config/solana/id.json` (devnet only). Deploying needs about 2.6 SOL (the program's rent plus a temporary buffer); the demo needs about 0.3 SOL more.

```bash
solana address
```

`solana airdrop` is often rate-limited; use https://faucet.solana.com (sign in with GitHub, choose devnet, paste the address, request 5 SOL).

## 2. Build, test and deploy the program

> **The source is version 2; this demo runs on version 1.** Do not put this source over
> `A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS`: existing guards would become unreadable and the authorities they
> hold stuck. Version 2 is on devnet under its own program id since 2026-12-27; read "Version 2" in [`guard/DESIGN.md`](../../guard/DESIGN.md) first.
> The scenario below runs against the version 1 program on devnet, and `demo:guard` now defaults to the version 2
> id: set `GUARD_PROGRAM_ID=A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS` for every step. Version 2 refuses a delay under one hour, so the local rehearsal above
> (120 seconds) needs the version 1 source, commit `ce6340c`.

```bash
cd guard && anchor build && cargo test -p presign-guard
```

Name the program's own key explicitly (the build writes a random one next to the binary):

```bash
solana program deploy --url devnet --program-id <program key file> <built presign_guard.so>
```

Optional, so explorers and other tools can decode it:

```bash
anchor idl init --provider.cluster devnet --filepath target/idl/presign_guard.json 2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46
```

## 3. Run the scenario

From the repository root, in WSL. Each step prints Presign links. Keys and state stay in `~/.presign-demo`.

| Step | What happens on devnet | What to show in Presign |
|---|---|---|
| `npm run demo:guard -- setup` | 2-of-3 Squads multisig (no time lock), a token whose mint authority the vault holds, a guard (proposer = vault, 3 guardians, 10-minute delay), proposal #1 moving the mint authority to the guard | Proposal #1: "Mint authority moves to Presign Guard" (LOW, delay and guardians stated) |
| `npm run demo:guard -- attack-propose` | Proposal #2: the vault schedules "mint authority → attacker" through the guard, with a routine memo; one approval | Proposal #2 before the second signer approves: the scheduled takeover is decoded and flagged |
| `npm run demo:guard -- attack-execute` | Second approval + execution (as in Drift). The action is pending for 10 minutes | The action page: CRITICAL, countdown, veto button |
| `npm run demo:guard -- veto` | An independent guardian vetoes (or use the veto button in `/verify` with that key in a devnet wallet) | Action status Vetoed |
| `npm run demo:guard -- execute-action` | The program refuses to execute a vetoed action | Mint authority still held by the guard |
| `npm run demo:guard -- status` | Addresses, current mint authority, links | — |

### Guardian swap (version 2)

A compromised proposer tries to replace the independent guardian with its own key, and that guardian vetoes it — the veto
version 1 refuses. Use a separate state folder and a delay of at least one hour:

```bash
export GUARD_PROGRAM_ID=2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46 PRESIGN_DEMO_DIR=~/.presign-demo-v2 GUARD_DELAY_SECONDS=3600
for step in setup swap-propose attack-execute veto execute-action status; do npm run demo:guard -- $step; done
```

The program refuses the vetoed action with `NotPending`, and `status` shows the guardians unchanged.

Run on devnet on 2026-12-27, read back from the chain:

| What | Devnet address |
|---|---|
| Presign Guard version 2 (IDL published) | `2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46` |
| Squads v4 multisig (2 of 3, no time lock) | `5yaupJFbcCHjC2W34aGgj4XdpAPZmzyEiHy3pn8hVnYa` |
| Guard (proposer = vault, 3 guardians, 1-hour delay) | `J22qj1krDM7uS2Kr6Eq8t2ap7tnK9WQsv5bpMuP2B1sr` |
| Guardian swap (vetoed) | `HdCa9TPSTkLapiZX2PV1kEAAJm39ujCppmhUXGnxuCST` |
| Veto, signed by the guardian the swap would have replaced | `2A2nRVKaGMhigHt4yWC9KvaCfnZRz7inBTgmqKUqtna2CjQrjDQDbash6sNYwqwiyeTgfYqYgo8UcQEHqbv5wdWH` |

Presign must run against devnet with the guard configured:

```bash
SOLANA_CLUSTER=devnet NEXT_PUBLIC_GUARD_PROGRAM_ID=A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS npm run dev
```

(or the same variables on the deployment). Watchtower: `WATCH_GUARDS=<guard address>` or `/watch <guard>` in Telegram announces the scheduled action with its countdown.

## Recording notes

- Say on screen that it is devnet.
- Record the attack with the real delay running (10 minutes) — cut, do not fake the wait.
- The same `setup` state can be reused; run `attack-propose` again for a second take (a new proposal and action index).
