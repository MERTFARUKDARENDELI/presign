import { withApi } from "@/lib/api/handler";
import { ok } from "@/lib/api/response";
import { getTransactionHistory } from "@/lib/solana/history";
import { historyLimitSchema, walletAddressSchema } from "@/lib/validation/schemas";

/** Recent transaction signatures for the security timeline. */
export const GET = withApi({ name: "wallet-history", limit: 20, windowMs: 60_000 }, async (request) => {
  const params = new URL(request.url).searchParams;
  const address = walletAddressSchema.parse(params.get("address") ?? "");
  const limit = historyLimitSchema.parse(params.get("limit"));
  return ok(await getTransactionHistory(address, limit));
});
