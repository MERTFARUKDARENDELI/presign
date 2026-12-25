import { readJsonBody, withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { getWalletData } from "@/lib/solana/wallet";
import { walletAddressSchema, walletRequestSchema } from "@/lib/validation/schemas";

const LIMIT = { name: "wallet", limit: 30, windowMs: 60_000 };

/** Normalized on-chain wallet snapshot (balances as strings, no raw provider data). */
export const GET = withApi(LIMIT, async (request) => {
  const address = walletAddressSchema.parse(new URL(request.url).searchParams.get("address") ?? "");
  return ok(await getWalletData(address));
});

/** The same, with the address in the body: the query of a request stays in the hosting provider's logs. */
export const POST = withApi(LIMIT, async (request) => {
  assertSameOriginRequest(request);
  const { address } = walletRequestSchema.parse(await readJsonBody(request, 1_000));
  return ok(await getWalletData(address));
});
