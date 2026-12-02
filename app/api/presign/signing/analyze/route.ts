import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { readJsonBody, withApi } from "@/lib/api/handler";
import { recordAnalysis } from "@/lib/api/metrics";
import { ok } from "@/lib/api/response";
import { signingAnalyzeSchema } from "@/lib/presign/schemas";
import { analyzeSigning } from "@/lib/presign/signing";
import { ensureSession } from "@/lib/presign/tokens";

export const maxDuration = 45;

/**
 * Pre-sign review of the exact payload: decode → simulate → deterministic risk →
 * human decision (+ the unchanged machine gate) → session-bound analysis token.
 */
export const POST = withApi({ name: "presign-analyze", limit: 15, windowMs: 60_000 }, async (request) => {
  assertSameOriginRequest(request);
  const body = signingAnalyzeSchema.parse(await readJsonBody(request, 24_000));
  const { sid, setCookie } = ensureSession(request);
  const startedAt = performance.now();
  const review = await analyzeSigning(body, sid);
  recordAnalysis("presign", startedAt, review.decision.risk);
  return ok(review, setCookie ? { headers: { "Set-Cookie": setCookie } } : undefined);
});
