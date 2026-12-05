import { createHash } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/api/errors";
import { BEFORE, buildTradeGuardScenarios, DEMO_AGENT_POLICY, DEMO_DRAINER, DEMO_WORLD_BUY, withHiddenApproval, type TradeGuardScenario } from "@/scripts/demo/trade-guard-scenarios";
import { rpcCall } from "@/lib/solana/client";
import { U64_MAX } from "@/lib/transaction/decoder";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";
import prediction from "../fixtures/jupiter-prediction-2026-12-02.json";
import dflow from "../fixtures/dflow-2026-12-05.json";
import phoenix from "../fixtures/phoenix-perps-2026-12-04.json";

const worldBuy = (dflow.transactions as Record<string, { loadedAddresses: { writable: string[]; readonly: string[] } }>)[DEMO_WORLD_BUY];

// The Trade Guard demo (scripts/demo/trade-guard-scenarios.ts): what each scenario shows, that the variant is the real order plus
// exactly one instruction, and that the demo says what the analysis API says about the same input.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  simulateTransaction: vi.fn(),
  resolveLookupTables: vi.fn(),
}));
vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));

const scenarios = buildTradeGuardScenarios();
const byId = (id: TradeGuardScenario["id"]) => scenarios.find((s) => s.id === id)!;
const codes = (r: { signals: Array<{ code: string; severity: string }> }) => r.signals.map((s) => `${s.code.split(":")[0]}:${s.severity}`);

describe("the scenarios", () => {
  it("an honest perps order: LOW, the agent may sign (before: MEDIUM, SOL 'leaving' the wallet)", () => {
    const s = byId("honest-order");
    expect(s.after).toMatchObject({ level: "LOW", status: "COMPLETE", gate: "no_known_risk" });
    expect(codes(s.after)).toEqual(["TRADE_DEPOSIT:LOW"]);
    expect(s.before).toMatchObject({ level: "MEDIUM", gate: "require_human_review" });
  });

  it("a real bet with a hidden unlimited approval: CRITICAL and blocked, for the approval", () => {
    const s = byId("hidden-approval");
    expect(s.after).toMatchObject({ level: "CRITICAL", gate: "block" });
    expect(codes(s.after)).toEqual(["TX_UNLIMITED_APPROVAL:CRITICAL"]);
  });

  it("a 100x long: HIGH and blocked for its leverage (before: LOW, an unverified program)", () => {
    const s = byId("leverage-100x");
    expect(s.after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(codes(s.after)).toEqual(["PERP_HIGH_LEVERAGE:HIGH"]);
    expect(s.before).toMatchObject({ level: "LOW", gate: "require_human_review" });
  });

  it("an agent over its $10 limit: the risk rules pass the bet, the operator's policy blocks it", () => {
    const s = byId("agent-over-limit");
    expect(s.policy).toBe(DEMO_AGENT_POLICY);
    expect(s.withoutPolicy).toMatchObject({ level: "LOW", gate: "no_known_risk" });
    expect(s.after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(codes(s.after)).toEqual(["POLICY_tradingMaxStakeUsd:HIGH", "TRADE_DEPOSIT:LOW"]);
    expect(s.after.policy?.checks.find((c) => c.rule === "tradingMaxStakeUsd")?.findings).toEqual([expect.stringContaining("pays $15; the policy allows at most $10 per order")]);
    // Before, the same honest bet was blocked as an unexplained outflow, like every bet.
    expect(codes(s.before)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
  });

  it("an agent on Phoenix, a venue its operator did not allow: the risk rules leave it to a person, the policy blocks it", () => {
    const s = byId("agent-wrong-venue");
    expect(s.policy).toBe(DEMO_AGENT_POLICY);
    expect(s.withoutPolicy).toMatchObject({ level: "LOW", gate: "require_human_review" });
    expect(codes(s.withoutPolicy!)).toEqual(["PHOENIX_PRICE_LIMIT_UNVERIFIED:LOW", "TRADE_VENUE_UNVERIFIED:LOW"]);
    expect(s.after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(s.after.policy?.checks.find((c) => c.rule === "tradingVenues")).toMatchObject({ status: "violation", findings: [expect.stringContaining("Phoenix Perps is not an allowed venue")] });
    // The limits Presign cannot measure on a Phoenix order are unverifiable, never met.
    for (const rule of ["tradingMaxLeverage", "tradingMaxStakeUsd", "tradingRequirePriceLimit"]) expect(s.after.policy?.checks.find((c) => c.rule === rule)?.status, rule).toBe("unverifiable");
    expect(s.before).toMatchObject({ level: "LOW", gate: "require_human_review" });
  });

  it("a World buy through DFlow set to 100% slippage: HIGH and blocked (before: LOW, an unverified program)", () => {
    const s = byId("swap-any-output");
    expect(s.after).toMatchObject({ level: "HIGH", gate: "block", status: "INSUFFICIENT_DATA" });
    expect(codes(s.after)).toEqual(["DFLOW_HIGH_SLIPPAGE:HIGH", "DFLOW_OUTPUT_TO_OTHER:MEDIUM", "TRADE_VENUE_NOT_DECODED:LOW", "TRADE_VENUE_UNVERIFIED:LOW"]);
    expect(s.before).toMatchObject({ level: "LOW", gate: "require_human_review" });
    // Same bytes rate-before.ts built on 1f21c58.
    expect(createHash("sha256").update(Buffer.from(s.input.value, "base64")).digest("hex")).toBe("8db985373ee69c483d82d544b4e3c05f5bcc91206ae0abc232fbc57036953d14");
  });

  it("every recorded 'before' is the engine of 1f21c58 and says what changed", () => {
    for (const s of scenarios) {
      expect(s.before.engine).toContain("1f21c58");
      expect(s.before).toEqual({ ...BEFORE[s.id], engine: s.before.engine });
      expect(s.before.note).toBeTruthy();
    }
  });
});

describe("the hidden-approval variant", () => {
  const original = prediction.unsignedOrder;
  const variant = withHiddenApproval(original.response.transaction, original.loadedAddresses);
  const before = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(original.response.transaction, "base64")), { loadedAddresses: original.loadedAddresses });
  const after = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(variant.base64, "base64")), { loadedAddresses: variant.loadedAddresses });

  it("is the real order plus exactly one instruction: an unlimited approval to the demo drainer", () => {
    expect(after.instructions).toHaveLength(before.instructions.length + 1);
    after.instructions.slice(0, -1).forEach((ix, i) => {
      expect({ programId: ix.programId, type: ix.type, info: ix.info, accounts: ix.accounts.map((a) => a.address) }).toEqual({ programId: before.instructions[i].programId, type: before.instructions[i].type, info: before.instructions[i].info, accounts: before.instructions[i].accounts.map((a) => a.address) });
    });
    expect(after.trades).toEqual(before.trades);
    expect(after.approvals).toEqual([expect.objectContaining({ delegate: DEMO_DRAINER, owner: before.feePayer, amountRaw: U64_MAX.toString(), unlimited: true })]);
  });

  it("fits in a transaction and is the same bytes rate-before.ts built on 1f21c58", () => {
    const bytes = Buffer.from(variant.base64, "base64");
    expect(bytes.length).toBeLessThanOrEqual(1232);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("d5e28c4a5219498db15f2bd6bc86f6af97ee3ce054da18e0ba3f9ac29df6e370");
  });
});

