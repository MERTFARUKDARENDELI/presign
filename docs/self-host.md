# Self-hosting Presign (plan A3-20)

The hosted Presign runs on Vercel. For teams that must run it themselves (an enterprise network, an audit), the web app
and its API come as one container (`Dockerfile`), and Watchtower as another (`Dockerfile.watchtower`). Both run as a
non-root user from a Node image pinned by digest. CI builds the web image on every pull request and checks that it
starts and serves its pages (`.github/workflows/ci.yml`, job `self-host`).

## Build and run

```bash
docker build -t presign .
docker run -d --name presign -p 3000:3000 --env-file presign.env presign
curl -s http://localhost:3000/api/health
node scripts/ops/smoke.mjs https://presign.example.internal   # the production profile: every setting below in place
```

Put TLS in front (a reverse proxy or load balancer). Every security check assumes HTTPS, and the cookies are
`Secure`. Settings are passed at run time (`--env-file`). None is built into the image, and `.dockerignore` keeps
environment files out of the build.

## Settings

The full list with explanations is `.env.example`. A production deployment needs:

| Setting | Why |
|---|---|
| `PRESIGN_SESSION_SECRET` | ≥ 32 random characters. Without it, Secure Connect and the pre-sign review refuse to run |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, or `PRESIGN_SINGLE_INSTANCE=true` | Single use (nonces, approvals, relays) must hold across instances. One container may keep it in memory, if and only if exactly one runs. Without either, approvals are refused |
| `SOLANA_CLUSTER` | `mainnet` (or its pre-2026-11-16 name `mainnet-beta`) or `devnet`. Anything else is refused |
| `HELIUS_API_KEY` or `SOLANA_FALLBACK_RPC_URL` | An RPC. Without Helius, token metadata (DAS) is reported as unavailable |
| `PRESIGN_TRUSTED_PROXY_HOPS` | How many proxies append to `X-Forwarded-For` (1–5). Without it, all clients share one rate-limit budget and forwarded hosts are ignored |
| `PRESIGN_CANONICAL_ORIGIN` | Your public origin, e.g. `https://presign.example.internal` |
| `PRESIGN_APPROVAL_SIGNING_KEY` | Only for the browser extension: see below |

Optional: AI explanations (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY` with `GEMINI_PAID_TIER=true`), operator alerts
(`PRESIGN_ALERT_WEBHOOK_URL`), the AI daily cap (`PRESIGN_AI_DAILY_LIMIT`). Check them with `GET /api/health`: it
reports which features are configured, never a value.

To keep data inside your network, set `SOLANA_DISABLE_PUBLIC_FALLBACK=true` (address lookups then never go to Solana's
public endpoint) and `RUGCHECK_DISABLED=true` (token addresses are not sent to RugCheck; token checks are then
incomplete), set `OTTERSEC_DISABLED=true` (the address of a program being upgraded is not sent to `verify.osec.io`; a
proposal that upgrades a program is then reported as incomplete), and leave the AI keys unset. `GET /api/health` shows
the three settings as `publicRpcFallback`, `rugcheck` and `verifiedBuilds`.

`/private` works on your own instance too: its checks run in the browser, through an RPC address the user enters. The
rest of the site uses the RPC configured above.

## The browser extension against a self-hosted Presign

The published extension trusts only Presign's own origins and the approval keys pinned in its build (plan A2-04). A
self-hosted instance needs its own extension build:
1. add your origin to `extension/manifest.json` (`host_permissions`, `externally_connectable`) and to
   `extension/src/lib/protocol.ts`;
2. generate an approval key with `node scripts/ops/approval-key.mjs`;
3. pin its public key in `extension/src/lib/approval-keys.ts`;
4. set the seed as `PRESIGN_APPROVAL_SIGNING_KEY`.

Without this, the extension refuses every approval from your instance (fail closed).

## Watchtower

```bash
docker build -f Dockerfile.watchtower -t presign-watchtower .
docker run -d --name watchtower -v watchtower-data:/data -e WATCH_DB=/data/watchtower.db \
  -e PRESIGN_API_URL=https://presign.example.internal -e TELEGRAM_BOT_TOKEN=… presign-watchtower
```

Run exactly one Watchtower per bot token. Keep `/data` on a volume, and back it up (`docs/ops/backups.md`).

## Upgrades

Rebuild from a tagged release, run `scripts/ops/smoke.mjs` against the new container before switching traffic, and keep
the previous image to roll back. The base image is pinned by digest. Update it deliberately in both Dockerfiles, as
this repository does.
