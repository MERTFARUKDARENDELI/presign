import { readJsonBody, withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { assertSameOriginRequest } from "@/lib/api/same-origin";
import { getTransactionHistory } from "@/lib/solana/history";
import { historyLimitSchema, walletAddressSchema, walletHistoryRequestSchema } from "@/lib/validation/schemas";

const LIMIT = { name: "wallet-history", limit: 20, windowMs: 60_000 };

/** Recent transaction signatures for the security timeline. */
export const GET = withApi(LIMIT, async (request) => {
  const params = new URL(request.url).searchParams;
  const address = walletAddressSchema.parse(params.get("address") ?? "");
  const limit = historyLimitSchema.parse(params.get("limit"));
  return ok(await getTransactionHistory(address, limit));
});

/** The same, with the address in the body: the query of a request stays in the hosting provider's logs. */
export const POST = withApi(LIMIT, async (request) => {
  assertSameOriginRequest(request);
  const { address, limit } = walletHistoryRequestSchema.parse(await readJsonBody(request, 1_000));
  return ok(await getTransactionHistory(address, limit));
});
