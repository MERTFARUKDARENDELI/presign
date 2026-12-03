import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policySchema } from "@/lib/policy/schema";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { fetchExecutedTransaction, resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionEffects } from "@/lib/transaction/types";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// The analysis API with a trading policy, as the MCP server calls it for an agent: the 100x USDC long Jupiter's API
// built, through input → decode → simulate → risk → policy. Only the RPC edge is mocked.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  simulateTransaction: vi.fn(),
  resolveLookupTables: vi.fn(),
  fetchExecutedTransaction: vi.fn(),
}));
vi.mock("@/lib/solana/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcCall: vi.fn(async (method: string) => {
    if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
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
});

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

  it("an executed order is judged at its block time, not at the time of the analysis", async () => {
    const f = perps.transactions.find((t) => t.kind === "instantIncreasePosition")!;
    vi.mocked(fetchExecutedTransaction).mockResolvedValue({ bytes: Buffer.from(f.transaction, "base64"), meta: f.meta, slot: f.slot, blockTime: f.blockTime } as unknown as Awaited<ReturnType<typeof fetchExecutedTransaction>>);
    const r = await analyzeTransaction(f.signature, undefined, policy({ requirePriceLimit: true }));
    expect(r.inputKind).toBe("signature");
    expect(r.policy?.checks[0]).toMatchObject({ rule: "tradingRequirePriceLimit", status: "pass" });
  });
});
