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
| `PRESIGN_ONLY_RPC_URL`, or `HELIUS_API_KEY` or `SOLANA_FALLBACK_RPC_URL` | An RPC. The first also switches every other outside service off: see below. Without Helius, token metadata (DAS) is reported as unavailable |
| `PRESIGN_TRUSTED_PROXY_HOPS` | How many proxies append to `X-Forwarded-For` (1–5). Without it, all clients share one rate-limit budget and forwarded hosts are ignored |
| `PRESIGN_CANONICAL_ORIGIN` | Your public origin, e.g. `https://presign.example.internal` |
| `PRESIGN_APPROVAL_SIGNING_KEY` | Only for the browser extension: see below |

Optional: AI explanations (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY` with `GEMINI_PAID_TIER=true`), operator alerts
(`PRESIGN_ALERT_WEBHOOK_URL`), the AI daily cap (`PRESIGN_AI_DAILY_LIMIT`). Check them with `GET /api/health`: it
reports which features are configured, never a value.

To switch services off one by one: `RUGCHECK_DISABLED=true`, `OTTERSEC_DISABLED=true`, and no AI keys.
`SOLANA_DISABLE_PUBLIC_FALLBACK=true` keeps reads off Solana's public endpoint, but it also turns `SOLANA_FALLBACK_RPC_URL`
off: with it, `HELIUS_API_KEY` is the only RPC. `GET /api/health` shows these as `rugcheck`, `verifiedBuilds`, `ai` and
`publicRpcFallback`. To switch everything off at once, use the profile in the next section.

`/private` works on your own instance too: its checks run in the browser, through an RPC address the user enters. The
rest of the site uses the RPC configured above.

## Your RPC and nothing else (`PRESIGN_ONLY_RPC_URL`)

For an organization whose transactions must not reach any other company. One setting names your Solana RPC, and the
Presign server then connects to that address only. A complete `presign.env`:

```bash
PRESIGN_ONLY_RPC_URL=https://rpc.example.internal
SOLANA_CLUSTER=mainnet
# openssl rand -base64 48
PRESIGN_SESSION_SECRET=…
PRESIGN_SINGLE_INSTANCE=true
PRESIGN_CANONICAL_ORIGIN=https://presign.example.internal
# The TLS proxy in front. Comments need a line of their own: Docker would read one after a value as part of it.
PRESIGN_TRUSTED_PROXY_HOPS=1
```

```bash
node scripts/ops/smoke.mjs https://presign.example.internal --profile self-hosted
```

The check confirms the setting, that your RPC answers through Presign, and the rest of this list. `GET /api/health`
reports `onlyRpc`: `OK`, `OFF` (not set) or `INVALID`.

- **The address:** `https://`, or `http://` inside your network. A key may be in its path or query. A user name and
  password in it, or one of Solana's public endpoints, is refused. A value that cannot be used stops every analysis; it
  never switches the other services back on. For a certificate from your own authority, set Node's `NODE_EXTRA_CA_CERTS`.
- **The RPC sees everything you check.** Run your own node, or choose a provider you have a contract with.
- **Off, even if their settings are filled in:** Helius, the public RPC, RugCheck, OtterSec, Claude, Gemini, operator
  alerts and the shared store. Read errors from the container's log instead of alerts. Without the shared store, run
  exactly one container.
- **Fewer checks:** a token you would receive and a program upgrade are reported as PARTIAL, because RugCheck and
  OtterSec were not asked. Automation then gets `require_human_review`. If your RPC has no token names (DAS), that is
  reported too. Explanations are the built-in ones, without AI.
- **In the browser:** the pages may contact only your server. `/private` is the exception: there the user enters an RPC.
- **Not covered:** building the image downloads the base image, npm packages and fonts. Watchtower is a separate process
  that sends alerts where you tell it to. A user's wallet has its own connections.
- **Also close the firewall:** allow this container only your RPC. The setting is enforced by Presign's code, the firewall
  by your network.

`scripts/e2e/own-rpc-only.mjs` runs in CI: a production server with every outside service configured and this setting on,
with every outside connection refused and recorded. The record must be empty.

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
