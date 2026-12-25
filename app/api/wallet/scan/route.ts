import { readJsonBody, withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { walletAddressSchema, walletRequestSchema } from "@/lib/validation/schemas";
import { scanWallet } from "@/lib/wallet/scan";

export const maxDuration = 60;

const LIMIT = { name: "wallet-scan", limit: 10, windowMs: 60_000 };

/** Full wallet security scan: token/asset risk, wallet risk, cleanup eligibility, metrics. */
export const GET = withApi(LIMIT, async (request) => {
  const address = walletAddressSchema.parse(new URL(request.url).searchParams.get("address") ?? "");
  return ok(await scanWallet(address));
});

/** The same, with the address in the body: the query of a request stays in the hosting provider's logs. */
export const POST = withApi(LIMIT, async (request) => {
  assertSameOriginRequest(request);
  const { address } = walletRequestSchema.parse(await readJsonBody(request, 1_000));
  return ok(await scanWallet(address));
});
