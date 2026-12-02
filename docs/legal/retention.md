---
status: draft
updated: 2026-12-02
---

# Retention and deletion (plan A4-06)

How long each kind of data is kept and what deletes it. The facts are in `docs/legal/data-inventory.md`; this file
says how deletion happens. Items in [brackets] are provider settings the owner confirms.

| Data | Kept | Deleted by | Automatic |
|---|---|---|---|
| Review, approval and cleanup tokens | 2–5 minutes | Expiry (sealed with an expiry time; nothing stored) | Yes |
| Single-use markers (nonces, approvals, submissions) | Until the token they mark expires | The shared store's TTL (`claimOnce`), or process memory in development | Yes |
| Relay results for a resubmission | 10 minutes | The shared store's TTL (`lib/transaction/submissions.ts`) | Yes |
| Rate-limit counters (with IP addresses) | 1 minute (1 hour on one route) | The shared store's TTL | Yes |
| Session and wallet cookies | 12 hours | `Max-Age` in the browser. Disconnecting (`DELETE /api/presign/session`) clears the wallet cookie at once; the session cookie expires on its own | Yes |
| Hosting logs | [Vercel / Railway plan retention] | The provider | Yes, per plan |
| AI provider copies of explained findings | [per provider terms and our settings] | The provider | [confirm] |
| Watchtower subscriptions (chat id, watched addresses) | Until removed | `/unwatch <address>`; **`/forget`** removes everything the chat watches | On request |
| Watchtower proposal states for a target | While any chat watches the target | Deleted with the target's last subscription (`/unwatch` or `/forget`; `WatchStore.pruneUnwatched`) | Yes |
| Watchtower backups | [backup retention: `docs/ops/backups.md`] | Rotation of backup files | [set] |
| Extension settings and its last 50 decisions | In the user's browser | The user, by removing the extension or clearing its storage | — |
| Future data (stage A3: accounts, audit log, API keys, usage) | Set when the database lands (ADR-004) | Per-table policy; the audit log is append-only and kept [N years] for its purpose | Not yet built |

## Requests to delete

A person can ask for deletion at [e-mail address] (privacy policy, section 7). Data under our control is deleted
within [30 days]. In Watchtower, a chat can delete its own data with `/forget`; in a group only an administrator can.
Public blockchain data cannot be deleted by anyone.
