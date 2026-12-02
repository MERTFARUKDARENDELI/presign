import { approvalKeysFor } from "./approval-keys";
import { approvalStatement, CHALLENGE_PATTERN } from "./approval-statement";
import { base58ToBytes, base64ToBytes, readShortVec, sameBytes, transactionMessage } from "./bytes";
import { copyRange } from "./primordials";
import type { SignatureVerifier } from "./ed25519";
import { isAllowedPresignOrigin, type ReviewRequest } from "./protocol";

/**
 * Before an approved request goes to the wallet, the extension confirms the
 * approval with the Presign server that issued it — the one request the
 * extension makes. A message on the approval channel proves only which page
 * sent it; the confirmation proves the server sealed an approval for exactly
 * the bytes this extension captured:
 *
 *   1. the payload hash is computed HERE, from the captured bytes, the way the
 *      server binds approvals (SHA-256 of the message bytes, or of the
 *      transaction message the signatures cover);
 *   2. the server opens its sealed approval and answers valid only if it is
 *      genuine, unexpired, for that hash, and not confirmed before;
 *   3. the approval's type, wallet and site must be this review's: the wallet
 *      the request names and the site origin the browser reported; when a
 *      transaction request names no wallet, a signer its own bytes require;
 *   4. the answer must be signed, over a challenge chosen here for this one
 *      confirmation, by a key pinned in this build for that Presign origin
 *      (plan A2-04, ./approval-statement.ts). Controlling the origin (a hijacked
 *      domain or hosting account) is not enough to approve anything.
 *
 * Without a signed "valid" for this hash, type, wallet and site, nothing is sent to the wallet.
 */

export const CONFIRM_PATH = "/api/presign/signing/verify-approval";

export interface ConfirmDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  digest: (bytes: Uint8Array) => Promise<ArrayBuffer>;
  /** Ed25519 check (./ed25519.ts): true, false, or null when this browser cannot check Ed25519. */
  verify: SignatureVerifier;
  /** 32 fresh random bytes as lowercase hex. */
  challenge: () => string;
  now: () => number;
  /** The pinned public keys for a Presign origin; defaults to ./approval-keys.ts. */
  keysFor?: (presignOrigin: string) => Uint8Array[];
}

/** `payloadHash`: the hash the server confirmed, which the page hook compares with the wallet's bytes. */
export type Confirmation = { ok: true; payloadHash: string } | { ok: false; reason: string };

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** The hash the server binds an approval to, computed from the bytes the extension captured. */
export async function payloadHashOfRequest(request: ReviewRequest, digest: ConfirmDeps["digest"]): Promise<string | null> {
  if (request.type === "UNREADABLE" || !request.payload) return null;
  const bytes = base64ToBytes(request.payload);
  if (!bytes) return null;
  const covered = request.type === "TRANSACTION" ? transactionMessage(bytes) : bytes;
  return covered ? hex(await digest(covered)) : null;
}

/**
 * The accounts a legacy / v0 transaction message requires signatures from: the first `numRequiredSignatures` static
 * account keys, in order. Null when the message does not parse. Background side only.
 */
export function requiredSigners(message: Uint8Array): Uint8Array[] | null {
  const versioned = message[0] === 0x80;
  const header = versioned ? 1 : 0;
  const required = message[header];
  if (required === undefined || required === 0 || required > 32 || header + 3 > message.length) return null;
  const keys = readShortVec(message, header + 3);
  if (!keys || keys.value < required) return null;
  const start = header + 3 + keys.size;
  if (start + 32 * keys.value > message.length) return null;
  const out: Uint8Array[] = [];
  for (let i = 0; i < required; i++) out[i] = copyRange(message, start + 32 * i, start + 32 * (i + 1));
  return out;
}

/** True when `wallet` (base58) is a signer the captured transaction itself requires, read from the request's own bytes. */
export function transactionRequiresSignatureFrom(request: ReviewRequest, wallet: unknown): boolean {
  if (request.type !== "TRANSACTION" || !request.payload || typeof wallet !== "string") return false;
  const bytes = base64ToBytes(request.payload);
  const message = bytes ? transactionMessage(bytes) : null;
  const signers = message ? requiredSigners(message) : null;
  const key = base58ToBytes(wallet);
  if (!signers || !key || key.length !== 32) return false;
  for (const signer of signers) if (sameBytes(signer, key)) return true;
  return false;
}

