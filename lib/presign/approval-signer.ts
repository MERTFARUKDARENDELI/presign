import "server-only";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { approvalStatement, type ApprovalStatementFields } from "@/extension/src/lib/approval-statement";

/**
 * The key that signs approval confirmations for the browser extension (plan A2-04; see
 * extension/src/lib/approval-statement.ts for what is signed and why).
 *
 * Today the key is an environment variable: PRESIGN_APPROVAL_SIGNING_KEY, the 32-byte Ed25519 seed in base64,
 * set on the Production environment only. It is generated with `node scripts/ops/approval-key.mjs`, whose public
 * half is pinned in extension/src/lib/approval-keys.ts. Moving it into a KMS later changes this file only: callers
 * need `keyId`, `publicKey` and `sign`.
 *
 * Without a configured key, development and tests sign with a well-known test key whose public half is pinned for
 * http://localhost:3000 only, an origin only development builds of the extension accept. Production without a key
 * signs nothing, and the extension then refuses every approval (fail closed).
 */

export interface ApprovalSigner {
  keyId: string;
  publicKey: Uint8Array;
  source: "configured" | "test";
  /**
   * The signature (base64) over the approval statement these fields form, or null when they form none. The key signs
   * nothing else: every message starts with the statement's version tag, so it is never a transaction or a wallet
   * message, and the key is Presign's own, never a wallet's (tests/security/no-server-signing.test.ts).
   */
  signStatement(fields: ApprovalStatementFields): string | null;
}

/** Not a secret: the test seed, published here on purpose. */
export const TEST_APPROVAL_SEED = createHash("sha256").update("presign-test-approval-key:not-a-secret").digest();

export function approvalKeyId(publicKey: Uint8Array): string {
  return createHash("sha256").update(publicKey).digest("base64url").slice(0, 16);
}

function signerFrom(seed: Uint8Array, source: ApprovalSigner["source"]): ApprovalSigner {
  const publicKey = ed25519.getPublicKey(seed);
  const signStatement = (fields: ApprovalStatementFields) => {
    const statement = approvalStatement(fields);
    return statement === null ? null : Buffer.from(ed25519.sign(new TextEncoder().encode(statement), seed)).toString("base64");
  };
  return { keyId: approvalKeyId(publicKey), publicKey, source, signStatement };
}

/** The configured seed: 32 bytes in base64 or base64url. null when unset; "invalid" when set to anything else. */
function configuredSeed(): Uint8Array | null | "invalid" {
  const raw = process.env.PRESIGN_APPROVAL_SIGNING_KEY?.trim();
  if (!raw) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) return "invalid";
  const bytes = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return bytes.length === 32 ? new Uint8Array(bytes) : "invalid";
}

/** The published test seed set as if it were a real key (the local e2e does this on purpose): reported as "test". */
const isTestSeed = (seed: Uint8Array) => Buffer.from(seed).equals(TEST_APPROVAL_SEED);

export function approvalSigner(): ApprovalSigner | null {
  const seed = configuredSeed();
  if (seed === "invalid") return null;
  if (seed) return signerFrom(seed, isTestSeed(seed) ? "test" : "configured");
  if (process.env.NODE_ENV !== "production") return signerFrom(TEST_APPROVAL_SEED, "test");
  return null;
}

/** For /api/health: never the key. "test" in production means the published test key was configured: replace it. */
export function approvalSigningStatus(): "configured" | "test" | "missing" | "invalid" {
  const seed = configuredSeed();
  if (seed === "invalid") return "invalid";
  if (seed) return isTestSeed(seed) ? "test" : "configured";
  return process.env.NODE_ENV !== "production" ? "test" : "missing";
}
