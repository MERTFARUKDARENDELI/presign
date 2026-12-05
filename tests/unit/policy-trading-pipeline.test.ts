import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policySchema } from "@/lib/policy/schema";
import { rpcCall } from "@/lib/solana/client";
import { DOVES_AG_PRICE_FEEDS } from "@/lib/trade/doves-price";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { fetchExecutedTransaction, resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionEffects } from "@/lib/transaction/types";
import doves from "../fixtures/jupiter-doves-2026-12-03.json";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// The analysis API with a trading policy, as the MCP server calls it for an agent: the 100x USDC long Jupiter's API
// built, through input → decode → simulate → risk → policy. Only the RPC edge is mocked.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  simulateTransaction: vi.fn(),
  resolveLookupTables: vi.fn(),
  fetchExecutedTransaction: vi.fn(),
}));
// The Doves oracle account the RPC returns, when a test sets one (otherwise the read fails like any unexpected call),
// and whether the decoded transaction is marked as using a durable nonce.
const chain = vi.hoisted(() => ({ doves: null as unknown, durableNonce: false }));
vi.mock("@/lib/transaction/decoder", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/transaction/decoder")>();
  return { ...real, decodeTransaction: (...a: Parameters<typeof real.decodeTransaction>) => Object.assign(real.decodeTransaction(...a), chain.durableNonce ? { usesDurableNonce: true } : {}) };
});
vi.mock("@/lib/solana/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcCall: vi.fn(async (method: string) => {
    if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
    if (method === "getMultipleAccounts" && chain.doves) return { result: { value: [chain.doves] }, source: "HELIUS_RPC", fallbackUsed: false };
    throw new Error(`unexpected rpc ${method}`);
  }),
}));

const order = perps.api["long100-usdc"];
const effects: TransactionEffects = {
  source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1_000,
  slot: 101, preStateSlot: 100, stale: false, blockhashValid: true, feeLamports: "5000",
  solChanges: [], tokenChanges: [], accountChanges: [], notes: [],
};
const policy = (trading: object) => policySchema.parse({ version: 1, name: "Agent", trading });

afterEach(() => {
  vi.useRealTimers();
  chain.doves = null;
  chain.durableNonce = false;
});

/** The recorded SOL Doves account with its price and timestamp replaced, as getMultipleAccounts returns it. */
function solDoves(price: bigint, timestampSec: bigint) {
  const r = (doves.accounts as Record<string, { owner: string; data: string }>)[DOVES_AG_PRICE_FEEDS.SOL];
  const b = Buffer.from(r.data, "base64");
  b.writeBigUInt64LE(price, 168);
  b.writeBigInt64LE(timestampSec, 177);
  return { owner: r.owner, data: [b.toString("base64"), "base64"] };
}

beforeEach(() => {
  vi.mocked(resolveLookupTables).mockResolvedValue(order.loadedAddresses as Awaited<ReturnType<typeof resolveLookupTables>>);
  vi.mocked(simulateTransaction).mockResolvedValue({ effects, effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: null });
});

