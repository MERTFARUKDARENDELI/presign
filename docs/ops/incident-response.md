# Incident response for Presign itself

For incidents in Presign's own infrastructure, code or accounts. A vulnerability report from outside starts at
[SECURITY.md](../../SECURITY.md) and joins this procedure at step 1.

## Roles

With two founders: one **incident lead** (decides, keeps the timeline) and one **operator** (executes the steps).
Whoever notices first is the incident lead until they hand over.

## Severity

| Level | Examples | Response |
|---|---|---|
| SEV-1 | Approvals that should be refused can be obtained; a deploy or account was compromised; a secret is public; a verdict is wrong in a way that hides a drain or a takeover | Now, both founders, until contained |
| SEV-2 | A check is skipped or degraded without being reported (e.g. analysis shown as complete when it was partial); Watchtower silently stopped | The same day |
| SEV-3 | A false positive, a broken page, an alert delivered late | Normal work, with a test |

## 1. First 15 minutes

1. **Determine the impact before changing anything** (what is affected, since when, which users). Write the
   timeline as you go, in UTC.
2. Preserve evidence: do not wipe a suspect device; export Vercel and Railway logs; note the deployment ids and
   commit hashes in production.
3. Choose containment from the table below.

## 2. Containment by scenario

| Scenario | Containment |
|---|---|
| Production serves code that is not ours (Vercel, GitHub or registrar account compromised) | Promote the last known-good deployment (Vercel → Deployments → Promote, or Instant Rollback). If the account itself is not under control, take the site down (remove the production domain). With the review server down, the extension refuses the requests it cannot review: users are blocked, not exposed. A hijacked domain or DNS record alone cannot approve anything for extension users (approval confirmations must be signed with the pinned key, plan A2-04); a compromised Vercel account can read that key, so rotate it as a leak (`docs/ops/secrets.md`). Then recover the account (`docs/ops/device-policy.md`) |
| A secret leaked (log, screenshot, commit, chat) | Rotate it now (`docs/ops/secrets.md`); for `PRESIGN_SESSION_SECRET`, no `_PREVIOUS` window, so every session ends; for `PRESIGN_APPROVAL_SIGNING_KEY`, switch the server's key and release an extension that no longer pins the leaked one |
| A developer device or GitHub account compromised | Revoke the account's sessions, tokens and SSH keys; review commits, pull requests, workflow runs and deployments since the earliest suspect time; rotate every secret that device could see |
| A bug lets a request reach a wallet without review, or approves other bytes | Ship the fix through the normal pull request (CI must pass). If a fix needs more than hours, take the review server down: the extension then fails closed |
| A wrong verdict (missing a drain or takeover) | Add the failing case as a regression test first, then fix; say on the status channel which verdicts may have been wrong and since when |
| Watchtower bot token leaked | BotFather `/revoke`; set the new token on Railway; tell watching groups that alerts paused |
| Presign Guard (devnet) misbehaves | Devnet only and unaudited: stop recommending it, record the case in `guard/DESIGN.md`; any upgrade is the upgrade authority's signed decision |

## 3. Communication

- Users get facts: what happened, what is affected, what they should do, and what is not yet known. No guesses
  about the cause.
- Channels: the X account, the Watchtower Telegram groups, and the status page once it exists (plan A3-13).
- A reporter from outside is updated privately and credited unless they prefer not to be.

## 4. After the incident (within 5 days)

A short post-mortem in `docs/incidents/` (public once users are safe): timeline, impact, root cause, what detected
it and what should have, and the changes made, each with a test or a check. No blame.

## Remote "kill switch" for the extension

Not built yet, on purpose. A switch the server can flip is one an attacker who takes the server can flip too. The
signed approvals of plan A2-04 exist now, but their key lives on the server (an environment variable, later a KMS),
so it cannot be the switch's key: a pause message will need its own key, held offline and pinned in the extension
the same way. Until then, the safe direction above applies: taking the review server down, or removing the approval
key from it, makes the extension refuse what it cannot review.

## Drill

Once a quarter, run the first scenario on the devnet project: promote an old deployment, roll back, and time it.
