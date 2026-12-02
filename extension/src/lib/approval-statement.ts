/**
 * The exact text Presign's server signs when it confirms an approval for the browser extension, and the extension
 * checks against a public key pinned in its build (plan A2-04). Shared by both sides; no imports, no I/O.
 *
 * Without the signature, the extension's only proof was that the answer came over HTTPS from an allowed Presign
 * origin: whoever controlled that origin (a hijacked domain or DNS record, a compromised hosting account) could
 * answer "valid" for any bytes. The signing key is held apart from the origin, so that is no longer enough.
 *
 * `challenge` is fresh random bytes the extension chose for this one confirmation: a signed answer captured earlier
 * cannot be replayed for another request.
 */

export const APPROVAL_STATEMENT_VERSION = "presign-approval-confirmation:v1";

export interface ApprovalStatementFields {
  challenge: string;
  payloadHash: string;
  type: string;
  walletAddress: string | null;
  targetOrigin: string | null;
  requestId: string;
  expiresAt: string;
}

/** The signed text, one field per line; null if a field is not a string or would add a line. */
export function approvalStatement(f: ApprovalStatementFields): string | null {
  const values = [f.challenge, f.payloadHash, f.type, f.walletAddress ?? "", f.targetOrigin ?? "", f.requestId, f.expiresAt];
  for (const v of values) if (typeof v !== "string" || v.includes("\n") || v.includes("\r")) return null;
  return [
    APPROVAL_STATEMENT_VERSION,
    `challenge=${f.challenge}`,
    `payloadHash=${f.payloadHash}`,
    `type=${f.type}`,
    `walletAddress=${f.walletAddress ?? ""}`,
    `targetOrigin=${f.targetOrigin ?? ""}`,
    `requestId=${f.requestId}`,
    `expiresAt=${f.expiresAt}`,
  ].join("\n");
}

/** A challenge is 32 random bytes as lowercase hex. */
export const CHALLENGE_PATTERN = /^[0-9a-f]{64}$/;
