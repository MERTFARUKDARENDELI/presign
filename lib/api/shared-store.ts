import "server-only";
import { onlyRpcMode } from "@/lib/outbound";

/**
 * State shared by every server instance: Upstash Redis over its REST API (what
 * Vercel KV uses). Configure UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN
 * (or Vercel's KV_REST_API_URL and KV_REST_API_TOKEN).
 * Rate limits fall back to each instance's memory without it. Single use
 * (lib/presign/replay.ts) does so only in development or on a deployment that
 * declares one instance (PRESIGN_SINGLE_INSTANCE=true): see `singleUseMode`.
 */

interface StoreConfig {
  url: string;
  token: string;
}

export function sharedStoreConfig(): StoreConfig | null {
  if (onlyRpcMode()) return null;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token || !url.startsWith("https://")) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

/**
 * Where single use (nonces, approvals, submissions) is held:
 * - "shared": in the shared store, so it holds across every instance;
 * - "memory": in this process, outside production, or when the deployment declares that it runs exactly one server
 *   process (PRESIGN_SINGLE_INSTANCE=true: self-hosted, the local end-to-end test; never on Vercel);
 * - "refused": production without a store and without that declaration. Another instance could accept the same
 *   approval or submission again, so single-use claims are refused (plan A1-10), as with an unreachable store.
 */
export function singleUseMode(): "shared" | "memory" | "refused" {
  if (sharedStoreConfig()) return "shared";
  if (process.env.NODE_ENV !== "production" || process.env.PRESIGN_SINGLE_INSTANCE === "true") return "memory";
  return "refused";
}

/**
 * A store that hangs must not hold every request (audit 2026-10-18, OPS-001: each one waited 1.5 s, with no breaker).
 * A short timeout, and after FAILURES_TO_OPEN failures in a row the store is skipped for OPEN_MS: callers get an
 * immediate failure and apply their own policy (rate limits fall back to memory; single-use claims refuse).
 */
const TIMEOUT_MS = 400;
const FAILURES_TO_OPEN = 3;
const OPEN_MS = 30_000;

let failures = 0;
let openUntil = 0;
let lastOk: boolean | null = null;

function recordFailure(now: number) {
  lastOk = false;
  if (++failures >= FAILURES_TO_OPEN) openUntil = now + OPEN_MS;
}

/** For /api/health: configured or not, and whether the last call reached it (null before any call). Never a URL or token. */
export function sharedStoreStatus(now: number = Date.now()): { configured: boolean; reachable: boolean | null; circuitOpen: boolean } {
  return { configured: sharedStoreConfig() !== null, reachable: lastOk, circuitOpen: now < openUntil };
}

export function resetSharedStoreCircuit(): void {
  failures = 0;
  openUntil = 0;
  lastOk = null;
}

async function send(path: string, body: unknown, now: number = Date.now()): Promise<unknown> {
  const c = sharedStoreConfig();
  if (!c) throw new Error("shared store not configured");
  if (now < openUntil) throw new Error("shared store circuit open");
  try {
    const res = await fetch(`${c.url}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`shared store HTTP ${res.status}`);
    const out = await res.json();
    failures = 0;
    lastOk = true;
    return out;
  } catch (error) {
    recordFailure(now);
    throw error;
  }
}

/** SET key 1 NX PX ttl — true when this call claimed the key, false when it was already taken. */
export async function claimOnce(key: string, ttlMs: number): Promise<boolean> {
  const out = (await send("", ["SET", key, "1", "NX", "PX", String(Math.max(1, Math.ceil(ttlMs)))])) as { result?: unknown; error?: unknown };
  if (out?.error) throw new Error("shared store error");
  return out?.result === "OK";
}

/** SET key value PX ttl: stores (or replaces) a short-lived value. */
export async function putValue(key: string, value: string, ttlMs: number): Promise<void> {
  const out = (await send("", ["SET", key, value, "PX", String(Math.max(1, Math.ceil(ttlMs)))])) as { result?: unknown; error?: unknown };
  if (out?.error || out?.result !== "OK") throw new Error("shared store error");
}

/** GET key: the stored value, or null when there is none (expired or never set). */
export async function getValue(key: string): Promise<string | null> {
  const out = (await send("", ["GET", key])) as { result?: unknown; error?: unknown };
  if (out?.error) throw new Error("shared store error");
  return typeof out?.result === "string" ? out.result : null;
}

/** One hit in the current fixed window: INCR, expiring with the window. */
export async function countHit(key: string, windowMs: number, now: number = Date.now()): Promise<{ count: number; resetMs: number }> {
  const window = Math.floor(now / windowMs);
  const k = `${key}:${window}`;
  const out = (await send("/pipeline", [["INCR", k], ["PEXPIRE", k, String(windowMs)]])) as Array<{ result?: unknown }>;
  const count = Number(Array.isArray(out) ? out[0]?.result : NaN);
  if (!Number.isFinite(count)) throw new Error("shared store error");
  return { count, resetMs: (window + 1) * windowMs - now };
}