export async function confirmApproval(presignOrigin: string, siteOrigin: string, request: ReviewRequest, approvalToken: string, deps: ConfirmDeps): Promise<Confirmation> {
  // Only ever to a Presign origin this build allows — the same one the review was opened on.
  if (!isAllowedPresignOrigin(presignOrigin)) return { ok: false, reason: "the approval came from a page that is not Presign." };
  const keys = (deps.keysFor ?? approvalKeysFor)(presignOrigin);
  if (keys.length === 0) return { ok: false, reason: "this build of the extension holds no approval key for that Presign instance, so nothing was sent to your wallet." };
  const payloadHash = await payloadHashOfRequest(request, deps.digest);
  if (!payloadHash) return { ok: false, reason: "Presign could not read this request, so it cannot be approved." };
  const challenge = deps.challenge();
  if (!CHALLENGE_PATTERN.test(challenge)) return { ok: false, reason: "the extension could not create a check for this approval, so nothing was sent to your wallet." };
  let body: { success?: unknown; data?: { valid?: unknown; reason?: unknown; payloadHash?: unknown; type?: unknown; walletAddress?: unknown; targetOrigin?: unknown; requestId?: unknown; expiresAt?: unknown; signature?: unknown } | null } | null = null;
  try {
    const res = await deps.fetch(`${presignOrigin}${CONFIRM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approvalToken, payloadHash, challenge }),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    body = res.ok ? await res.json() : null;
  } catch {
    body = null;
  }
  if (!body || body.success !== true || !body.data) return { ok: false, reason: "Presign's server could not confirm the approval, so nothing was sent to your wallet. Try again." };
  const d = body.data;
  if (d.valid !== true) {
    const why =
      d.reason === "ALREADY_USED"
        ? "it was already used"
        : d.reason === "EXPIRED"
          ? "it expired"
          : d.reason === "PAYLOAD_MISMATCH"
            ? "it is for different bytes"
            : d.reason === "SIGNING_NOT_CONFIGURED"
              ? "that Presign server cannot sign approvals yet"
              : "Presign's server did not issue it";
    return { ok: false, reason: `the approval was not confirmed (${why}), so nothing was sent to your wallet.` };
  }
  if (d.payloadHash !== payloadHash || d.type !== request.type) return { ok: false, reason: "the approval is for a different request, so nothing was sent to your wallet." };
  if (request.walletAddress !== null && d.walletAddress !== request.walletAddress) return { ok: false, reason: "the approval is for another wallet, so nothing was sent to your wallet." };
  // A transaction request that names no wallet: the approved wallet must be one the captured bytes themselves require a
  // signature from (checked here, not only by the server's analysis). A message names no signers, so it has no such check.
  if (request.walletAddress === null && request.type === "TRANSACTION" && !transactionRequiresSignatureFrom(request, d.walletAddress)) return { ok: false, reason: "the approval is for a wallet this transaction does not need a signature from, so nothing was sent to your wallet." };
  if (d.targetOrigin !== siteOrigin) return { ok: false, reason: "the approval is for another site, so nothing was sent to your wallet." };

  // The signature (plan A2-04): over this challenge and the values checked above, by a key pinned for this origin.
  const unsigned = { ok: false as const, reason: "the approval's signature did not check out, so nothing was sent to your wallet." };
  if (typeof d.expiresAt !== "string" || typeof d.requestId !== "string" || typeof d.walletAddress !== "string" || typeof d.signature !== "string") return unsigned;
  const expires = Date.parse(d.expiresAt);
  if (!Number.isFinite(expires) || expires <= deps.now()) return { ok: false, reason: "the approval was not confirmed (it expired), so nothing was sent to your wallet." };
  const statement = approvalStatement({ challenge, payloadHash, type: request.type, walletAddress: d.walletAddress, targetOrigin: siteOrigin, requestId: d.requestId, expiresAt: d.expiresAt });
  const signature = base64ToBytes(d.signature);
  if (!statement || !signature || signature.length !== 64) return unsigned;
  const message = new TextEncoder().encode(statement);
  let unsupported = false;
  for (const key of keys) {
    const checked = await deps.verify(message, signature, key);
    if (checked === true) return { ok: true, payloadHash };
    if (checked === null) unsupported = true;
  }
  if (unsupported) return { ok: false, reason: "this browser cannot check the approval's signature (Ed25519); update Chrome. Nothing was sent to your wallet." };
  return unsigned;
}
