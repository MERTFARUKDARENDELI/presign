import { readJsonBody, withApi } from "@/lib/api/handler";
import { recordAnalysis } from "@/lib/api/metrics";
import { ok } from "@/lib/api/response";
import { inspect } from "@/lib/multisig/inspect";
import { withPolicy } from "@/lib/policy/schema";
import { multisigInspectSchema } from "@/lib/validation/schemas";

export const maxDuration = 60;

/** Inspect a Squads proposal (what it would do) or a multisig (setup risks + recent proposals). Read-only. */
export const POST = withApi({ name: "multisig-inspect", limit: 20, windowMs: 60_000 }, async (request) => {
  const body = multisigInspectSchema.extend(withPolicy).parse(await readJsonBody(request, 32_000));
  const startedAt = performance.now();
  const result = await inspect(body.input, body.signer ?? null, body.policy ?? null);
  // A proposal or a guard action carries a verdict; a setup overview does not and is not counted as an analysis.
  recordAnalysis("multisig", startedAt, "inspection" in result ? result.inspection.risk : null);
  return ok(result);
});
