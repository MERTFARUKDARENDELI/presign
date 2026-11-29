import "server-only";
import { VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { isAppError } from "@/lib/api/errors";
import { logger } from "@/lib/api/logger";
import { rpcCall, RpcRequestError } from "./client";

export interface SendResult {
  signature: string;
  status: "confirmed" | "failed" | "unconfirmed";
  error: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Time budget of one relay, inside the routes' maxDuration (60 s) with room for the checks before it (audit
 * 2026-10-18, OPS-006: 20 s × 2 tries × 2 providers for the send, then 25 polls with their own retries, could outlast
 * the function — the user saw an error while the transaction may have landed, and the approval was already spent).
 */
export const SEND_BUDGET = { totalMs: 45_000, sendTimeoutMs: 12_000, statusTimeoutMs: 4_000, pollEveryMs: 1_500, maxPolls: 20 } as const;

/** The transaction's id: its first signature, read from the signed bytes. Null when they do not parse. */
export function signatureOf(signedBase64: string): string | null {
  try {
    const sig = VersionedTransaction.deserialize(Uint8Array.from(atob(signedBase64), (c) => c.charCodeAt(0))).signatures[0];
    return sig && sig.some((b) => b !== 0) ? bs58.encode(sig) : null;
  } catch {
    return null;
  }
}

/** A send that failed without an answer from the network (timeout, outage): the transaction may still have landed. */
function maybeSent(error: unknown): boolean {
  if (error instanceof RpcRequestError) return error.retryable;
  return isAppError(error) && error.code === "RPC_ERROR" && (error.details as { rpcCode?: unknown } | undefined)?.rpcCode === undefined;
}

/**
 * Relays ALREADY-SIGNED transaction bytes and polls for confirmation, within SEND_BUDGET.
 * Preflight (a fresh simulation by the RPC) stays enabled. The server never signs; callers must verify
 * signatures/intent before calling this. An RPC rejection (preflight failure) is thrown: nothing was sent. A send
 * the network did not answer, or a confirmation that did not come in time, is "unconfirmed" with the transaction's
 * signature, so the caller can look it up instead of signing again.
 */
export async function sendSignedAndConfirm(signedBase64: string): Promise<SendResult> {
  const start = Date.now();
  const known = signatureOf(signedBase64);
  let signature: string;
  try {
    const sent = await rpcCall<string>(
      "sendTransaction",
      [signedBase64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }],
      { timeoutMs: SEND_BUDGET.sendTimeoutMs, retries: 0 },
    );
    signature = sent.result;
  } catch (error) {
    if (known && maybeSent(error)) {
      logger.warn("tx.send_unanswered", { stage: "send" });
      return { signature: known, status: "unconfirmed", error: "The network did not answer in time: the transaction may or may not have been sent. Check its status before signing again." };
    }
    throw error;
  }

  for (let i = 0; i < SEND_BUDGET.maxPolls && Date.now() - start < SEND_BUDGET.totalMs; i++) {
    await sleep(SEND_BUDGET.pollEveryMs);
    try {
      const st = await rpcCall<{ value: Array<{ err: unknown; confirmationStatus?: string } | null> }>("getSignatureStatuses", [[signature]], { timeoutMs: SEND_BUDGET.statusTimeoutMs, retries: 0 });
      const s = st.result.value[0];
      if (s?.err) return { signature, status: "failed", error: JSON.stringify(s.err).slice(0, 200) };
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
        return { signature, status: "confirmed", error: null };
      }
    } catch {
      // transient — keep polling
    }
  }
  return { signature, status: "unconfirmed", error: null };
}

/** Status of a relayed transaction, for a client whose relay came back "unconfirmed". Read-only. */
export async function signatureStatus(signature: string): Promise<{ signature: string; status: "confirmed" | "failed" | "pending" | "not_found"; error: string | null }> {
  const st = await rpcCall<{ value: Array<{ err: unknown; confirmationStatus?: string } | null> }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], { timeoutMs: 8_000 });
  const s = st.result.value[0];
  if (!s) return { signature, status: "not_found", error: null };
  if (s.err) return { signature, status: "failed", error: JSON.stringify(s.err).slice(0, 200) };
  return { signature, status: s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized" ? "confirmed" : "pending", error: null };
}
