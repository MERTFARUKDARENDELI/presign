import { readFileSync } from "node:fs";
import path from "node:path";
import { VersionedTransaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as analyzeRoute } from "@/app/api/transaction/analyze/route";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { parsePolicyFile } from "@/lib/policy/file";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionEffects } from "@/lib/transaction/types";
import { createHandler, type Fetch } from "@/mcp/protocol";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// The agent gate end to end (Trade Guard): an agent calls the MCP tool presign_verify_transaction; the MCP server adds the
// operator's policy file (the one in docs/guides/trading-agent-policy.md) and calls the real POST /api/transaction/analyze;
// the route decodes, simulates (mocked), rates and checks the orders Jupiter's API built. Only the RPC edge is mocked.
vi.mock("@/lib/transaction/simulate", async (importOriginal) => ({ ...(await importOriginal<object>()), simulateTransaction: vi.fn(), resolveLookupTables: vi.fn(), fetchExecutedTransaction: vi.fn() }));
vi.mock("@/lib/solana/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcCall: vi.fn(async (method: string) => {
    if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
    throw new Error(`unexpected rpc ${method}`);
  }),
}));

type Order = keyof typeof perps.api;
// A Windows checkout (core.autocrlf) may have CRLF line endings.
const guide = readFileSync(path.join(__dirname, "../../docs/guides/trading-agent-policy.md"), "utf8").replace(/\r\n/g, "\n");
const operatorPolicies = parsePolicyFile(guide.match(/```json\n([\s\S]*?)\n```/)![1]);
const effects: TransactionEffects = { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1_000, slot: 101, preStateSlot: 100, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [], tokenChanges: [], accountChanges: [], notes: [] };

/** The MCP server's fetch, answered by the route handler itself. */
const apiFetch: Fetch = async (url, init) => analyzeRoute(new Request(String(url), { method: init?.method, headers: { ...(init?.headers as Record<string, string>), "x-forwarded-for": "10.7.7.7" }, body: init?.body }));

async function verify(order: Order, extraArgs: Record<string, unknown> = {}, policies = operatorPolicies) {
  const o = perps.api[order];
  vi.mocked(resolveLookupTables).mockResolvedValue(o.loadedAddresses as Awaited<ReturnType<typeof resolveLookupTables>>);
  const handle = createHandler("http://presign.test", apiFetch, policies);
  const res = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "presign_verify_transaction", arguments: { transaction: o.response.serializedTxBase64, ...extraArgs } } });
  const result = res!.result as { isError: boolean; content: Array<{ text: string }>; structuredContent: { gate: string; verdict: string; policy: { name: string; status: string; broken: Array<{ rule: string; findings: string[] }>; notCheckable: string[] } | null; signals: Array<{ code: string; severity: string }> } };
  expect(result.isError, result.content[0]?.text).toBe(false);
  return result.structuredContent;
}

const decodeApi = (order: Order) => decodeTransaction(VersionedTransaction.deserialize(Buffer.from(perps.api[order].response.serializedTxBase64, "base64")), { loadedAddresses: perps.api[order].loadedAddresses, verifiedPrecompiles: true });
/** When the Pyth price an order carries was published (the time the test pretends the analysis runs at, 2 s later). */
const signedAt = (order: Order) => decodeApi(order).priceReferences![0].publishedAtMs;
/** What a simulation reports: the order's instruction calls the Token program (as it does to move collateral). */
function simulatedCalls(order: Order) {
  const d = decodeApi(order);
  const perpIx = d.instructions.find((i) => i.programName === "Jupiter Perpetuals")!.index;
  const token = d.accounts.findIndex((a) => a.address === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  return [{ index: perpIx, instructions: [{ programIdIndex: token, accounts: [], data: "", stackHeight: 2 }] }];
}

beforeEach(() => {
  resetRateLimits();
  // A simulation that reports the order's program calls: the Doves price updates in front of an order place none, so the
  // policy sees every order. (With innerInstructions null their calls are unknown and every trading rule is unverifiable.)
  vi.mocked(simulateTransaction).mockImplementation(async (tx) => ({ effects, effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: simulatedCalls((Object.keys(perps.api) as Order[]).find((k) => perps.api[k].response.serializedTxBase64 === Buffer.from(tx.serialize()).toString("base64"))!) }));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("MCP agent gate with the guide's trading policy", () => {
  it("when the simulation does not report the calls the oracle updates make, no trading limit counts as met", async () => {
    vi.mocked(simulateTransaction).mockResolvedValue({ effects, effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: null });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(signedAt("short5-btc") + 2_000);
    const r = await verify("short5-btc");
    expect(r.policy).toMatchObject({ status: "unverifiable", broken: [] });
    expect(r.policy!.notCheckable).toContain("Maximum leverage per order");
    expect(r.gate).toBe("require_human_review");
  });

  it("the 100x long Jupiter's API built is blocked, and the agent is told which limits it breaks", async () => {
    const r = await verify("long100-usdc");
    expect(r.gate).toBe("block");
    expect(r.policy).toMatchObject({ name: "Trading agent", status: "violation" });
    expect(r.policy!.broken.map((b) => b.rule)).toContain("Maximum leverage per order");
    expect(r.policy!.notCheckable).toContain("Orders carry a price limit"); // no signed price, no oracle read (the RPC refuses it)
    expect(r.signals.map((s) => s.code)).toEqual(expect.arrayContaining([expect.stringMatching(/^POLICY_tradingMaxLeverage/), expect.stringMatching(/^PERP_HIGH_LEVERAGE/)]));
  });

  it("an order inside every limit, with a current signed price, passes the policy", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(signedAt("short5-btc") + 2_000);
    const r = await verify("short5-btc");
    expect(r.policy).toMatchObject({ name: "Trading agent", status: "compliant", broken: [], notCheckable: [] });
    expect(r.gate).toBe("no_known_risk"); // the simulation is mocked with no balance change; the order alone raises nothing
  });

  it("the agent cannot loosen or replace the operator's policy through the tool's arguments", async () => {
    const lenient = { version: 1, name: "Anything goes", trading: { maxLeverage: 1000 } };
    const r = await verify("long100-usdc", { policy: lenient, trading: { maxLeverage: 1000 } });
    expect(r.gate).toBe("block");
    expect(r.policy).toMatchObject({ name: "Trading agent", status: "violation" });
  });

  it("without an operator policy only the risk rules speak: the 100x long is still not signable", async () => {
    const r = await verify("long100-usdc", {}, []);
    expect(r.policy).toBeNull();
    expect(r.gate).toBe("block"); // PERP_HIGH_LEVERAGE is HIGH from 50x
  });
});
