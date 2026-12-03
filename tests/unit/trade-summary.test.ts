import { VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { DOVES_AG_PRICE_FEEDS } from "@/lib/trade/doves-price";
import { judgePriceLimit } from "@/lib/trade/price-limit";
import { assetAmount, summarizeTrades, type TradeSummaryItem } from "@/lib/trade/summary";
import type { PerpOrder, PredictionOrder, TradeIntent } from "@/lib/trade/types";
import { decodeTransaction } from "@/lib/transaction/decoder";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";
import prediction from "../fixtures/jupiter-prediction-2026-12-02.json";

// The order summary on the review card and the transaction report: facts from real orders (recorded mainnet
// transactions and unsigned orders Jupiter's APIs built), nothing rated, nothing guessed.

const api = (k: keyof typeof perps.api) => decodeTransaction(VersionedTransaction.deserialize(Buffer.from(perps.api[k].response.serializedTxBase64, "base64")), { loadedAddresses: perps.api[k].loadedAddresses, verifiedPrecompiles: true }).trades!;
const executed = (kind: string) => {
  const t = perps.transactions.find((x) => x.kind === kind)!;
  return decodeTransaction(VersionedTransaction.deserialize(Buffer.from(t.transaction, "base64")), { loadedAddresses: t.meta.loadedAddresses, verifiedPrecompiles: true }).trades!;
};
const bet = (kind: string) => {
  const t = prediction.transactions.find((x) => x.kind === kind)!;
  return decodeTransaction(VersionedTransaction.deserialize(Buffer.from(t.transaction, "base64")), { loadedAddresses: (t.meta as { loadedAddresses?: { writable: string[]; readonly: string[] } }).loadedAddresses }).trades!;
};
const facts = (i: TradeSummaryItem) => Object.fromEntries(i.facts.map((f) => [f.label, f.value]));
const flagged = (i: TradeSummaryItem) => i.facts.filter((f) => f.attention).map((f) => f.label);
/** The analysis's order time: 2 s after the price the first perps order carries, unless a test gives one. */
const nearRef = (trades: TradeIntent[]) => {
  const ref = trades.find((t): t is PerpOrder => t.kind === "perp-order" && t.priceReference !== null)?.priceReference;
  return ref ? ref.publishedAtMs + 2_000 : null;
};
const one = (trades: TradeIntent[], orderTimeMs: number | null = nearRef(trades)) => {
  const s = summarizeTrades(trades, orderTimeMs);
  expect(s).toHaveLength(1);
  return s[0];
};

describe("summarizeTrades: Jupiter Perps", () => {
  it("an order carrying a signed Pyth price shows the limit next to it, with the gap", () => {
    const s = one(api("short5-btc"));
    expect(s).toMatchObject({ venue: "Jupiter Perps", title: "Open or add to: BTC short", instruction: 5, viaProgram: false });
    expect(facts(s)).toEqual({
      Size: "$49.81488",
      "You put in": "10 USDC",
      Leverage: "at least 4.9x (USDC input counted at $1)",
      "Worst price accepted": "$58,036.349837",
      "Market price": "$59,220.528349 (signed by Pyth in this transaction (instruction #2), published 2026-12-02 22:09:48 UTC); the limit lets it fill up to 1.9% worse",
      Owner: "9WzD…AWWM",
    });
    expect(flagged(s)).toEqual([]);
  });

  it("the gap is the one the risk rule judges, whatever the time", () => {
    const o = api("short5-btc")[0] as PerpOrder;
    const j = judgePriceLimit(o, o.priceReference!.publishedAtMs + 2_000);
    expect(j).toMatchObject({ kind: "within", worseBps: 199n });
    expect(facts(one([o]))["Market price"]).toContain("up to 1.9% worse");
  });

  it("a price too old for the order, or an order whose time is unknown, is shown as not compared, and flagged", () => {
    const o = api("short5-btc")[0] as PerpOrder;
    const stale = one([o], o.priceReference!.publishedAtMs + 600_000);
    expect(facts(stale)["Market price"]).toBe("$59,220.528349 (signed by Pyth in this transaction (instruction #2), published 2026-12-02 22:09:48 UTC), not compared with the limit: the BTC price Pyth signed ($59,220.528349) was published 600 s before the order's time, more than the 120 s Presign accepts");
    expect(flagged(stale)).toEqual(["Market price"]);
    expect(facts(one([o], null))["Market price"]).toContain("not compared with the limit: when it executes is unknown");
    expect(facts(one([o], o.priceReference!.publishedAtMs - 600_000))["Market price"]).toContain("published 600 s after the order's time");
  });

  it("an order without a signed price says there is nothing to compare its limit with", () => {
    expect(facts(one(api("long100-usdc")))).toMatchObject({ Leverage: "at least 92.9x (USDC input counted at $1)", "Market price": "None to compare with: the transaction carries no price signed by Pyth, and no current price was read from Jupiter's oracle account" });
  });

  it("an oracle-account price names the account and when it was read", () => {
    const o = { ...(api("long100-usdc")[0] as PerpOrder) };
    o.priceReference = { source: "jupiter-doves", instruction: null, account: DOVES_AG_PRICE_FEEDS.SOL, feedId: null, market: "SOL", priceMicroUsd: "71455182", publishedAtMs: 1_796_249_398_000, signer: null };
    expect(facts(one([o]))["Market price"]).toBe("$71.455182 (Jupiter's oracle account FYq2…5zXh, updated 2026-12-02 22:09:58 UTC, read at analysis); the limit lets it fill up to 2.0% worse");
    o.priceReference = { ...o.priceReference, priceMicroUsd: "80000000" };
    expect(facts(one([o]))["Market price"]).toContain("the limit is 8.8% better than this price, so the order may not fill");
  });

  it("an order that fills at any price shows no gap, even next to a signed price", () => {
    const o = api("long50-sol")[0] as PerpOrder;
    expect(o.priceReference).not.toBeNull();
    const s = one([{ ...o, priceLimitUnbounded: true, priceLimitMicroUsd: "18446744073709551615" }]);
    expect(facts(s)["Worst price accepted"]).toBe("Any price: the order sets no limit");
    expect(facts(s)["Market price"]).toBeUndefined();
  });

  it("an amount in a token the pool does not list stays in raw units with its mint", () => {
    expect(assetAmount("4sWjkbW6wK2b8rDt9Unr8nfJkk5UMSDdkJxvT1Mk9i5R", "1500000")).toBe("1500000 raw units of 4sWjkbW6wK2b8rDt9Unr8nfJkk5UMSDdkJxvT1Mk9i5R");
    expect(assetAmount(null, "7")).toBe("7 raw units of an unresolved mint");
    const o = api("short5-btc")[0] as PerpOrder;
    expect(facts(one([{ ...o, input: { mint: "4sWjkbW6wK2b8rDt9Unr8nfJkk5UMSDdkJxvT1Mk9i5R", amountRaw: "1500000", source: "collateralTokenDelta" } }]))["You put in"]).toBe("1500000 raw units of 4sWjkbW6wK2b8rDt9Unr8nfJkk5UMSDdkJxvT1Mk9i5R");
  });

  it("an order that fills at any price is flagged in words, and its gap is not computed", () => {
    const s = one(executed("createDecreasePositionMarketRequest"));
    expect(s.title).toBe("Reduce: SOL short");
    expect(facts(s)["Worst price accepted"]).toBe("Any price: the order sets no limit");
    expect(facts(s)["Market price"]).toBeUndefined();
    expect(flagged(s)).toEqual(["Worst price accepted"]);
  });

  it("closes, TP/SL and limit orders show what they close, their trigger and where proceeds go", () => {
    expect(facts(one(executed("instantDecreasePosition2")))).toMatchObject({ Size: "The whole position", "Pays out to": "3byi…4bqN (the owner's own token account)" });
    const tpsl = one(executed("instantCreateTpsl"));
    expect(tpsl.title).toBe("Take-profit / stop-loss: SOL short");
    expect(facts(tpsl)).toMatchObject({ Trigger: "when the price is at or above $71.66" });
    expect(facts(tpsl)["Worst price accepted"]).toBeUndefined();
    const limit = one(api("limit-eth"));
    expect(limit.title).toBe("Limit order to open: ETH long");
    expect(facts(limit)).toMatchObject({ Trigger: "when the price is at or below $1,600" });
  });

  it("proceeds paid to an account that is not the owner's are flagged; an unchecked account says so", () => {
    const o = executed("instantDecreasePosition2")[0] as PerpOrder;
    expect(facts(one([{ ...o, receivingAccountIsOwnerAta: false }]))["Pays out to"]).toBe("3byi…4bqN (NOT the owner's own token account)");
    expect(flagged(one([{ ...o, receivingAccountIsOwnerAta: false }]))).toEqual(["Pays out to"]);
    expect(facts(one([{ ...o, receivingAccountIsOwnerAta: null }]))["Pays out to"]).toBe("3byi…4bqN (not checked against the owner)");
  });

  it("a limit that could not be read, an unknown market and side are said, not guessed", () => {
    const o = api("long100-usdc")[0] as PerpOrder;
    const s = one([{ ...o, market: null, side: null, priceLimitMicroUsd: null, priceLimitUnbounded: null }]);
    expect(s.title).toBe("Open or add to: unknown market position");
    expect(facts(s)["Worst price accepted"]).toBe("Could not be read from the order");
  });
});

describe("summarizeTrades: Jupiter Prediction", () => {
  it("a bet shows its market as stated, contracts, highest price, deposit and most it can pay out", () => {
    const s = one(bet("create_order2:buy:yes"));
    expect(s).toMatchObject({ venue: "Jupiter Prediction", title: "Buy YES contracts (market order)" });
    expect(facts(s)).toEqual({
      Market: "4047eaeaad2cd5c21416cce6ac42da00 (as the order states it; not checked against Jupiter's market list)",
      Contracts: "88.27",
      "Highest price per contract": "$0.16",
      "You put in": "15 JupUSD",
      "Most it can pay out": "$88.27",
      Owner: "ANpy…cm54",
    });
  });

  it("a buy that may pay $1 or more per contract is flagged; a sell's price field is not explained beyond what is known", () => {
    const o = bet("create_order2:buy:yes")[0] as PredictionOrder;
    const s = one([{ ...o, priceLimitMicroUsd: "1000000" }]);
    expect(facts(s)["Highest price per contract"]).toBe("$1: at least the $1 a winning contract pays");
    expect(flagged(s)).toEqual(["Highest price per contract"]);
    expect(facts(one(bet("create_order2:sell:yes")))).toMatchObject({ "Price field": "$0.65 (its meaning for a sell is not documented)" });
    expect(facts(one([{ ...o, contractUnit: "unverified" }])).Contracts).toBe("88270000 (unit not verified for this instruction)");
    expect(facts(one([{ ...o, integratorFeeBps: 250, integrator: "11111111111111111111111111111111" }]))["Front-end fee"]).toBe("2.5% to 1111…1111");
  });
});

describe("summarizeTrades: shape", () => {
  it("orders come in instruction order with unique keys; nothing in, nothing out", () => {
    const a = api("short5-btc")[0];
    const b = bet("create_order2:buy:no")[0];
    const s = summarizeTrades([{ ...a, instruction: 7 }, b, { ...a, instruction: 7 }, { ...a, instruction: 1, cpi: true }]);
    expect(s.map((x) => [x.instruction, x.viaProgram])).toEqual([[1, true], [2, false], [7, false], [7, false]]);
    expect(new Set(s.map((x) => x.key)).size).toBe(4);
    expect(summarizeTrades(undefined)).toEqual([]);
    expect(summarizeTrades([])).toEqual([]);
  });

  it("instructions the venues run that are not orders produce no item", () => {
    expect(summarizeTrades(executed("closePositionRequest3"))).toEqual([]);
    expect(summarizeTrades(bet("claim_payout2"))).toEqual([]);
  });
});
