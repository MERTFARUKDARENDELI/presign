# Manual follow-up after the 2026-10-18/19 audit remediation

Settings and actions the code cannot do for itself. None of them was done as part of the remediation: they need the
owner's accounts (GitHub, Vercel, Railway, Upstash) or the owner's decision. Each item says why it matters.

## Before merging `fix/audit-remediation`

1. **Watchtower volume ownership (Railway).** `Dockerfile.watchtower` now runs as the image's `node` user (uid 1000)
   instead of root. Railway mounts volumes as root: if `WATCH_DB` lives on a root-owned volume (e.g. `/data`), make it
   writable by uid 1000 once, or set `RAILWAY_RUN_UID=0` for the service. Otherwise the new image cannot open its
   database. Railway rebuilds this image automatically from `main`.
2. **Shared store behaviour change.** With `UPSTASH_REDIS_REST_URL` / `KV_REST_API_URL` configured, an unreachable store
   now makes approvals and relays fail (503) instead of falling back to one instance's memory. Check
   `/api/health` → `sharedStore` after deploying.
3. **Cluster value.** `SOLANA_CLUSTER` and `NEXT_PUBLIC_SOLANA_CLUSTER` must each be `mainnet-beta`, `devnet` or unset
   (= mainnet-beta). Any other value now stops analysis instead of silently meaning mainnet.
4. **Extension and server together.** The extension now refuses testnet / localnet requests; the server now requires
   `application/json` and a same-host Origin on cookie-bound routes, a `cleanupToken` on `/api/cleanup/submit` and a
   signer-bound, single-use `preparedToken`. Deploy the server before (or with) a new extension build, and clients of
   `/api/cleanup/submit` must send the token `/api/cleanup/prepare` returns.

## Settings only the owner can change

5. **Old domain (OPS-005).** `solana-ai-defender.vercel.app` serves the app without redirecting. Either set
   `PRESIGN_CANONICAL_ORIGIN=https://presign-app.vercel.app` on that project/alias (the app then redirects there) or
   add a Vercel redirect. Not done: no Vercel access.
6. **Branch protection and deploy gate (CI-003).** Protect `main` (required status checks: `web`, `audit`, `guard`,
   `extension-e2e`; no direct pushes) and make deployments wait for CI — e.g. Vercel "Ignored Build Step" or
   deploying from a GitHub Actions job after the checks pass. Today a red CI does not stop a Vercel or Railway deploy.
   Not done: no GitHub/Vercel admin access.
7. **Service token for Watchtower (OPS-004).** Set the same random `PRESIGN_SERVICE_TOKEN` (≥ 32 characters) on the
   Presign deployment Watchtower calls and on the Watchtower service, so its polling gets its own budget.
8. **AI cost cap.** `PRESIGN_AI_DAILY_LIMIT` (default 2000 AI requests per day, all clients together).
9. **Security contact (CI-006).** Since 2026-11-30 (plan A1-15) `SECURITY.md` and
   `public/.well-known/security.txt` point to GitHub's private vulnerability reporting instead of an e-mail address.
   **Enable it before this ships** (repository Settings → Code security → Private vulnerability reporting, or
   `gh api -X PUT repos/MERTFARUKDARENDELI/presign/private-vulnerability-reporting`), otherwise the link leads nowhere.
   Confirm or change the stated response times (3 business days to acknowledge, 10 to a first assessment), and
   renew `Expires` in security.txt every year.
10. **Presign Guard on devnet (SOL-010).** The deployed program still has the old veto rule. Upgrading it is a devnet
    transaction signed by the upgrade authority — the owner's decision; nothing was deployed.
11. **Watchtower target network (WATCHTOWER-ENV-001).** Confirm which instance the public bot's `PRESIGN_API_URL`
    points to and say so in the bot's description.
12. **Releases (CI-006).** `npm run package:extension` builds `extension/release/presign-extension-<version>.zip` and
    `SHA256SUMS` locally. Publishing a tag or release is the owner's step.
13. **Stale branches and worktrees.** Remote branches `release/2026-10-10`, `tarik-arayuz-tasarimi`, local branches
    and 7 agent worktrees under `.claude/worktrees/` remain; nothing was deleted. Review and remove them deliberately.
