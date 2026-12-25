import { runSecurityAgent } from "@/lib/ai/agent";
import { createDemoProvider, createLiveProvider } from "@/lib/ai/providers";
import { readJsonBody, withApi } from "@/lib/api/handler";
import { clientKey } from "@/lib/api/rate-limit";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { withPolicy } from "@/lib/policy/schema";
import { chatRequestSchema } from "@/lib/validation/schemas";

export const maxDuration = 60;

/**
 * AI explanations — explain deterministic results; fall back to a deterministic summary.
 * The daily AI cap is taken in runSecurityAgent, only by requests that reach the model.
 */
export const POST = withApi({ name: "ai-chat", limit: 8, windowMs: 60_000 }, async (request) => {
  assertSameOriginRequest(request);
  const body = chatRequestSchema.extend(withPolicy).parse(await readJsonBody(request, 64_000));
  const provider = body.demo ? createDemoProvider() : createLiveProvider(body.walletAddress ?? null, { signer: body.signer ?? null, policy: body.policy ?? null });
  return ok(await runSecurityAgent(body.messages, provider, { clientKey: clientKey(request) }));
});
