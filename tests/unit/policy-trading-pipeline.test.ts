import { beforeEach, describe, expect, it, vi } from "vitest";
import { policySchema } from "@/lib/policy/schema";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionEffects } from "@/lib/transaction/types";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// The analysis API with a trading policy, as the MCP server calls it for an agent: the 100x USDC long Jupiter's API
// built, through input → decode → simulate → risk → policy. Only the RPC edge is mocked.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  simulateTransaction: vi.fn(),
  resolveLookupTables: vi.fn(),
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
    const met = await analyzeTransaction(order.response.serializedTxBase64, undefined, policy({ maxLeverage: 100, perpMarkets: ["SOL"], requirePriceLimit: true }));
    expect(met.policy?.status).toBe("compliant");
    expect(met.risk.signals.filter((s) => s.code.startsWith("POLICY_"))).toEqual([]);
  });
});
