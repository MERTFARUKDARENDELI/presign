# A8-02 — real-wallet end-to-end runs (evidence log)

Owner: Tarık (Lane B). Limits agreed 2026-12-04 (`DEVELOPMENT_ROADMAP.md` §5, PR #24 `docs/a8-02-assignment`, merged
2026-12-04):

- **Scope:** Phantom (devnet + mainnet), Solflare, Backpack, Phantom + Ledger. Flows: connect, signMessage,
  signTransaction, signAndSendTransaction, signIn. Done = all 5 flows green on at least 3 wallets, plus Ledger.
- **Order:** isolated local run (`node scripts/e2e/local.mjs`) → devnet → production / mainnet. Production and
  mainnet start only after Mert confirms the production approval key is live (`PROJECT_STATUS.md` known issue 1,
  `docs/ops/manual-follow-up.md` item 14).
- **Mainnet:** a wallet created for this test only. signAndSend only small transfers to the same wallet
  (≤ 0.01 SOL per transaction, ≤ 0.05 SOL in total). No token, NFT or authority-changing transaction.
- **Secrets:** no seed phrase, private key or `.env` content in this file, screenshots or logs. Record public
  addresses and transaction signatures only.

**State on 2026-12-04: A8-02 is NOT done.** No real wallet has been run yet in this round; the local harness below
uses fake wallets and is not real-wallet evidence.

## Run log

One row per run. Result: PASS · FAIL · BLOCKED · NOT RUN. "Signature" is the transaction signature where the flow
produces one on a chain.

