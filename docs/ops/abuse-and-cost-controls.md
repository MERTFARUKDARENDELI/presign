# Abuse and cost controls

What limits Presign's public API applies, what each request costs, and why there is no global cap on chain reads.

## Per-client limits (every route, `lib/api/handler.ts`)

Each route allows a fixed number of requests per minute per client address. On Vercel the address is the platform's
own header; IPv6 addresses share the bucket of their /64. Limits are counted on the shared store when one is
configured, otherwise in each instance's memory. Watchtower presents `PRESIGN_SERVICE_TOKEN` and gets ten times a
route's limit, and nothing else.

| Route | Limit / min | Cost behind it |
|---|---|---|
| `/api/ai/chat` | 8 | AI model calls (and tool calls that read the chain) |
| `/api/presign/signing/explain` | 8 | One AI model call |
| `/api/ai/diagnose` | 3 (and 60 an hour for everyone) | A key check, no tokens |
| `/api/transaction/analyze`, `/api/presign/signing/analyze` | 15 | Several RPC reads and a simulation |
| `/api/multisig/inspect`, `/api/token`, `/api/wallet/history` | 20 | RPC and DAS reads; RugCheck for tokens |
| `/api/wallet/scan` | 10 | Many RPC and DAS reads |
| `/api/transaction/submit` | 5 | One send |
| `/api/cleanup/*`, `/api/guard/prepare` | 6–10 | RPC reads and a send |
| `/api/demo*`, `/api/presign/demo/request` | 20–60 | None: fixed demo data |
| `/api/health`, `/api/presign/*` session routes | 20–60 | None or a token check |

## Global caps

- **AI: one cap for all clients**, `PRESIGN_AI_DAILY_LIMIT` (default 2,000 a day). It is counted only right before a
  request reaches a provider, so invalid or refused requests cannot use it up (`lib/api/handler.ts`,
  `takeGlobalCap`). AI cost grows with traffic and AI is optional: when the cap is reached, explanations stop and
  the deterministic results stay.
- **Chain reads: no global cap, on purpose.** A daily cap on analyses could be used up by anyone sending valid
  transactions, and would switch the security checks off for every user. That would be a denial of service against a
  security product. Spending on chain reads is bounded by the RPC plan instead: when the provider's credits or rate
  limit run out, Presign falls back to the public RPC and reports reduced data, and never reports "safe" because
  of it. Provider budget alerts tell the operator before that point.

## Operator settings (outside the code)

- Anthropic and Google: a monthly spend limit and an alert at 50% and 80%.
- RPC provider: a credit alert and no automatic overage, so the plan's limit is the spend limit.
- Vercel: Spend Management with a cap; Firewall rules or BotID on the API if abuse shows up in the logs.
