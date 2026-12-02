# 2026 incidents relevant to Presign — sourced log

Started 2026-11-30. One row per incident; every figure has a link. Amounts are as reported at the time, not net losses,
and different trackers count differently, so they are never added up.

**Verification levels:**
- `CONFIRMED`: an official statement by the affected party, or strong on-chain evidence.
- `REPORTED`: a credible outlet or security firm, not yet confirmed by the party.
- `UNCONFIRMED`: a single weak source, or disputed.
- `DISPROVEN`: shown false.
- `RECOVERED`: part or all of the funds came back (noted next to the level).

A row is updated, never silently replaced: correct it and say what changed and when.

## Solana

| Date (2026) | Incident | Reported impact | Level | What Presign can learn | Source |
|---|---|---|---|---|---|
| Apr 1 | Drift Protocol: two Security Council members pre-signed approvals (durable nonces); admin taken over | "at least $270M" in early coverage; Drift later put it at about $285M, then $295M | REPORTED (amount revised by Drift) | Durable-nonce governance, votes signed in advance (already in Presign; `/case/drift`) | [CoinDesk](https://www.coindesk.com/tech/2026/04/07/solana-foundation-unveils-security-overhaul-days-after-usd270-million-drift-exploit) |
| Oct 26 | Bloom Trading: 49 wallets drained by a trading bot integration | nearly $1M | REPORTED | Valid signatures from a trusted automation; needs behavior monitoring, not only transaction decoding | [Bitcoin.com News](https://news.bitcoin.com/security/solana-trading-bot-hacked-nearly-1m-49-wallets-drained/) |
| late Oct (disclosed early Nov) | Five Solana validators' operator keys compromised | about $135,000 moved, part through Tornado Cash | REPORTED | Old key material and operator devices; stake/vote authority monitoring | [Coinpaper](https://coinpaper.com/38253/solana-validator-hack-exposes-five-operators-as-135-000-in-crypto-flows-into-tornado-cash) |
| Nov 23–24 | Wallet linked to trader "Ansem": imported into BullpenFi; drained, ANSEM token sold | about $2.57M in USDC; ANSEM −57% | UNCONFIRMED cause (Bullpen says 18–19 early-beta accounts were affected; an analyst says it "looks nothing like a hack"; every transaction was signed with the wallet's key) | Private keys imported into trading terminals; outflow-velocity alerts; spending limits | [TokenPost](https://www.tokenpost.com/news/technology/62618), [Cryptopolitan](https://www.cryptopolitan.com/ansem-2-57m-drain-tests-creator-token-model/), [CryptoTimes](https://www.cryptotimes.io/2026/11/25/ansem-urges-bullpenfi-users-to-withdraw-funds-after-2fa-bypass-hits-19-accounts/) |

## Other chains and infrastructure

| Date (2026) | Incident | Reported impact | Level | What Presign can learn | Source |
|---|---|---|---|---|---|
| Jul 22 | AFX bridge (Arbitrum): validator-key style bridge exploit | $24.15M USDC | REPORTED | A valid signature from a compromised validator key looks legitimate to the contract | [The Defiant](https://thedefiant.io/news/hacks/attacker-drains-usd24m-in-usdc-from-afx-bridge-on-arbitrum) |
| Oct 29/30 | Binance: signing service misused through compromised employee devices; EIP-7702 delegation to a sweeper contract | Binance: about $6.34B affected, 98% replenished by Nov 4; estimates range $5.5B–$6.34B | REPORTED (Binance's own figures; root-cause write-ups differ) | Signing-infrastructure compromise, persistent on-chain delegation, developer-device security | [Hacken](https://hacken.io/insights/binance-hack/) |
| Nov 20 | Binance funds laundering: about $149M in BTC mixed through coinjoins; $860M in ETH moved | as stated | REPORTED (Elliptic via The Block) | Incident response: issuer freezes, fund tracing | [The Block](https://www.theblock.co/news/markets/2026-11-20-binance-hack-laundering-ramps-up-149-million-bitcoin-mixed-coinjoins-elliptic-444758) |
| Nov 16 | Lighter (perps DEX): leaked market-maker API key used to withdraw | $10.4M USDC (some reports up to $15.5M); about $5M recovered | REPORTED, RECOVERED in part | API keys must never move funds; scopes and IP allowlists | [Cointelegraph](https://cointelegraph.com/news/lighter-dex-pauses-withdrawals-10m-exploit), [Unchained](https://unchainedcrypto.com/lighter-pins-drain-on-traders-leaked-api-key-says-contracts-were-not-hit/) |
| Nov | Chainflip: flaw in a third-party networking library used by validators | about $12.6M | REPORTED (single analysis; root cause not final) | Track advisories of infrastructure dependencies, not only app dependencies | [Halborn](https://www.halborn.com/blog/post/explained-the-chainflip-hack-november-2026) |
| Nov 20 | Bitcoin mining: over 1,000 sites lost pool connections at once (unencrypted Stratum, route hijack) | not stated | REPORTED | Integrity of data feeds: TLS, independent sources | [The Block](https://www.theblock.co/news/ecosystems/2026-11-25-bitcoin-miners-hit-hashrate-hijacking-attack-exploiting-unencrypted-connections-446723) |
| date unclear | Malicious JavaScript served through a third-party script on 178 sites (BBC, CNN, Zoom, …) | a few thousand dollars traced | REPORTED | Third-party scripts on trusted sites (Polymarket-style) | [PYMNTS](https://www.pymnts.com/cybersecurity/2026/malware-targets-crypto-and-iphone-users-on-178-popular-sites/), [Digital Trends](https://digitaltrends.com/computing/visiting-cnn-or-zoom-was-enough-for-attackers-to-go-after-your-crypto-and-your-iphone) |
| late Nov | CVE-2026-138026: Crypto APIs MCP servers bound to 0.0.0.0 with no authentication on `/mcp` | exposure of API credits and account data | REPORTED | Presign's MCP server must stay on stdio, or require auth and bind to localhost | [Vulners](https://vulners.com/cvelist/CVELIST:CVE-2026-138026) |

## Protocol and ecosystem changes that affect Presign

| Date (2026) | Change | Level | Effect on Presign | Source |
|---|---|---|---|---|
| Nov 5 → | SIMD-0723 draft: retire durable nonces, not on mainnet before 2027-05-05, at least six months of migration; Fireblocks asks for 12 | REPORTED (draft, not merged) | Nonce migration of custodians and treasuries; review of replacement-program authorizations | [The Defiant](https://thedefiant.io/news/blockchains/solana-draft-would-retire-durable-nonces-no-earlier-than-may-2027), [Unchained](https://unchainedcrypto.com/anzas-plan-to-kill-solanas-durable-nonces-puts-custodians-on-a-six-month-clock/) |
| Nov 16 | Solana 1.0: the "mainnet beta" label is retired; the clusters page lists `api.mainnet.solana.com` | CONFIRMED (Solana Foundation) | Handled (plan A5-01): both names configure mainnet, the public fallback is `api.mainnet.solana.com`, the UI says "mainnet"; API responses keep `cluster: "mainnet-beta"` | [The Block](https://theblock.co/news/ecosystems/2026-11-16-solana-drops-mainnet-beta-label-and-adopts-protocol-version-1-0-440885), [Solana Docs](https://solana.com/docs/references/clusters) |
| Nov 16 | Ledger Clear Signing on Solana (Jupiter, Kamino first; 9 apps, 18 of 22 core actions; Solana app ≥ 1.17.0) | CONFIRMED (Ledger) | Multisig votes likely still blind-signed; show the hash the device shows | [Ledger](https://www.ledger.com/blog-solana-clear-signing), [Decrypt](https://decrypt.co/383302/ledger-brings-clear-signing-to-solana-ending-blind-signing-for-jupiter-swaps) |
| Nov 16–17 | Breakpoint 2026 (London): Solana 1.0, STRIDE covering about 74% of DeFi TVL (secondary coverage) | REPORTED | Large protocols get free monitoring through STRIDE | [Solana](https://solana.com/news/day-1-at-breakpoint-2026-mainnet-1-0-zelle-and-londons-crypto-moment), [SolanaFloor](https://solanafloor.com/news/solana-breakpoint-2026-day-1-brief) |
| Apr 7 | Solana Foundation STRIDE security program after Drift | CONFIRMED | Positioning next to free STRIDE tools | [CoinDesk](https://www.coindesk.com/tech/2026/04/07/solana-foundation-unveils-security-overhaul-days-after-usd270-million-drift-exploit) |
| Nov | Agave 4.4 listed as "In Development, expected November 2026" (CPI depth 4 → 8, sBPFv3 for new deploys) | CONFIRMED (official page) | Decoder depth 8; Guard rebuild for sBPFv3 | [Solana upgrades](https://solana.com/upgrades), [Chainstack](https://docs.chainstack.com/docs/solana-sbpfv3-program-migration) |

## Claims we could not verify (do not use them)

| Claim | Where it appeared | Status |
|---|---|---|
| A Valory wallet-agent benchmark: 13 losses in 1,793 attacks | search summary | UNCONFIRMED: no source found |
| "Endurance Bridge" (Nov 22) and "Aramid Bridge" (Nov 21) exploits | one tracker summary | UNCONFIRMED: no report found |
| A Turkish lawsuit to seize $1.1B of USDC from the Binance hack | one search summary | UNCONFIRMED: no primary source |
| Squads v5 live on mainnet | planning notes | UNCONFIRMED: only older announcements found; ask Squads |
| Step Finance root cause (admin device vs. poisoned agent memory through MCP) | conflicting secondary sources | UNCONFIRMED: sources disagree |

Figures from the earlier research notes that carry no link (for example MEV Bot King, Bitget, KelpDAO, Mercado
Bitcoin) are added here only once a source is attached.