| Date | Wallet + version | Browser | Presign target · cluster | Flow | Result | Signature / note |
|---|---|---|---|---|---|---|
| 2026-12-04 | none (test dApp's fake Wallet Standard + injected wallets, throwaway test key) | Chrome 158.0.8127.89 (headless), Presign extension 0.1.0 development build | local production build · mock devnet RPC on 127.0.0.1 | `scripts/extension-e2e.mjs`, before this branch's changes | PASS 96/96 | Baseline on `1f21c58`. Chrome was not isolated then: the hardened harness records ~100 Chrome requests to Google hosts per run, which this run's isolation did not refuse or record |
| 2026-12-04 | same | same | same | same, with the hardened isolation (Node TCP/UDP/DNS refused; Chrome through a refusing proxy, canary) | PASS 97/97 | Node: no outside connection; Chrome: 104 outside requests refused at the proxy (2 canary, the rest `clients2.google.com`, `www.gstatic.com`, `www.google.com`, `accounts.google.com`) |
| 2026-12-04 | same | same | same | same, plus the new flows: connect; signAndSendTransaction approve / cancel; signIn approve / wallet signs other text | PASS 105/105 | Fresh `npm run build` and `build:extension:dev` on this branch. No outside connection from Node; 116 Chrome requests refused at the proxy (2 canary) |
| 2026-12-04 | — | — | presign-devnet.vercel.app · devnet | all | BLOCKED | `/api/health` reports `approvalSigning: "missing"` (deployed commit `1f21c58`): the extension refuses every approval from this server until the owner configures the key (manual follow-up item 14) |
| 2026-12-04 | — | — | presign-devnet.vercel.app · devnet | all | NOT RUN | Server side unblocked: `/api/health` now reports `approvalSigning: "configured"` (deployed commit `e02c750`, after PR #26 / #27; checked 2026-12-04 17:55 UTC). No real wallet run yet: needs a separate Chrome profile with a test-only wallet |
| 2026-12-04 | — | — | production · mainnet | all | NOT RUN | `presign-app.vercel.app/api/health` also reports `approvalSigning: "configured"` (`e02c750`), but mainnet runs still wait for Mert's explicit "key is live" confirmation to the tester |
| 2026-12-04 | none (fake wallets, as above) | Chrome (headless), Presign extension 0.1.0 development build | local production build · mock devnet RPC on 127.0.0.1 | review fixes: 3f now also checks the wallet was asked once and the rejection reason; `*.localhost` no longer counts as loopback | PASS 105/105 | Fresh `npm run build` and `build:extension:dev`. No outside connection from Node; 116 Chrome requests refused at the proxy (2 canary). Isolation unit test: 16 channels, run in parallel, all refused (19/19); negative control: with `*.localhost` allowed again, the new channel fails |

## Flow coverage (target: 5 flows on at least 3 wallets, plus Ledger)

"Local harness" = what `node scripts/e2e/local.mjs` drives with the fake wallet (no real wallet extension, no chain).

| Wallet | Flow | Existing test | Missing | Environment needed | Result |
|---|---|---|---|---|---|
| Fake wallet (local harness) | connect | added on this branch (3b) | — | local | PASS (no review opens; the wallet answers the site) |
| Fake wallet (local harness) | signMessage | scenarios 3, 6, 7, frames | — | local | PASS |
| Fake wallet (local harness) | signTransaction | scenarios 1, 2, 4, 5, 9–20 | — | local | PASS |
| Fake wallet (local harness) | signAndSendTransaction | added on this branch (3c approve, 3d cancel) | real broadcast (the fake wallet sends nothing) | local | PASS |
| Fake wallet (local harness) | signIn | added on this branch (3e approve, 3f wallet signs other text → withheld) | — | local | PASS |
| Phantom 26.44.0 | all 5 | earlier partial runs (2026-10-10, 2026-10-17; before signed approvals) | a run under the current build, on a test-only wallet | a separate Chrome profile with a fresh test wallet; devnet Presign with the approval key, or a local server against devnet | NOT RUN — installed only in a personal browser profile, which is not used for these tests |
| Solflare | all 5 | none | everything | wallet extension, test wallet, devnet | NOT RUN — not installed on this machine |
| Backpack | all 5 | none | everything | wallet extension, test wallet, devnet | NOT RUN — not installed on this machine |
| Phantom + Ledger | all 5 | none | everything | Ledger device with the Solana app; approvals on the device by a human | NOT RUN — device not available to this session |
| Phantom (mainnet) | all 5 | none | everything | Mert's "key is live"; a fresh mainnet test wallet; limits above | NOT RUN — gated |

## How the local harness is isolated (what "no outside network" rests on)

- **Node** (the Presign server, every process it starts, and the e2e driver): `scripts/e2e/no-network.mjs` refuses
  any non-loopback TCP connection at `net.Socket.prototype.connect` (so fetch/undici, http(s), http2, tls and raw
  sockets), UDP sends to a non-loopback address and any DNS lookup of a non-loopback name, and records the host.
  Only `localhost` and loopback addresses count as loopback: a `*.localhost` name is refused, because the OS resolver
  could send it out as a DNS query. `tests/unit/e2e-isolation.test.ts` tries 16 channels at the same time (each with
  its own time limit, so a broken one is named) against a `.invalid` name, a `*.localhost` name and TEST-NET-1
  addresses; all are refused and loopback still works. Negative control: with the previous `no-network.mjs` 11 of the 15 channels were
  not refused (raw TCP, tls, http2, agent-less http, DNS, UDP).
- **Chrome**: started with `--proxy-server` pointing at `scripts/e2e/refusing-proxy.mjs` (forwards nothing, answers
  403, records the host), `--host-resolver-rules` that leave only loopback resolvable, QUIC and non-proxied WebRTC UDP
  off, background networking off. Loopback bypasses the proxy. A canary in the run (a `.invalid` name and
  `192.0.2.1`) must fail and appear in the proxy's record, or the run fails.
- What this does not cover: traffic from Chrome processes that ignore the proxy setting, if any, and anything outside
  these processes. The record shows what reached the proxy, not packets on the wire.

## Manual real-wallet procedure (per wallet)

1. A separate Chrome profile; the wallet from its official store page; the Presign extension build for the target
   (development build for localhost, production build for the hosted sites). Note both versions.
2. A wallet created for this test only, on the target cluster. Fund on devnet from a faucet; on mainnet stay inside
   the limits above.
3. Open the test site (Presign `/demo/sign`, or the official wallet-adapter example on the same cluster) and run each
   flow once, one at a time. Check the cluster and the content on the wallet's own screen before approving.
   - **connect:** the site shows the wallet's address; no review unless the site signs in on connect.
   - **signMessage:** the Presign review opens before the wallet; approve; the site gets a signature for exactly the
     reviewed message. Once more with Cancel: the wallet must not open.
   - **signTransaction:** same, with the reviewed bytes; note any wallet-side change (e.g. a priority fee →
     `WALLET_CHANGED_FEE`, withheld with the reason).
   - **signAndSendTransaction:** a self-transfer within the limits; record the transaction signature.
   - **signIn:** the review opens before the wallet; the site's `verifySignIn` accepts the result.
4. Record each flow as a row in the run log, then update the coverage table.
5. A problem in `lib/presign/`, `app/extension/review` or `extension/src/lib/approval-keys.ts`: report it to Mert
   without editing those files.
