import { readJsonBody, withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { analyzeToken } from "@/lib/token/scanner";
import { mintAddressSchema, tokenRequestSchema } from "@/lib/validation/schemas";

export const maxDuration = 30;

const LIMIT = { name: "token", limit: 20, windowMs: 60_000 };

/** Deep single-token security analysis. */
export const GET = withApi(LIMIT, async (request) => {
  const mint = mintAddressSchema.parse(new URL(request.url).searchParams.get("mint") ?? "");
  return ok(await analyzeToken(mint));
});

/** The same, with the mint in the body: the query of a request stays in the hosting provider's logs. */
export const POST = withApi(LIMIT, async (request) => {
  assertSameOriginRequest(request);
  const { mint } = tokenRequestSchema.parse(await readJsonBody(request, 1_000));
  return ok(await analyzeToken(mint));
});
