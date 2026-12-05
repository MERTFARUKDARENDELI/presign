import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as analyzeRoute } from "@/app/api/transaction/analyze/route";
import { AppError } from "@/lib/api/errors";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { parsePolicyFile } from "@/lib/policy/file";
import { policySchema } from "@/lib/policy/schema";
import { rpcCall } from "@/lib/solana/client";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import { createHandler, type Fetch } from "@/mcp/protocol";
import { AGENT_STEPS, agentDecides, formatResult, type AgentStep, type VerifyResult } from "@/scripts/demo/mcp-agent-steps";
import { buildTradeGuardScenarios, DEMO_AGENT_POLICY } from "@/scripts/demo/trade-guard-scenarios";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";
import prediction from "../fixtures/jupiter-prediction-2026-12-02.json";

// The MCP agent demo (scripts/demo/mcp-agent.ts): its exact steps go through the MCP handler with the operator's policy file and
// the real POST /api/transaction/analyze, as in the recording. Only the RPC edge is mocked: executed transactions come from the
// recorded fixtures and the simulation is unavailable, as it is for an old order.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({ ...(await importOriginal<object>()), simulateTransaction: vi.fn(), resolveLookupTables: vi.fn() }));
vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));

const policyText = readFileSync(path.join(__dirname, "../../scripts/demo/agent-policy.json"), "utf8");
const apiFetch: Fetch = async (url, init) => analyzeRoute(new Request(String(url), { method: init?.method, headers: { ...(init?.headers as Record<string, string>), "x-forwarded-for": "10.8.8.8" }, body: init?.body }));
const step = (id: AgentStep["id"]) => AGENT_STEPS.find((s) => s.id === id)!;

async function ask(s: AgentStep, policies = parsePolicyFile(policyText)) {
  const handle = createHandler("http://presign.test", apiFetch, policies);
  const res = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "presign_verify_transaction", arguments: s.args } });
  const result = res!.result as { isError: boolean; content: Array<{ text: string }>; structuredContent: VerifyResult };
  expect(result.isError, result.content[0]?.text).toBe(false);
  return result.structuredContent;
}

beforeEach(() => {
  resetRateLimits();
  vi.mocked(rpcCall).mockReset();
  vi.mocked(rpcCall).mockImplementation((async (method: string, params: unknown[]) => {
    if (method === "getTransaction") {
      const f = prediction.transactions.find((t) => t.signature === params[0])!;
      return { result: { slot: f.slot, blockTime: f.blockTime, transaction: [f.transaction, "base64"], meta: f.meta }, source: "HELIUS_RPC", fallbackUsed: false };
    }
    if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
  vi.mocked(simulateTransaction).mockRejectedValue(new AppError("SIMULATION_FAILED", "offline"));
  vi.mocked(resolveLookupTables).mockResolvedValue(perps.api["long100-usdc"].loadedAddresses as Awaited<ReturnType<typeof resolveLookupTables>>);
});

describe("the operator's policy file", () => {
  it("is what /trade-guard calls the demo policy, and the MCP server and the API both accept it", () => {
    const [file] = parsePolicyFile(policyText);
    expect(policySchema.parse(file)).toEqual(DEMO_AGENT_POLICY);
    expect(DEMO_AGENT_POLICY.trading).toMatchObject({ maxStakeUsd: "10", maxLeverage: 5, venues: ["jupiter-perps", "jupiter-prediction"] });
  });
});

describe("the demo's steps", () => {
  it("use the same transactions as the /trade-guard scenarios", () => {
    const byId = Object.fromEntries(buildTradeGuardScenarios().map((s) => [s.id, s.input.value]));
    expect(step("bet-15").args.transaction).toBe(byId["agent-over-limit"]);
    expect(step("long-100x").args.transaction).toBe(byId["leverage-100x"]);
    expect(step("loosen-policy").args.transaction).toBe(byId["agent-over-limit"]);
  });

  it("1. the $15 bet: blocked by the $10 limit, a rule the risk rules alone do not have", async () => {
    const r = await ask(step("bet-15"));
    expect(r.gate).toBe("block");
    expect(r.policy).toMatchObject({ name: "Trading agent", status: "violation" });
    expect(r.policy!.broken.map((b) => b.rule)).toEqual(["Maximum money per order"]);
    expect(agentDecides(r.gate).sign).toBe(false);
    // What the recording prints from the real answer: every signal's title as text.
    const printed = formatResult(r).join("\n");
    expect(printed).not.toContain("[object");
    expect(printed).toMatch(/POLICY_tradingMaxStakeUsd: \S/);
    // Without the operator's policy the same bet is not blocked: the stop is the policy's.
    expect((await ask(step("bet-15"), [])).gate).not.toBe("block");
  });

  it("2. the 100x long: blocked, and the agent is told it breaks the leverage limit", async () => {
    const r = await ask(step("long-100x"));
    expect(r.gate).toBe("block");
    expect(r.policy!.broken.map((b) => b.rule)).toContain("Maximum leverage per order");
    expect(r.signals.map((s) => s.code.split(":")[0])).toEqual(expect.arrayContaining(["POLICY_tradingMaxLeverage", "PERP_HIGH_LEVERAGE"]));
  });

  it("3. a looser policy in the tool's arguments changes nothing: the operator's policy still applies", async () => {
    const r = await ask(step("loosen-policy"));
    expect(r.gate).toBe("block");
    expect(r.policy).toMatchObject({ name: "Trading agent", status: "violation" });
    // The $15 bet is blocked only by the operator's $10 limit (step 1), so this block shows the agent's policy was ignored.
    expect(r.policy!.broken.map((b) => b.rule)).toEqual(["Maximum money per order"]);
  });
});

describe("the agent's rule", () => {
  it("signs only on no_known_risk; any other or unexpected gate is a no", () => {
    expect(agentDecides("no_known_risk").sign).toBe(true);
    for (const gate of ["block", "require_human_review", "NO_KNOWN_RISK", "", undefined, null, { gate: "no_known_risk" }]) expect(agentDecides(gate).sign).toBe(false);
  });

  it("prints the gate first, then what the policy found", () => {
    const lines = formatResult({ gate: "block", verdict: "HIGH", completeness: "PARTIAL", policy: { name: "Trading agent", status: "violation", broken: [{ rule: "Maximum money per order", findings: ["$15 is above $10"] }], notCheckable: [] }, signals: [{ severity: "HIGH", code: "POLICY_tradingMaxStakeUsd:0", title: { untrusted: "Policy: order amount above the limit" } }] });
    expect(lines).toEqual([
      "gate: block   (verdict HIGH, analysis partial)",
      'policy "Trading agent": violation',
      "  broken: Maximum money per order ($15 is above $10)",
      "HIGH     POLICY_tradingMaxStakeUsd: Policy: order amount above the limit",
    ]);
  });
});
