# Environments and promotion (plan A3-01)

Each environment is its own Vercel project with its own secrets. Nothing a staging or preview deployment holds can sign,
seal or spend anything for production. `/api/health` reports `environment` (and `cluster` for the network), and every
operator alert names the environment it came from (`Presign ERROR (staging): …`).

| Environment | Vercel project | Deploys from | Network | `environment` in `/api/health` |
|---|---|---|---|---|
| Production, mainnet | `presign-app` | `main` | mainnet (`cluster: mainnet-beta`) | `production` |
| Production, devnet | `presign-devnet` | `main` | devnet | `devnet` (derived from `SOLANA_CLUSTER`, nothing to set) |
| Staging | `presign-staging` (to be created) | `staging` | devnet | `staging` (`PRESIGN_ENVIRONMENT=staging`) |
| Preview | each project's previews | any branch or pull request | that project's | `preview` |
| Development | none (`npm run dev`, tests) | the working tree | `.env.local` | `development` |

Every deployment built for production behaves as production, previews and staging included: missing secrets make
features refuse (fail closed); `environment` is for reporting and never relaxes a check.

Search engines may list the mainnet production site only. Everywhere else each page carries `X-Robots-Tag: noindex`
(`proxy.ts`) and `/sitemap.xml` is empty. `/robots.txt` blocks nothing, because a crawler has to read a page to see its
`noindex`. The post-deploy check fails when a site has it the wrong way round.

## Secrets per environment

Production values are marked **Production only** in Vercel and are never copied to staging or preview
(`docs/ops/secrets.md`). Staging gets its own:

- `PRESIGN_SESSION_SECRET`: its own value. Tokens sealed by one environment do not open in another.
- `PRESIGN_APPROVAL_SIGNING_KEY`: its own key (`scripts/ops/approval-key.mjs`). No production extension build pins
  it, so staging can never approve for a production extension.
- Shared store (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`): its own database. Single-use state and rate
  limits must not be shared with production.
- `HELIUS_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`: their own keys with their own, lower budgets
  (`docs/internal/ops/provider-budgets.md`).
- `PRESIGN_ALERT_WEBHOOK_URL`: a separate channel, or the same one (alerts are labelled).

Preview deployments should hold no production secret. Without them, Secure Connect, the pre-sign review and approvals
refuse there, and reviewing a preview means reading it, not signing with it. **Not the case yet:** on 2026-10-10
`PRESIGN_SESSION_SECRET` was set for Production *and* Preview on both projects (`PROJECT_STATUS.md`). Give Preview its
own value, or none (`docs/ops/manual-follow-up.md` item 15).

KMS keys (plan A2-04, later) follow the same rule: one key per environment, production's held apart.

## Promotion: staging, then production

1. A pull request passes CI (typecheck, lint, tests, builds, dependency gate, Guard, extension e2e).
2. It is merged into `staging`. The staging project deploys it.
3. On staging: `GET /api/health` shows `environment: "staging"` and the expected statuses. `/`, `/verify`,
   `/transaction`, `/case/drift`, `/docs`, `/dashboard` and `/demo` load. One review runs end to end on devnet.
4. A pull request from `staging` to `main` is reviewed and merged by a founder. Production deploys.
5. On production: the same health and page checks, run automatically by `.github/workflows/post-deploy.yml`
   (`scripts/ops/smoke.mjs`, plan A3-14) as soon as Vercel reports the deployment. It waits until the domain serves the
   new commit, then fails, and notifies, if the configuration or a page is broken. If anything is wrong, use Instant
   Rollback to the previous deployment (`docs/ops/incident-response.md`) and fix through the same flow.

Vercel can also build a production deployment without moving the domain to it, then promote that same build after
the checks. If the project enables that, step 4's checks run on the unpromoted deployment first.

The browser extension trusts only the origins built into it. A staging origin needs an extension build that allows it
and pins staging's key (with plan A2-05). Until then, staging is checked without the extension.
