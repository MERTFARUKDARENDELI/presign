import { formatRawAmount } from "@/lib/token/amount";
import type { PerpOrder, PriceReference } from "./types";

/**
 * Whether a Jupiter Perps market order's slippage limit protects it, judged against the market price the transaction
 * carries signed by Pyth (`priceReference`, lib/trade/pyth-lazer.ts). Used by the risk rule PERP_NO_PRICE_LIMIT and
 * the policy rule requirePriceLimit, so both read a limit the same way.
 *
 * A limit is only a number until it is compared with the market: u64::MAX − 1 rejects as little as u64::MAX. Without a
 * signed price that was current when the order executes, a limit that is not one of the two "any price" values cannot
 * be judged, and callers must not count it as protection they have checked. Thresholds are Presign's choices.
 */
export const PRICE_LIMIT = {
  /** A limit more than this much worse than the signed market price, basis points, counts as no protection: 10%. */
  bandBps: 1000,
  /** A signed price published further than this from when the order executes says nothing about the market then. */
  maxAgeMs: 120_000,
} as const;

export type PriceLimitJudgement =
  /** The limit is u64::MAX when buying or 0 when selling: no price is rejected. */
  | { kind: "unbounded" }
  /** The bytes give no limit, or no side to read it with. */
  | { kind: "unreadable" }
  /** A limit, but no current signed price to judge it with; `why` is a fixed sentence (numbers and market names only). */
  | { kind: "no-reference"; why: string }
  /** `worseBps`: how much worse than the signed price the limit lets the order fill (negative: better than it). */
  | { kind: "within" | "beyond"; worseBps: bigint; reference: PriceReference; ageMs: number };

const usd = (micro: string | bigint) => `$${formatRawAmount(micro, 6)}`;
const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

/** True when the order buys the market asset (opens a long, closes a short); false when it sells; null when unknown. */
function buys(o: Pick<PerpOrder, "action" | "side">): boolean | null {
  if (o.side === null || (o.action !== "INCREASE" && o.action !== "DECREASE")) return null;
  return (o.action === "INCREASE") === (o.side === "LONG");
}

/**
 * `orderTimeMs`: when the order executes, ms since the epoch: the block time of an executed transaction, the time of
 * analysis for one about to be signed. null when unknown: no signed price is then current.
 */
export function judgePriceLimit(o: Pick<PerpOrder, "action" | "side" | "market" | "priceLimitMicroUsd" | "priceLimitUnbounded" | "priceReference">, orderTimeMs: number | null): PriceLimitJudgement {
  if (o.priceLimitUnbounded === true) return { kind: "unbounded" };
  const buying = buys(o);
  if (o.priceLimitUnbounded === null || o.priceLimitMicroUsd === null || buying === null) return { kind: "unreadable" };
  const ref = o.priceReference;
  const market = o.market ?? "this market";
  if (!ref) return { kind: "no-reference", why: `the transaction carries no ${market} price signed by Pyth's key to compare it with` };
  if (orderTimeMs === null) return { kind: "no-reference", why: `when it executes is unknown, so the ${market} price Pyth signed (${usd(ref.priceMicroUsd)}) cannot be shown to be current` };
  const ageMs = orderTimeMs - ref.publishedAtMs;
  if (Math.abs(ageMs) > PRICE_LIMIT.maxAgeMs) {
    return { kind: "no-reference", why: `the ${market} price Pyth signed (${usd(ref.priceMicroUsd)}) was published ${seconds(Math.abs(ageMs))} ${ageMs > 0 ? "before" : "after"} the order's time, more than the ${seconds(PRICE_LIMIT.maxAgeMs)} Presign accepts` };
  }
  const limit = BigInt(o.priceLimitMicroUsd);
  const price = BigInt(ref.priceMicroUsd);
  const worseBps = ((buying ? limit - price : price - limit) * 10_000n) / price;
  return { kind: worseBps > BigInt(PRICE_LIMIT.bandBps) ? "beyond" : "within", worseBps, reference: ref, ageMs };
}

/** "12.3%" for basis points (rounded down); "more than 1,000,000%" for absurd values; "0%" for a better price. */
export function percentOf(bps: bigint): string {
  if (bps <= 0n) return "0%";
  if (bps > 100_000_000n) return "more than 1,000,000%";
  return `${bps / 100n}.${(bps % 100n) / 10n}%`;
}
