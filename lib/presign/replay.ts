import "server-only";
import { AppError } from "@/lib/api/errors";
import { logger } from "@/lib/api/logger";
import { claimOnce, singleUseMode } from "@/lib/api/shared-store";

/**
 * Single-use registry for nonces, approvals and submissions.
 *
 * With a shared store configured (lib/api/shared-store.ts) a key is claimed
 * there, so single use holds across every server instance. Without one it is
 * held in this instance's memory only in development or on a deployment that
 * declares a single instance; production otherwise refuses (`singleUseMode`).
 * Every token is also bound to the session, the wallet and a short expiry.
 *
 * Under pressure nothing live is ever dropped: expired entries are swept, and
 * if the registry is still full new work is refused (spent tokens stay spent).
 */

const used = new Map<string, number>();
const MAX_ENTRIES = 50_000;

function sweep(now: number) {
  if (used.size < MAX_ENTRIES) return;
  for (const [k, exp] of used) if (exp < now) used.delete(k);
}

function consumeLocally(key: string, expiresAt: number, now: number): boolean {
  sweep(now);
  const prev = used.get(key);
  if (prev !== undefined && prev >= now) return false;
  if (used.size >= MAX_ENTRIES) throw new AppError("RATE_LIMITED", "Too many security reviews are open on this server right now. Please retry in a minute.");
  used.set(key, Math.max(expiresAt, now + 1_000));
  return true;
}

/**
 * Marks `id` as used until `expiresAt`. Resolves false when it was already used (replay).
 *
 * With a shared store configured but not answering, the claim is refused (503), not taken in this instance's memory:
 * another instance would accept the same approval or submission again (audit 2026-10-18, OPS-001). The cost is
 * availability (approvals and relays stop until the store answers), which a security review must prefer. Production
 * without a store is refused for the same reason (plan A1-10), unless the deployment declares a single instance;
 * /api/health reports the mode as `singleUse`.
 */
export async function consumeOnce(scope: string, id: string, expiresAt: number, now: number = Date.now()): Promise<boolean> {
  const key = `${scope}:${id}`;
  const mode = singleUseMode();
  if (mode === "shared") {
    try {
      return await claimOnce(`presign:once:${key}`, Math.max(expiresAt, now + 1_000) - now);
    } catch {
      logger.warn("shared_store.unavailable", { use: "single-use" });
      throw new AppError("NOT_CONFIGURED", "Presign cannot confirm single use right now (shared store unavailable). Nothing was approved or sent; retry in a minute.", { reason: "SHARED_STORE_UNAVAILABLE" });
    }
  }
  if (mode === "refused") {
    logger.warn("shared_store.not_configured", { use: "single-use" });
    throw new AppError("NOT_CONFIGURED", "Presign cannot guarantee single use on this deployment (no shared store configured). Nothing was approved or sent.", { reason: "SHARED_STORE_NOT_CONFIGURED" });
  }
  return consumeLocally(key, expiresAt, now);
}

export function resetReplayRegistry(): void {
  used.clear();
}
