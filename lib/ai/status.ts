import "server-only";
import { logger } from "@/lib/api/logger";
import { configuredKey, createAnthropicClient, isAuthError } from "./client";

export { isAuthError };

/**
 * AI readiness without probing the provider on health polls. The health
 * endpoint must not call Anthropic (cost, latency, rate limits), so readiness is
 * derived from configuration plus the outcome of the last REAL provider call in
 * this server process (an agent call, or an explicit on-demand diagnostic):
 *   NOT_CONFIGURED — no key
 *   INVALID_KEY    — key malformed, or the provider rejected it (401/403)
 *   CONFIGURED     — key present, not yet exercised (unverified — NOT "ready")
 *   READY          — the last provider call succeeded
 *   UNAVAILABLE    — the last provider call failed for another reason (network, 429, 5xx)
 * An INVALID_KEY verdict sticks until restart (keys only change with the env),
 * so a rejected key is not re-sent to the provider on every chat message.
 * Nothing here ever exposes or logs the key itself.
 */
export type AiStatus = "NOT_CONFIGURED" | "CONFIGURED" | "READY" | "INVALID_KEY" | "UNAVAILABLE";

type Outcome = "READY" | "INVALID_KEY" | "UNAVAILABLE";

interface AiStatusState {
  lastOutcome: Outcome | null;
  diagnostic: { at: number; status: AiStatus } | null;
  inFlight: Promise<AiStatus> | null;
}

// Kept on globalThis so every route bundle in this process shares one verdict.
const STATE_KEY = Symbol.for("presign.ai-status");
function state(): AiStatusState {
  const g = globalThis as unknown as Record<symbol, AiStatusState | undefined>;
  return (g[STATE_KEY] ??= { lastOutcome: null, diagnostic: null, inFlight: null });
}

/** Anthropic API keys always start with "sk-ant-"; anything else cannot authenticate. */
function hasPlausibleKeyFormat(key: string): boolean {
  return key.startsWith("sk-ant-") && key.length >= 20 && !/\s/.test(key);
}

export function getAiStatus(): AiStatus {
  const key = configuredKey();
  if (!key) return "NOT_CONFIGURED";
  if (!hasPlausibleKeyFormat(key)) return "INVALID_KEY";
  return state().lastOutcome ?? "CONFIGURED";
}

/** Only READY means a real provider call succeeded; CONFIGURED is unverified. */
export function isAiVerified(status: AiStatus): boolean {
  return status === "READY";
}

export function recordAiSuccess(): void {
  state().lastOutcome = "READY";
}

/**
 * A rejected key is INVALID_KEY; a provider outage (network, timeout, 429, 5xx) is UNAVAILABLE. A 4xx about the request
 * itself (400, 404, 413, 422 …) says nothing about the provider: it leaves the status as it was, so one client's bad
 * request cannot mark AI unavailable for everyone (audit 2026-10-18, AI-005).
 */
export function recordAiFailure(error: unknown): void {
  if (isAuthError(error)) {
    state().lastOutcome = "INVALID_KEY";
    return;
  }
  const status = (error as { status?: unknown } | null)?.status;
  // An exhausted credit balance also comes back as a 400, but it stops every request: that one is provider-wide.
  const billing = /credit balance|billing/i.test(error instanceof Error ? error.message : "");
  if (!billing && typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429) return;
  state().lastOutcome = "UNAVAILABLE";
}

export const AI_DIAGNOSTIC_TTL_MS = 10 * 60_000;
const DIAGNOSTIC_TIMEOUT_MS = 8_000;

export interface AiDiagnostic {
  status: AiStatus;
  /** ISO time of the provider check; null when no network call was needed (no key / known-invalid key). */
  checkedAt: string | null;
  cached: boolean;
}

/**
 * On-demand key check — never called by /api/health. Uses the provider's
 * model-list endpoint, which authenticates the key without generating tokens.
 * Results are cached for AI_DIAGNOSTIC_TTL_MS and concurrent calls share one
 * request; a missing or already-rejected key never goes over the network.
 */
export async function diagnoseAi(now: number = Date.now()): Promise<AiDiagnostic> {
  const s = state();
  const current = getAiStatus();
  if (current === "NOT_CONFIGURED" || current === "INVALID_KEY") {
    return { status: current, checkedAt: s.diagnostic ? new Date(s.diagnostic.at).toISOString() : null, cached: true };
  }
  if (s.diagnostic && now - s.diagnostic.at < AI_DIAGNOSTIC_TTL_MS) {
    return { status: getAiStatus(), checkedAt: new Date(s.diagnostic.at).toISOString(), cached: true };
  }
  s.inFlight ??= probeProvider()
    .then((status) => {
      s.diagnostic = { at: now, status };
      return status;
    })
    .finally(() => {
      s.inFlight = null;
    });
  await s.inFlight;
  return { status: getAiStatus(), checkedAt: new Date(now).toISOString(), cached: false };
}

async function probeProvider(): Promise<AiStatus> {
  const key = configuredKey();
  if (!key) return "NOT_CONFIGURED";
  const s = state();
  try {
    // The response body is never logged; only the outcome matters.
    await createAnthropicClient(key, { timeoutMs: DIAGNOSTIC_TIMEOUT_MS, maxRetries: 0 }).models.list({ limit: 1 });
    s.lastOutcome = "READY";
  } catch (error) {
    s.lastOutcome = isAuthError(error) ? "INVALID_KEY" : "UNAVAILABLE";
  }
  logger.info("ai.diagnostic", { outcome: s.lastOutcome });
  return s.lastOutcome;
}

/** Test seam: resets the in-process outcome and diagnostic cache. */
export function resetAiStatus(): void {
  const s = state();
  s.lastOutcome = null;
  s.diagnostic = null;
  s.inFlight = null;
}
