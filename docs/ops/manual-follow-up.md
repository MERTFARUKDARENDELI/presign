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
3. **Cluster value.** `SOLANA_CLUSTER` and `NEXT_PUBLIC_SOLANA_CLUSTER` must each be `mainnet`, `mainnet-beta` (the
   same cluster under its pre-2026-11-16 name), `devnet` or unset (= mainnet). Any other value now stops analysis
   instead of silently meaning mainnet. Nothing to change on the live projects: `mainnet-beta` keeps working.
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
10. **Presign Guard on devnet (SOL-010).** Version 1, which holds the demo guards, still has the old veto rule.
    The owner deployed version 2 under its own program id (`2NF84U8aK88vZDTCe1Pn2w1wNBBkgvdtCe3vbuynjw46`) on
    2026-12-27 and published its IDL. Waiting on the owner, each step separately: moving its upgrade authority to a
    multisig, moving authorities to new guards, and `NEXT_PUBLIC_GUARD_PROGRAM_ID` on the sites (`guard/DESIGN.md`, "Version 2").

    **Upgrade authority → 2 of 3 multisig** (`npm run guard:authority -- <step>`, rehearsed on a local validator with
    Squads v4 cloned from devnet; not run on devnet yet). Keep the three keys on different devices.
    1. Members 2 and 3, each on their own computer: `MEMBER_KEY=<file> … key`. Only the printed address is shared.
    2. Owner: `… create 2 <owner> <member 2> <member 3>`, then `… propose`.
    3. Members 2 and 3 read the proposal in Presign (`/verify` on the devnet site, multisig address and `#1`), then
       `MEMBER_KEY=<file> … approve <multisig> 1`.
    4. Owner: `… execute`, then `… status`. The vault signs the change itself (`SetAuthorityChecked`), so an address
       the multisig does not control cannot become the authority, and all three keys have signed before it moves.

    Afterwards an upgrade needs a buffer owned by the vault (`solana program set-buffer-authority`) and
    `… propose-upgrade <buffer>`, one more approval and `… execute`, both with the sha256 of the build
    that member checked. `approve` and `execute` decode the proposal and sign nothing but these two actions. An upgrade
    is refused while another proposal is open; close leftovers with `… reject <number>` (two members). Losing two of the three keys locks the program.
11. **Watchtower target network (WATCHTOWER-ENV-001).** Confirm which instance the public bot's `PRESIGN_API_URL`
    points to and say so in the bot's description.
12. **Releases (CI-006).** `npm run package:extension` builds `extension/release/presign-extension-<version>.zip` and
    `SHA256SUMS` locally. Publishing a tag or release is the owner's step.
13. **Stale branches and worktrees.** Remote branches `release/2026-10-10`, `tarik-arayuz-tasarimi`, local branches
    and 7 agent worktrees under `.claude/worktrees/` remain; nothing was deleted. Review and remove them deliberately.
14. **Approval signing keys (plan A2-04). Done 2026-12-04.** The extension accepts an approval only when Presign's
    confirmation is signed with a key pinned in its build for that origin; without one it refuses (fail closed).
    The owner ran, per project, `node scripts/ops/approval-key.mjs | vercel env add PRESIGN_APPROVAL_SIGNING_KEY
    production` (Sensitive, Production only; key ids `IdY8fe4CUDNfjvYv` presign-app, `o57lsLnaWbn7U8l8`
    presign-devnet), PR #26 pinned the public keys in `extension/src/lib/approval-keys.ts` (merge `b7d3a8d`), and
    on `cc309d9` both sites report `approvalSigning: "configured"` and the post-deploy run passed. Still open: the
    first real approval on production must return the pinned key id (A8-02). There is no Chrome Web Store release
    yet: users build the extension from `main`. The key must be generated by the owner, never in a session;
    procedure and rotation: `docs/ops/secrets.md`.
15. **Staging and preview environments (plan A3-01, `docs/ops/environments.md`).** Create the Vercel project
    `presign-staging` from this repository with Production Branch `staging`, and create a protected `staging` branch.
    On its Production environment set `PRESIGN_ENVIRONMENT=staging`, `SOLANA_CLUSTER=devnet` and its own secrets:
    session secret, approval key, shared store, Helius and AI keys with lower budgets. Check that `/api/health` reports
    `environment: "staging"`. On presign-app and presign-devnet, remove `PRESIGN_SESSION_SECRET` (and any other
    production secret) from **Preview**, or give Preview separate values. Then promote through staging as the document
    describes. Not done: needs Vercel admin access.
16. **Observability (plan A3-13, `docs/ops/observability.md`).** Enable Vercel Observability Plus on both projects so
    the Custom Metrics Presign now emits can be queried. Set up an external uptime monitor on both sites'
    `/api/health` (every minute, alerting the operator channel), and publish its status page. Decide on browser error
    tracking (Sentry through the Vercel Marketplace, after the privacy review). Not done: needs accounts and a budget.
17. **Post-deploy check and rollback (plan A3-14).** `.github/workflows/post-deploy.yml` runs once it is on `main`. After
    the first production deploy, check that its run checked the right domain: Vercel names the environments, and
    the workflow expects `Production – presign-app` / `– presign-devnet`. Then:
    - Drill once on the devnet project: deploy a build with a missing variable, see the check fail, roll back, time it.
    - Decide whether CI may roll back by itself. That needs a Vercel token with production rights stored in GitHub,
      which is why it is not done.
    - Railway (Watchtower): redeploy the previous deployment from its dashboard; there is no automatic check yet.
18. **Notification channels (plan A3-17).** Watchtower's Slack and Discord delivery has never been tested live: point
    `ALERT_WEBHOOK_URL` at a Slack test channel, then a Discord one, and check one alert arrives in each with no mention
    or link. In Telegram, the next critical alert has a "Seen" button: press it once and check the group sees who
    pressed it. E-mail delivery needs a provider account (a decision, with the privacy policy of stage A4).
    Per-signer notifications need the database (A3-02).
19. **Vercel plan (plan A3-19, a decision).** Check which plan the team running presign-app and presign-devnet is on.
    Vercel's Hobby plan is for personal, non-commercial use. Presign as a product (paid tiers, a company) needs
    Pro, and so do features this plan relies on: Observability Plus for the metrics of A3-13, longer log retention,
    team members. Upgrade before charging anyone (A3-15) and record the cost in `docs/internal/ops/provider-budgets.md`.
    Railway (Watchtower) and Upstash need the same check. Not done: needs the account owner.
20. **Legal texts (plans A4-03, A4-04).** Give `docs/legal/terms.md`, `privacy.md` and `kvkk-aydinlatma.md`, with
    `data-inventory.md` as their factual basis, to a lawyer once the company exists (A4-01). Fill in the [brackets].
    To publish one, set `status: final` in its front matter and run
    `UPDATE_LEGAL=1 npx vitest run tests/unit/legal.test.tsx`; its page then renders and the footer links it. The
    privacy policy URL is needed for the Chrome Web Store listing (A8-11).
