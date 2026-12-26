# Secrets: inventory and rotation

Names only; values never go into the repository, an issue, a chat or a log. Set values in the Vercel / Railway
dashboards (or a local `.env.local`, which is gitignored). Production values are marked **Production only** in
Vercel; Preview deployments get separate, lower-privilege values or none. Staging is its own project with its own
values for every secret below (`docs/ops/environments.md`).

## Inventory

| Variable | Where | What it unlocks | Rotate |
|---|---|---|---|
| `PRESIGN_SESSION_SECRET` | Vercel (both projects) | Seals session, analysis, approval and cleanup tokens | Every 90 days; at once on suspicion |
| `PRESIGN_SESSION_SECRET_PREVIOUS` | Vercel (during a rotation) | Opens tokens sealed with the previous secret | Removed after the rotation window |
| `PRESIGN_APPROVAL_SIGNING_KEY` | Vercel (both projects; Production only, Sensitive) | Signs the approval confirmations the extension accepts: whoever holds it can approve any request for extension users | Yearly; at once on suspicion (below) |
| `HELIUS_API_KEY` | Vercel (both) | RPC, DAS, credits | Every 90 days; on suspicion |
| `SOLANA_FALLBACK_RPC_URL` | Vercel (optional) | A second RPC; may embed a key | With its provider's key |
| `ANTHROPIC_API_KEY` | Vercel (both) | AI explanations, billing | Every 90 days; on suspicion |
| `GEMINI_API_KEY` | Vercel (both) | Backup AI explanations | Every 90 days; on suspicion |
| `RUGCHECK_API_KEY` | Vercel (optional) | RugCheck API | If used |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL`, `KV_REST_API_TOKEN`) | Vercel (both) | Single-use state and rate limits | Every 90 days; on suspicion |
| `PRESIGN_ALERT_WEBHOOK_URL` | Vercel | Operator alerts channel (a webhook URL is a credential) | On suspicion |
| `PRESIGN_SERVICE_TOKEN` | Vercel + Railway (same value) | Watchtower's separate rate-limit budget (grants nothing else) | Every 90 days |
| `TELEGRAM_BOT_TOKEN` | Railway | The Watchtower bot | On suspicion; via BotFather `/revoke` |
| `ALERT_WEBHOOK_URL` | Railway | Watchtower's Slack/Discord channel | On suspicion |

Everything else in `.env.example` is configuration, not a secret.

## Rotation procedure (any secret)

1. Generate the new value at the provider. A new key comes first; the old one is revoked only at step 5.
2. Set it in Vercel (Production; Preview only if Preview uses it) and/or Railway.
3. Redeploy. A Vercel environment change applies to new deployments only.
4. Verify: `GET /api/health` on presign-app and presign-devnet (`helius`, `ai`, `presignSessionSecret`,
   `sharedStore` as expected), one page load of `/verify`, and for Watchtower one `/check` in the bot.
5. Revoke the old value at the provider.
6. Record the date (not the value) in the internal log.

### `PRESIGN_SESSION_SECRET` (keeps users signed in)

1. Generate at least 32 random characters (`openssl rand -base64 48`).
2. Set `PRESIGN_SESSION_SECRET_PREVIOUS` = current value, then `PRESIGN_SESSION_SECRET` = new value; redeploy. Vercel
   does not show a Sensitive value again: without a copy in a password manager, leave `_PREVIOUS` out. Open sessions
   then end once and users connect again.
3. Keep `_PREVIOUS` for **at least 12 hours**: the session lifetime (`SESSION_TTL_S`, 12 h) is the longest of the
   sealed tokens (analysis 5 min, approval 2 min, cleanup 5 min, connection 10 min). Then remove it and redeploy.
4. On a suspected leak, skip `_PREVIOUS`: every session ends and users connect again. That is the point.

### `PRESIGN_APPROVAL_SIGNING_KEY` (the extension's trust anchor, plan A2-04)

The extension accepts an approval only when its confirmation is signed by a public key pinned in the extension's
build (`extension/src/lib/approval-keys.ts`), per Presign origin. Controlling the domain or the hosting account is
therefore not enough to approve anything; holding this key is. It lives in an environment variable for now, behind
one signer (`lib/presign/approval-signer.ts`); a KMS replaces the variable later without changing the extension.

First key, per project (presign-app, presign-devnet):

1. `node scripts/ops/approval-key.mjs | vercel env add PRESIGN_APPROVAL_SIGNING_KEY production` (from a checkout linked
   to that project). The seed goes straight to Vercel; the terminal shows only the public key and key id. Mark the
   variable **Sensitive**. Do not set it on Preview: preview deployments then sign nothing, which is intended.
2. Pin the public key for that origin in `extension/src/lib/approval-keys.ts`, through a reviewed PR.
3. Redeploy; `/api/health` reports `approvalSigning: "configured"` (`"test"` means the published test key was set:
   replace it).
4. Release the extension build that pins it. Until then the store version refuses approvals from that origin.

Planned rotation (no outage): pin the new public key **next to** the old one and release the extension; once most
users have it (the store reports versions), switch the server's variable to the new seed and redeploy; remove the old
public key in the following release.

Suspected leak: switch the server to a new key at once (approvals stop for extensions that do not pin it yet, which
is the point), remove the leaked public key from `approval-keys.ts`, and ship an extension release immediately. A leaked
key is only useful together with control of the origin (DNS, domain or hosting), and an attacker signs on their own
server, so our logs will not show it: check DNS and certificate-transparency alerts for the domain, and follow
`docs/ops/incident-response.md`.

### `TELEGRAM_BOT_TOKEN`

BotFather → `/revoke` → choose the bot → set the new token on Railway → redeploy → `/help` in the bot.

## Calendar

A period without a date is not kept. The dated calendar stays in the internal log, with one reminder per secret in
both founders' calendars, a week before it is due.

- **Where a date comes from:** the internal log. Without an entry, use the age in
  `vercel env ls --environment production --project <project>` (secret values stay hidden). That is when the variable
  was created: a value updated in place keeps its old age there, so write every rotation down.
- **Order when several are due together:** `PRESIGN_SESSION_SECRET` first (no provider needed, users stay signed in),
  then the provider keys one at a time, each verified before the old one is revoked.
- **While a value is being rotated**, look at its environments as well: a production value on Preview is taken off there
  first (`docs/ops/manual-follow-up.md` item 15). `vercel env update` writes the new value to every environment the
  variable covers, so it would otherwise reach Preview too.
- **Every quarter:** remove variables scoped to branches that no longer exist, and unused keys at the providers.

## When to rotate everything at once

After a suspected compromise of a founder's device or account, after someone leaves the team, or when a secret
appears anywhere it should not (log, screenshot, chat, commit). Follow `docs/ops/incident-response.md`.
