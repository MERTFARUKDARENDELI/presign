import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chatRoute } from "@/app/api/ai/chat/route";
import { POST as explainRoute } from "@/app/api/presign/signing/explain/route";
import { resetAiStatus } from "@/lib/ai/status";
import { aiDailyCap, takeGlobalCap, withApi } from "@/lib/api/handler";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { explainSigningFindings } from "@/lib/presign/explain";
import type { SigningFindings } from "@/lib/presign/types";

// Security review 2026-11-30 of the OPS-001 fix: the global AI cap was counted in withApi, before validation and the
// origin, session and findings checks. One client (8 requests a minute, about 11,500 a day) could use the 2,000-a-day
// cap up with requests that were refused anyway, and switch AI explanations off for everyone. The cap is now taken
// right before a provider call, and only then.

const HOST = "presign.example";
const FAKE_KEY = `sk-ant-test-${"x".repeat(40)}`;
let n = 0;
function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  n++;
  return new Request(`https://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "content-type": "application/json", "x-forwarded-for": `10.91.${Math.floor(n / 250)}.${n % 250}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Whether the AI cap still has room. Takes one use, so call it last. */
async function capHasRoom(): Promise<boolean> {
  try {
    await takeGlobalCap(aiDailyCap());
    return true;
  } catch {
    return false;
  }
}

const anthropicReply = () =>
  new Response(
    JSON.stringify({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text: "Here is what the deterministic checks found." }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const chat = (content: string) => ({ messages: [{ role: "user", content }], demo: true });

const validFindings = (): SigningFindings => ({
  type: "TRANSACTION",
  application: "x",
  domain: null,
  riskLevel: "MEDIUM",
  riskScore: 50,
  analysisStatus: "COMPLETE",
  technicalValidation: "VALID",
  signals: [{ code: "TX_TOKEN_OUTFLOW", severity: "MEDIUM", title: "Tokens leave", description: "d" }],
  whatHappens: [],
  assetMovements: [],
  authorityChanges: [],
  programs: [],
  simulation: "",
  multisig: [],
});

beforeEach(() => {
  resetRateLimits();
  resetAiStatus();
  vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "1");
  vi.stubEnv("PRESIGN_AI_DAILY_LIMIT", "1");
  vi.stubEnv("GEMINI_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the global AI cap counts only requests that reach a provider", () => {
  it("invalid chat requests (bad JSON, an empty message, no messages) never touch the cap or the provider", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    for (const body of ["not json", chat(""), { messages: [] }]) {
      expect((await chatRoute(post("/api/ai/chat", body))).status, JSON.stringify(body)).toBe(400);
    }
    expect(f).not.toHaveBeenCalled();
    expect(await capHasRoom()).toBe(true);
  });

  it("explain requests refused by the origin, body or findings-token checks never touch the cap or the provider", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    expect((await explainRoute(post("/api/presign/signing/explain", {}, { origin: "https://evil.example" }))).status).toBe(409);
    expect((await explainRoute(post("/api/presign/signing/explain", "{}"))).status).toBe(400);
    expect((await explainRoute(post("/api/presign/signing/explain", { findingsToken: "forged", findings: {} }))).status).toBeGreaterThanOrEqual(400);
    expect(f).not.toHaveBeenCalled();
    expect(await capHasRoom()).toBe(true);
  });

  it("explanations of requests Presign could not validate never count (no provider is asked)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    for (let i = 0; i < 3; i++) {
      const r = await explainSigningFindings({ technicalValidation: "INVALID" } as unknown as SigningFindings);
      expect(r.unavailableReason).toBe("NOT_APPLICABLE");
    }
    expect(f).not.toHaveBeenCalled();
    expect(await capHasRoom()).toBe(true);
  });

  it("an explanation that reaches the provider takes the cap; the next is refused (RATE_LIMITED) before any provider call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    await explainSigningFindings(validFindings());
    expect(f).toHaveBeenCalledTimes(1);
    await expect(explainSigningFindings(validFindings())).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("an explanation with no AI key and no backup asks no provider and does not count", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    const r = await explainSigningFindings(validFindings());
    expect(r.unavailableReason).toBe("NOT_CONFIGURED");
    expect(f).not.toHaveBeenCalled();
    expect(await capHasRoom()).toBe(true);
  });

  it("a valid chat request with no AI key gets the deterministic fallback and does not count", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const r = await chatRoute(post("/api/ai/chat", chat("hi")));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { data: { unavailableReason: string } }).data.unavailableReason).toBe("NOT_CONFIGURED");
    expect(await capHasRoom()).toBe(true);
  });

  it("a chat request that reaches the model takes the cap; the next is refused with 429 and Retry-After before any provider call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    const f = vi.fn(async () => anthropicReply());
    vi.stubGlobal("fetch", f);
    const first = await chatRoute(post("/api/ai/chat", chat("hi")));
    expect(first.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    const second = await chatRoute(post("/api/ai/chat", chat("hi again")));
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await second.text()).toContain("daily capacity");
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("takeGlobalCap inside a withApi route", () => {
  it("a used-up cap answers 429 with Retry-After", async () => {
    const route = withApi({ name: "cap-test", limit: 100, windowMs: 60_000 }, async () => {
      await takeGlobalCap({ name: "cap-test", limit: 1, windowMs: 60_000 });
      return new Response("ok");
    });
    expect((await route(post("/api/x", {}))).status).toBe(200);
    const refused = await route(post("/api/x", {}));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});