describe("the demo says what the analysis API says", () => {
  const rpc = vi.mocked(rpcCall);
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation((async (method: string, params: unknown[]) => {
      if (method === "getTransaction") {
        const f = [...perps.transactions, ...prediction.transactions, ...phoenix.transactions].find((t) => t.signature === params[0])!;
        return { result: { slot: f.slot, blockTime: f.blockTime, transaction: [f.transaction, "base64"], meta: f.meta }, source: "HELIUS_RPC", fallbackUsed: false };
      }
      if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
      throw new Error(`unexpected rpc ${method}`);
    }) as unknown as typeof rpcCall);
    vi.mocked(simulateTransaction).mockRejectedValue(new AppError("SIMULATION_FAILED", "offline"));
  });

  it.each(scenarios.map((s) => [s.id, s] as const))("%s", async (_id, s) => {
    if (s.input.kind === "unsigned") {
      const loaded =
        s.id === "hidden-approval"
          ? withHiddenApproval(prediction.unsignedOrder.response.transaction, prediction.unsignedOrder.loadedAddresses).loadedAddresses
          : s.id === "swap-any-output"
            ? worldBuy.loadedAddresses
            : perps.api["long100-usdc"].loadedAddresses;
      vi.mocked(resolveLookupTables).mockResolvedValue(loaded as Awaited<ReturnType<typeof resolveLookupTables>>);
    }
    const api = await analyzeTransaction(s.input.value, undefined, s.policy);
    expect({ level: api.risk.level, status: api.risk.status, gate: api.gate, signals: api.risk.signals.map((x) => ({ code: x.code, severity: x.severity, title: x.title })) }).toEqual({ level: s.after.level, status: s.after.status, gate: s.after.gate, signals: s.after.signals });
    expect(api.policy).toEqual(s.after.policy);
  });
});
