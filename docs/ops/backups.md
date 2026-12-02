# Backups

## Watchtower (SQLite on a Railway volume)

Watchtower keeps subscriptions, baselines and the Telegram update offset in one SQLite file (`WATCH_DB`, for example
`/data/watchtower.db`). Nothing else holds the self-service subscriptions, so losing the file means every group has
to `/watch` again. Watchtower moves to Postgres in plan A9-01; until then:

**Back up** (safe while the service runs; uses SQLite's `VACUUM INTO` and checks the copy's integrity):

```bash
# in the service's shell (Railway: `railway ssh`, or the dashboard's shell for the service)
node watchtower/backup.ts                                   # → $WATCH_DB.backup-<UTC time>.db
node watchtower/backup.ts /data/watchtower.db /data/backups/watchtower-2026-12-01.db
```

It prints the row count per table and exits non-zero if the copy fails its integrity check. It never overwrites a
file. A copy on the same volume protects against a bad write, not against losing the volume: download it at least
once a week.

**Restore:**
1. Stop the service (Railway: remove the start command or scale to zero).
2. Copy the backup over the database file (`cp /data/backups/<file>.db /data/watchtower.db`).
3. Start the service and send `/list` in a watching group: the subscriptions are back.

**Drill:** once a month, back up, then restore the copy into a local run (`WATCH_DB=<copy> npm run watchtower --
--once`) and check that the targets are listed. Record the date.

## Web app

The web app stores no user data of its own yet: single use and rate limits live in the shared store with short
expiries, and nothing there needs a backup. When organizations, policies and audit logs move to Postgres (plan
A3-02), that database gets automatic backups with point-in-time recovery and a monthly restore drill.
