import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSecurityAgent, TOOL_BUDGET, type CreateMessage } from "@/lib/ai/agent";
import { getAiStatus, recordAiFailure, recordAiSuccess, resetAiStatus } from "@/lib/ai/status";
import type { SecurityDataProvider } from "@/lib/ai/tools";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { buildDemoTransaction, buildDemoWalletScan } from "@/lib/demo/scenario";
import { chatRequestSchema } from "@/lib/validation/schemas";

// Audit 2026-10-18: AI-003 (unbounded, parallel tool calls behind the chat route's 8/min limit) and AI-005 (an empty
// message, which the provider answers with a 400, marked AI "unavailable" for every visitor of the process).

const MINT = "So11111111111111111111111111111111111111112";

function provider() {
  const scan = buildDemoWalletScan();
  const analyzeToken = vi.fn(async () => scan.tokens[0].report!);
  const p: SecurityDataProvider = {
    mode: "demo",
    wallet: scan.snapshot.address,
    getWalletScan: async () => scan,
    analyzeToken,
    analyzeTransaction: async () => buildDemoTransaction().analysis,
    inspect: async () => {
      throw new Error("not in demo");
    },
  };
  return { p, analyzeToken };
}

const message = (content: unknown[], stop_reason: string) => ({ id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-5", content, stop_reason, stop_details: null }) as unknown as Anthropic.Beta.BetaMessage;

/** A model that asks for `perStep` analyze_token calls on each of `steps` steps, then answers. */
function greedyModel(perStep: number, steps: number) {
  let step = 0;
  const seen: Array<Array<{ is_error?: boolean; content: string }>> = [];
  const create: CreateMessage = async (params) => {
    const last = params.messages[params.messages.length - 1];
    if (Array.isArray(last.content) && last.content.some((b) => (b as { type?: string }).type === "tool_result")) seen.push(last.content as never);
    if (step++ >= steps) return message([{ type: "text", text: "done" }], "end_turn");
    return message(Array.from({ length: perStep }, (_, i) => ({ type: "tool_use", id: `t${step}-${i}`, name: "analyze_token", input: { mint: MINT } })), "tool_use");
  };
  return { create, seen };
}

beforeEach(() => {
  resetRateLimits();
  resetAiStatus();
});
afterEach(() => vi.unstubAllEnvs());

describe("AI-003 — the chat agent's tool budget", () => {
  it(`40 analyze_token calls per step for 5 steps run at most ${TOOL_BUDGET.heavyPerRequest} analyses (was 200)`, async () => {
    const { p, analyzeToken } = provider();
    const m = greedyModel(40, 5);
    const r = await runSecurityAgent([{ role: "user", content: "check every token" }], p, { createMessage: m.create });
    expect(r.available).toBe(true);
    expect(analyzeToken).toHaveBeenCalledTimes(TOOL_BUDGET.heavyPerRequest);
    // Every tool_use still got a result; the refused ones are errors that tell the model why.
    expect(m.seen[0]).toHaveLength(40);
    expect(m.seen[0].filter((b) => b.is_error).length).toBe(40 - TOOL_BUDGET.heavyPerRequest);
    expect(m.seen[0].find((b) => b.is_error)!.content).toMatch(/Tool not run/);
  });

  it("tool runs count against the limit of the route they stand in for (analyze_token → /api/token, 20/min per client)", async () => {
    const { p, analyzeToken } = provider();
    // The client already used its 20 /api/token calls this minute.
    const { checkRateLimitShared } = await import("@/lib/api/rate-limit");
    for (let i = 0; i < 20; i++) await checkRateLimitShared("token:1.2.3.4", 20, 60_000);
    const m = greedyModel(1, 1);
    await runSecurityAgent([{ role: "user", content: "check" }], p, { createMessage: m.create, clientKey: "1.2.3.4" });
    expect(analyzeToken).not.toHaveBeenCalled();
    expect(m.seen[0][0]).toMatchObject({ is_error: true, content: expect.stringContaining("rate limited") });
  });
});

describe("AI-005 — one client's bad request cannot mark AI unavailable", () => {
  it("an empty (or blank) chat message is refused by the schema, before any provider call", () => {
    expect(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "" }] }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "   " }] }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "hi" }] }).success).toBe(true);
  });

  it("a 400/404/413/422 from the provider leaves the status; 5xx, 429, timeouts and network errors mark it UNAVAILABLE", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", `sk-ant-test-${"x".repeat(20)}`);
    const apiError = (status: number) => Anthropic.APIError.generate(status, { error: { type: "x", message: "m" } }, "m", new Headers());
    recordAiSuccess();
    for (const s of [400, 404, 413, 422]) {
      recordAiFailure(apiError(s));
      expect(getAiStatus(), String(s)).toBe("READY");
    }
    for (const e of [apiError(500), apiError(529), apiError(429), apiError(408), new Error("fetch failed")]) {
      recordAiSuccess();
      recordAiFailure(e);
      expect(getAiStatus()).toBe("UNAVAILABLE");
    }
  });
});
