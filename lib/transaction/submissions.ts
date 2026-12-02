import "server-only";
import { logger } from "@/lib/api/logger";
import { getValue, putValue, singleUseMode } from "@/lib/api/shared-store";
import { sha256Hex } from "@/lib/presign/tokens";
import type { SendResult } from "@/lib/solana/send";

/**
 * Idempotent relays (plan A3-11). The key is the SHA-256 of the exact signed transaction bytes, so one signed
 * transaction can only ever be one submission, and a client cannot pick a key that matches someone else's. After a
 * relay, its result (the transaction's signature and status, both public once sent) is kept for RESULT_TTL_MS. The
 * same signed bytes submitted again, for instance by a client that lost the first response, get that result back
 * instead of a refusal, and nothing is relayed twice. Any other transaction never matches, and its token is checked
 * as before.
 *
 * Held where single use is held (lib/presign/replay.ts): the shared store, or this instance's memory in development
 * or on a declared single instance. A store that does not answer only costs the convenience: the request then goes
 * through the normal checks, which refuse a spent token.
 */
export const RESULT_TTL_MS = 10 * 60_000;
const MAX_LOCAL = 5_000;
const local = new Map<string, { value: string; expiresAt: number }>();

export type SubmissionKind = "tx" | "cleanup";

function keyOf(kind: SubmissionKind, signedBase64: string): string | null {
  const bytes = Buffer.from(signedBase64, "base64");
  return bytes.length ? `presign:submitted:${kind}:${sha256Hex(new Uint8Array(bytes))}` : null;
}

function isSendResult(v: unknown): v is SendResult {
  const r = v as SendResult;
  return !!r && typeof r.signature === "string" && (r.status === "confirmed" || r.status === "failed" || r.status === "unconfirmed") && (r.error === null || typeof r.error === "string");
}

/** The result of an earlier relay of exactly these signed bytes, or null. */
export async function previousSubmission(kind: SubmissionKind, signedBase64: string, now: number = Date.now()): Promise<SendResult | null> {
  const key = keyOf(kind, signedBase64);
  if (!key) return null;
  let raw: string | null = null;
  const mode = singleUseMode();
  if (mode === "shared") {
    try {
      raw = await getValue(key);
    } catch {
      logger.warn("shared_store.unavailable", { use: "submission-result" });
      return null;
    }
  } else if (mode === "memory") {
    const hit = local.get(key);
    raw = hit && hit.expiresAt > now ? hit.value : null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSendResult(parsed) ? { signature: parsed.signature, status: parsed.status, error: parsed.error } : null;
  } catch {
    return null;
  }
}

/** Keeps the result of a relay of these signed bytes, so a resubmission of the same bytes gets it back. */
export async function rememberSubmission(kind: SubmissionKind, signedBase64: string, result: SendResult, now: number = Date.now()): Promise<void> {
  const key = keyOf(kind, signedBase64);
  if (!key || !isSendResult(result)) return;
  const value = JSON.stringify({ signature: result.signature, status: result.status, error: result.error });
  const mode = singleUseMode();
  if (mode === "shared") {
    try {
      await putValue(key, value, RESULT_TTL_MS);
    } catch {
      logger.warn("shared_store.unavailable", { use: "submission-result" });
    }
  } else if (mode === "memory") {
    if (local.size >= MAX_LOCAL) for (const [k, v] of local) if (v.expiresAt <= now) local.delete(k);
    if (local.size < MAX_LOCAL) local.set(key, { value, expiresAt: now + RESULT_TTL_MS });
  }
}

export function resetSubmissionResults(): void {
  local.clear();
}
