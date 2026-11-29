import { z } from "zod";
import { withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { signatureStatus } from "@/lib/solana/send";

/**
 * Read-only status of a transaction a relay reported as "unconfirmed" (it may have landed after the relay stopped
 * waiting): look it up here instead of signing again (audit 2026-10-18, OPS-006).
 */
const signatureSchema = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);

export const GET = withApi({ name: "tx-status", limit: 30, windowMs: 60_000 }, async (request) => {
  const signature = signatureSchema.parse(new URL(request.url).searchParams.get("signature") ?? "");
  return ok(await signatureStatus(signature));
});