describe("analyzeTransaction with a trading policy", () => {
  it("checks the orders the transaction places: 92.9x against a 5x limit is a HIGH policy violation", async () => {
    const r = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ maxLeverage: 5, maxStakeUsd: "50" }));
    expect(r.policy?.checks.map((c) => [c.rule, c.status])).toEqual([
      ["tradingMaxLeverage", "violation"],
      ["tradingMaxStakeUsd", "pass"],
    ]);
    expect(r.risk.signals).toContainEqual(expect.objectContaining({ code: "POLICY_tradingMaxLeverage", severity: "HIGH" }));
    expect(r.gate).toBe("block");
  });

  it("no policy, no policy checks; a policy the order meets adds no signal", async () => {
    const none = await analyzeTransaction(order.response.serializedTxBase64);
    expect(none.policy).toBeNull();
    const met = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ maxLeverage: 100, perpMarkets: ["SOL"] }));
    expect(met.policy?.status).toBe("compliant");
    expect(met.risk.signals.filter((s) => s.code.startsWith("POLICY_"))).toEqual([]);
  });

  it("requirePriceLimit: a limit with no signed Pyth price to compare it with asks for a human, never passes", async () => {
    // This order Jupiter's API built carries no price update, so its $72.88 limit cannot be judged.
    const r = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(r.policy?.checks[0]).toMatchObject({ rule: "tradingRequirePriceLimit", status: "unverifiable", findings: [expect.stringContaining("carries no SOL price signed by Pyth's key")] });
    expect(r.risk.signals).toContainEqual(expect.objectContaining({ code: "POLICY_UNVERIFIED_tradingRequirePriceLimit", severity: "MEDIUM" }));
  });

  it("requirePriceLimit: an order analyzed while the Pyth price it carries is current passes; the same bytes later cannot", async () => {
    const btc = perps.api["short5-btc"]; // a BTC short whose limit is 2% under the BTC price Pyth signed at 22:09:48.8 UTC
    vi.mocked(resolveLookupTables).mockResolvedValue(btc.loadedAddresses as Awaited<ReturnType<typeof resolveLookupTables>>);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_796_249_388_800 + 5_000);
    const now = await analyzeTransaction(btc.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    // The mocked simulation reports no inner calls, so the oracle calls leave coverage gaps; only the price findings count here.
    const priceFindings = (r: Awaited<ReturnType<typeof analyzeTransaction>>) => r.policy!.checks[0].findings.filter((f) => f.includes("price limit"));
    expect(now.policy?.checks[0].rule).toBe("tradingRequirePriceLimit");
    expect(priceFindings(now)).toEqual([]);
    vi.setSystemTime(1_796_249_388_800 + 10 * 60_000);
    const later = await analyzeTransaction(btc.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(priceFindings(later)).toEqual([expect.stringContaining("published 600 s before the order's time")]);
  });

  it("with no signed price, an unsigned order is judged against Jupiter's oracle account read at analysis", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_796_249_400_000);
    chain.doves = solDoves(7_145_518_241n, 1_796_249_398n); // $71.455182, 2 s old: the $72.884286 limit is 2.0% over it
    const ok = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(ok.policy?.checks[0]).toMatchObject({ rule: "tradingRequirePriceLimit", status: "pass" });
    // The order time the rules used is returned, so the order summary judges the same price at the same time.
    expect(ok.orderTimeMs).toBe(1_796_249_400_000);
    expect(rpcCall).toHaveBeenCalledWith("getMultipleAccounts", [[DOVES_AG_PRICE_FEEDS.SOL], { encoding: "base64", commitment: "confirmed" }]);

    chain.doves = solDoves(3_000_000_000n, 1_796_249_398n); // the market at $30: the limit is 142% over it
    const loose = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(loose.policy?.checks[0]).toMatchObject({ status: "violation", findings: [expect.stringContaining("worse than the SOL price in Jupiter's oracle account at the time of analysis ($30)")] });
    const signal = loose.risk.signals.find((s) => s.code.startsWith("PERP_NO_PRICE_LIMIT"))!;
    expect(signal).toMatchObject({ severity: "MEDIUM", title: "Opens at almost any price" });
    expect(loose.risk.evidence.find((e) => e.id === signal.evidenceIds[0])).toMatchObject({ source: "ONCHAIN_RPC", observed: expect.stringContaining(`in Jupiter's Doves oracle account ${DOVES_AG_PRICE_FEEDS.SOL}`) });

    chain.doves = solDoves(7_145_518_241n, 1_796_249_000n); // the account last updated 400 s earlier
    const stale = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(stale.policy?.checks[0]).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("the SOL price in Jupiter's oracle account ($71.455182) was published 400 s before")] });
  });

  it("a durable-nonce order can execute at any later time: the oracle account is not read for it", async () => {
    chain.durableNonce = true;
    chain.doves = solDoves(7_145_518_241n, BigInt(Math.floor(Date.now() / 1000)));
    const r = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ requirePriceLimit: true }));
    expect(r.decoded.usesDurableNonce).toBe(true);
    expect(r.orderTimeMs).toBeNull();
    expect(vi.mocked(rpcCall).mock.calls.filter(([m]) => m === "getMultipleAccounts")).toEqual([]);
    expect(r.policy?.checks[0]).toMatchObject({ rule: "tradingRequirePriceLimit", status: "unverifiable" });
  });

  it("an executed order is never judged against the oracle account as it is now", async () => {
    const f = perps.transactions.find((t) => t.kind === "createIncreasePositionMarketRequest")!; // no Pyth update in it
    vi.mocked(fetchExecutedTransaction).mockResolvedValue({ bytes: Buffer.from(f.transaction, "base64"), meta: f.meta, slot: f.slot, blockTime: f.blockTime } as unknown as Awaited<ReturnType<typeof fetchExecutedTransaction>>);
    chain.doves = solDoves(7_145_518_241n, BigInt(f.blockTime));
    const r = await analyzeTransaction(f.signature, undefined, policy({ requirePriceLimit: true }));
    expect(vi.mocked(rpcCall).mock.calls.filter(([m]) => m === "getMultipleAccounts")).toEqual([]);
    expect(r.policy?.checks[0]).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("carries no SOL price signed by Pyth's key")] });
  });

  it("an executed order is judged at its block time, not at the time of the analysis", async () => {
    const f = perps.transactions.find((t) => t.kind === "instantIncreasePosition")!;
    vi.mocked(fetchExecutedTransaction).mockResolvedValue({ bytes: Buffer.from(f.transaction, "base64"), meta: f.meta, slot: f.slot, blockTime: f.blockTime } as unknown as Awaited<ReturnType<typeof fetchExecutedTransaction>>);
    const r = await analyzeTransaction(f.signature, undefined, policy({ requirePriceLimit: true }));
    expect(r.inputKind).toBe("signature");
    expect(r.orderTimeMs).toBe(f.blockTime * 1000);
    expect(r.policy?.checks[0]).toMatchObject({ rule: "tradingRequirePriceLimit", status: "pass" });
  });
});
