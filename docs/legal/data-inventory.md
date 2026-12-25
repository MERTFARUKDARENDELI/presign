---
status: draft
updated: 2026-12-25
---

# Data inventory (plans A4-04, A4-05, A4-06)

What Presign processes, where it goes and how long it is kept, read from the code on 2026-12-02 and checked again on 2026-12-25. It is the factual
basis for the privacy policy, the KVKK notice, the data-processing agreements and the retention policy. Items in
[brackets] are for the owner to fill in (company, regions, provider settings). Keep this file in step with the code:
a change to what is collected or sent changes this table in the same pull request.

## The web app and API (Vercel)

| Data | Source | Where it goes / is kept | How long | Why |
|---|---|---|---|---|
| Wallet address (public key) | Typed or pasted by the user, or read from the connected wallet | Processed in memory; sent to the RPC provider (Helius, or a public or configured RPC) and to Helius DAS for balances, tokens and history; RugCheck receives token mint addresses | Not stored by Presign | Analysis |
| Transaction or message to review | Pasted by the user, or sent by the browser extension | Processed in memory; the RPC simulates the transaction; only hashes are sealed into short-lived tokens | Analysis token 5 min, approval 2 min, cleanup 5 min; not stored | Pre-sign review |
| Proof of wallet ownership | The wallet signs a one-time message that authorizes nothing | Checked, then the verified address is sealed into the `presign_wallet` cookie | 12 hours | Lets the user approve requests for that wallet |
| Session id | Created by Presign | `presign_sid` cookie (HttpOnly, SameSite=Strict, Secure) | 12 hours | Binds reviews and approvals to one browser session |
| IP address | The request | Part of a rate-limit counter key in the shared store (Upstash) | The counter's window: 1 minute (1 hour on one route) | Abuse protection |
| IP address, path with its query (wallet address, token mint or transaction signature looked up), timestamps | The request | Vercel's platform logs | [Vercel plan retention] | Operation, security |
| Error details | Server errors | Structured logs, with keys, tokens, cookies and sealed tokens redacted; operator alerts carry event, route, code and a redacted message | [Vercel plan retention]; alerts as the operator's channel keeps them | Operation |
| Findings sent for an AI explanation | Only when the user asks for one | Anthropic (Claude); Google (Gemini) as a backup, in production only with a paid-tier key. Text from transactions, programs and dApps is quoted as untrusted data | [Provider retention, per their terms and our settings] | Plain-language explanation |
| Program ids | From the transaction | OtterSec's verification service | Not stored by Presign | Verified-build status |
| Metrics | Every request | Vercel Custom Metrics: route, outcome, analysis status and verdict, provider name; never an address, payload, IP or request id | [Vercel retention] | Reliability |

Cookies: only the two above. Both are strictly necessary for the security review, and there are no analytics or
advertising cookies. If analytics are added (plan A3-21), this table and the cookie notice change first.

## Watchtower (Railway) and its Telegram bot

| Data | Source | Where it goes / is kept | How long | Why |
|---|---|---|---|---|
| Telegram chat id, watched multisig or guard addresses, time added | `/watch` in a chat, or the operator's configuration | Watchtower's SQLite database on a Railway volume, and its backups | Until `/unwatch`, or `/forget` for everything in that chat (plan A4-06) | Sending that chat its alerts |
| Proposal statuses of watched multisigs | Presign's API | The same database | While the target is watched | Detecting changes |
| Telegram user id | A command | In memory only, for rate limits and the administrator check | Minutes | Abuse protection |
| A person's first name | Pressing "Seen" on a critical alert | Shown in that alert's button in the chat; not stored by Presign | As long as the chat keeps the message | Showing the group who is on it |
| Watchtower's own log | Each poll and command | Railway's logs: event, counts, error text; watched addresses shortened to their first and last four characters; no chat id | [Railway plan retention] | Operation |
| Alert text | Presign's analysis of public on-chain data | Telegram, and the configured Slack/Discord webhook | As those services keep messages | The alert |

## The browser extension (the user's own browser)

| Data | Where | How long |
|---|---|---|
| Settings | `chrome.storage.local` | Until changed or the extension is removed |
| The last 50 decisions (site origin, method, type, outcome) | `chrome.storage.local` | Until replaced by newer entries, or removed |
| Requests waiting for review | `chrome.storage.session` | At most 1 hour, and never after the browser closes |

What leaves the browser because of the extension:

| Data | Sent by | To | When |
|---|---|---|---|
| The full transaction or message to sign, the wallet address, the origin of the site | Presign's review page, opened by the extension | `/api/presign/signing/analyze`; handled as "Transaction or message to review" above | Each signing request that is reviewed |
| The origin of the site and the wallet's name | The same page | `/api/presign/connect`; checked in memory and sealed into a short-lived token | The same |
| The approval token, the payload hash and a random challenge | The extension itself, without cookies | `/api/presign/signing/verify-approval` | Each approval |

An unsent transaction is not public data: treat it as confidential to the user. The extension reads no page content
beyond the signing requests a site makes.

## Processors and transfers

| Provider | Role | Data | Location | Agreement |
|---|---|---|---|---|
| Vercel | Hosting, logs, metrics | All web/API data in transit; logs | [regions] | [DPA status] |
| Upstash | Shared store | Rate-limit keys with IP addresses; single-use markers (hashes, ids) | [region] | [DPA status] |
| Helius | RPC and asset data | Wallet and mint addresses, transactions to simulate | [region] | [DPA status] |
| Anthropic | AI explanations | Findings the user asked to explain | [region] | [DPA status] |
| Google (Gemini) | Backup AI explanations | The same, paid tier only | [region] | [DPA status] |
| RugCheck | Token reports | Mint addresses | [region] | [terms checked] |
| OtterSec | Verified builds | Program ids | [region] | [terms checked] |
| Railway | Watchtower hosting | Chat ids, watched addresses | [region] | [DPA status] |
| Telegram | Bot delivery | Chat ids, alert text | [region] | [terms] |

Transfers outside Türkiye (KVKK) and outside the EU (GDPR) apply to most rows: the owner confirms the transfer
mechanism with a lawyer (plan A4-05).
