import "server-only";
import { AppError } from "@/lib/api/errors";
import { consumeOnce } from "@/lib/presign/replay";
import { canonicalJson, openToken, sealToken, sha256Hex } from "@/lib/presign/tokens";
import type { CleanupIntent } from "./intent";

/**
 * Server-side binding between /api/cleanup/prepare and /api/cleanup/submit. Only a cleanup Presign prepared and
 * found signable (eligibility, simulation, expected effects and fee all passed) gets a sealed token; submit relays a
 * signed transaction only with that token, for that exact message and intent, once. Before this, `canSign` was
 * enforced only in the browser and the relay accepted any self-consistent cleanup (audit 2026-10-18, API-002).
 */

export const CLEANUP_TOKEN_TTL_MS = 5 * 60_000;

interface SealedCleanup {
  /** Message hash of the prepared, unsigned transaction. */
  mh: string;
  /** sha256 of the canonical intent shown to the user. */
  ih: string;
  /** Owner (fee payer and signer). */
  o: string;
}

export const intentHash = (intent: CleanupIntent): string => sha256Hex(canonicalJson(intent));

export function sealCleanupToken(messageHash: string, intent: CleanupIntent, now: number = Date.now()): string {
  return sealToken<SealedCleanup>("cleanup", { mh: messageHash, ih: intentHash(intent), o: intent.owner }, CLEANUP_TOKEN_TTL_MS, now);
}

const block = (reason: string, message: string) => new AppError("SECURITY_BLOCK", message, { reason });

/** Checks the token against the signed message's expected hash and the submitted intent. Returns what single use needs. */
export function openCleanupToken(token: string | undefined, expectedMessageHash: string, intent: CleanupIntent, now: number = Date.now()): { messageHash: string; exp: number } {
  if (!token) throw block("NOT_BOUND", "Presign relays only a cleanup it prepared and found signable (cleanupToken). It was not submitted.");
  const opened = openToken<SealedCleanup>("cleanup", token, now);
  if (!opened.ok) throw block(opened.reason === "EXPIRED" ? "REQUEST_EXPIRED" : "REQUEST_INVALID", opened.reason === "EXPIRED" ? "The prepared cleanup expired. Prepare it again; it was not submitted." : "The cleanup token is invalid. It was not submitted.");
  if (opened.data.mh !== expectedMessageHash) throw block("PAYLOAD_MISMATCH", "The transaction differs from the cleanup Presign prepared. It was not submitted.");
  if (opened.data.o !== intent.owner || opened.data.ih !== intentHash(intent)) throw block("INTENT_MISMATCH", "The cleanup differs from the one Presign prepared. It was not submitted.");
  return { messageHash: opened.data.mh, exp: opened.exp };
}

/** Spends the token right before relaying; a second submission of the same prepared cleanup is refused. */
export async function consumeCleanupToken(opened: { messageHash: string; exp: number }, now: number = Date.now()): Promise<void> {
  if (!(await consumeOnce("cleanup", opened.messageHash, opened.exp, now))) throw block("REQUEST_REPLAYED", "This prepared cleanup was already submitted. Prepare it again to retry.");
}
