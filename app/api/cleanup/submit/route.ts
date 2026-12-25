import { readJsonBody, withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { submitSignedCleanup } from "@/lib/cleanup/submit";
import { consumeCleanupToken, openCleanupToken } from "@/lib/cleanup/token";
import { previousSubmission, rememberSubmission } from "@/lib/transaction/submissions";
import { submitSignedSchema } from "@/lib/validation/schemas";

export const maxDuration = 60;

/**
 * Relays a transaction signed by the user's wallet, only for a cleanup Presign prepared and found signable (sealed
 * cleanupToken: this exact message and intent, single use), after re-verifying it matches the confirmed intent
 * (SECURITY_BLOCK otherwise).
 */
export const POST = withApi({ name: "cleanup-submit", limit: 6, windowMs: 60_000 }, async (request) => {
  assertSameOriginRequest(request);
  const body = submitSignedSchema.parse(await readJsonBody(request, 8_000));
  // The token must be Presign's own, for this message and intent, before anything is looked up (audit 2026-12-25,
  // PS-SEC-03); its expiry is left aside here, so that a client that lost the first response can still ask again.
  openCleanupToken(body.cleanupToken, body.expectedMessageHash, body.intent, 0);
  // The same signed bytes again: the first relay's result, nothing sent twice.
  const previous = await previousSubmission("cleanup", body.signedTransaction);
  if (previous) return ok({ ...previous, replayed: true, postVerification: { checked: false, accountClosed: null, delegateRemoved: null, detail: "Already submitted: this is the first submission's result. Not verified again." } });
  const bound = openCleanupToken(body.cleanupToken, body.expectedMessageHash, body.intent);
  const result = await submitSignedCleanup(body.signedTransaction, body.expectedMessageHash, body.intent, () => consumeCleanupToken(bound));
  await rememberSubmission("cleanup", body.signedTransaction, result);
  return ok(result);
});
