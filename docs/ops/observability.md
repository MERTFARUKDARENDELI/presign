# Observability (plan A3-13)

What Presign measures, the first service-level objectives, and what the owner sets up. Nothing here carries a wallet
address, a payload, a URL, a request id or an error message: tags are bounded (`lib/api/metrics.ts`), and logs are
redacted (`lib/api/logger.ts`).

## First objectives (tuned once there is a month of data)

| Objective | Target | Measured by |
|---|---|---|
| Analysis latency | p95 < 3 s | `analysis.duration_ms` |
| Alert latency (Watchtower: proposal seen → alert delivered) | p95 < 10 s | Not measured yet: Watchtower runs on Railway, where `metric()` does nothing. Logged and measured with Watchtower 2.0 (stage A9) |
| Uptime of `/api/health` on both sites | 99.5 % a month | the external uptime monitor (below) |

## Metrics (Vercel Custom Metrics)

Emitted with `metric()` from `@vercel/functions` in Vercel Functions only. In development, tests and Watchtower it does
nothing.

| Name | Kind | Tags | Answers |
|---|---|---|---|
| `api.requests` | count | `route`, `outcome` (ok, client_error, rate_limited, server_error) | error and rate-limit rates per route |
| `api.duration_ms` | duration | `route`, `outcome` | latency per route (p50, p95, p99) |
| `analysis.completed` | count | `kind` (transaction, multisig, presign), `status` (COMPLETE, PARTIAL, INSUFFICIENT_DATA, UNAVAILABLE), `risk` | the PARTIAL rate, verdict mix |
| `analysis.duration_ms` | duration | as above | analysis latency |
| `rpc.provider_failed` | count | `provider` (helius, fallback) | provider error rate |
| `rpc.circuit_opened` | count | `provider` | provider outages (also an operator alert) |

`/api/health` is not counted: uptime monitors call it constantly. Each `metric()` call is one billed Observability
event, and a function can call it at most 100 times per invocation. Nothing is emitted in loops.

Queries (Vercel CLI, from a checkout linked to the project):

```bash
vc metrics analysis.duration_ms --aggregation p95 --group-by kind --since 24h
vc metrics analysis.completed --aggregation sum --group-by status --since 7d
vc metrics api.requests --aggregation sum --group-by outcome --since 24h
vc metrics rpc.provider_failed --aggregation sum --group-by provider --since 24h
```

Run `vc metrics schema <name>` first. The schema lists the aggregations and the tag dimensions it found.

## Logs and alerts

- Logs: structured JSON lines with redaction (`lib/api/logger.ts`), in Vercel's runtime logs.
- Operator alerts: errors, upstream outages, a shared store that does not answer, an AI explanation that
  contradicted the verdict, and an RPC circuit opening. Each goes to `PRESIGN_ALERT_WEBHOOK_URL`, at most once per
  event per 10 minutes per instance, and names its environment (`docs/ops/environments.md`).
- Watchtower: its own logs on Railway and its Telegram/webhook delivery.
- Scheduled check (`.github/workflows/uptime.yml`): every 15 minutes, `scripts/ops/smoke.mjs` checks health,
  configuration and the main pages of both production sites. A run that fails twice, a minute apart, fails and GitHub
  notifies whoever last changed its schedule. It is a backstop and does not measure the uptime target: GitHub may delay
  or drop scheduled runs, and disables them after 60 days without repository activity. It does not watch Watchtower.

## Owner setup

1. **Vercel Observability Plus** on presign-app and presign-devnet. Custom Metrics need it; without it `metric()`
   costs nothing and shows nothing. Add the cost to `docs/internal/ops/provider-budgets.md`.
2. **External uptime monitor** on `https://presign-app.vercel.app/api/health` and
   `https://presign-devnet.vercel.app/api/health`. Use a service outside Vercel, so it still sees Vercel down. Check
   that the answer contains `"success":true`, every minute (every 5 minutes on a free plan is a fair start), and alert
   to the operator channel. Its public status page is the status page plan A3-13 asks for; link it from the README and
   the Watchtower bot. Until it exists, the scheduled check below is the only watch on both sites.
3. **Error tracking for the browser (decision).** Server errors already reach logs and alerts. Browser errors (the
   review page, the extension's review window) reach no one today. Sentry, through the Vercel Marketplace, is the
   plan's choice; it needs an account and a privacy review (stage A4): no payloads, addresses or page text in events.
4. **Tracing (later).** OpenTelemetry spans (`@vercel/otel` in `instrumentation.ts`) once latency needs per-step
   detail. Metrics and logs cover the first objectives.
