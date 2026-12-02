import { readFileSync } from "node:fs";
import path from "node:path";
import { metric } from "@vercel/functions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { recordAnalysis, recordMetric } from "@/lib/api/metrics";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { ok } from "@/lib/api/response";
import { RPC_FAILURES_TO_OPEN, rpcCall } from "@/lib/solana/client";

vi.mock("@vercel/functions", () => ({ metric: vi.fn() }));
const emitted = () => vi.mocked(metric).mock.calls.map(([name, value, tags]) => ({ name, value, tags }));
const req = (ip = "10.6.6.6") => new Request("https://presign-app.vercel.app/api/x", { method: "POST", headers: { "x-forwarded-for": ip } });

beforeEach(() => {
  vi.mocked(metric).mockReset();
  resetRateLimits();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Plan A3-13: latency and outcome per route, analysis completeness, RPC failures; bounded tags, never a person or a request.
describe("operational metrics (plan A3-13)", () => {
  it("every route records its outcome and latency, tagged by route and outcome class", async () => {
    const route = (name: string, h: () => Promise<Response>, limit = 10) => withApi({ name, limit, windowMs: 60_000 }, h);
    await route("t-ok", async () => ok({}))(req());
    await route("t-400", async () => (z.object({ a: z.string() }).parse({}), ok({})))(req());
    await route("t-409", async () => { throw new AppError("SECURITY_BLOCK", "no"); })(req());
    await route("t-500", async () => { throw new Error("boom 0xdeadbeef"); })(req());
    const limited = route("t-429", async () => ok({}), 1);
    await limited(req("10.6.6.7"));
    await limited(req("10.6.6.7"));
    const requests = emitted().filter((m) => m.name === "api.requests").map((m) => m.tags);
    expect(requests).toEqual([
      { route: "t-ok", outcome: "ok" },
      { route: "t-400", outcome: "client_error" },
      { route: "t-409", outcome: "client_error" },
      { route: "t-500", outcome: "server_error" },
      { route: "t-429", outcome: "ok" },
      { route: "t-429", outcome: "rate_limited" },
    ]);
    const durations = emitted().filter((m) => m.name === "api.duration_ms");
    expect(durations).toHaveLength(6);
    for (const d of durations) expect(d.value).toBeGreaterThanOrEqual(0);
  });

  it("health checks are not counted (uptime monitors call them all the time)", async () => {
    await withApi({ name: "health", limit: 60, windowMs: 60_000 }, async () => ok({}))(req());
    expect(emitted()).toEqual([]);
  });

  it("a finished analysis records its kind, completeness and verdict; one without a verdict records nothing", () => {
    recordAnalysis("transaction", performance.now(), { level: "HIGH", status: "PARTIAL" });
    recordAnalysis("multisig", performance.now(), null);
    expect(emitted().map((m) => [m.name, m.tags])).toEqual([
      ["analysis.completed", { kind: "transaction", status: "PARTIAL", risk: "HIGH" }],
      ["analysis.duration_ms", { kind: "transaction", status: "PARTIAL", risk: "HIGH" }],
    ]);
    for (const f of ["app/api/transaction/analyze/route.ts", "app/api/multisig/inspect/route.ts", "app/api/presign/signing/analyze/route.ts"]) {
      expect(readFileSync(path.join(import.meta.dirname, "../..", f), "utf8"), f).toMatch(/recordAnalysis\("(transaction|multisig|presign)", startedAt, /);
    }
  });

  it("tag values that could identify someone or carry free text are dropped, and a failing metric never breaks a request", () => {
    // A 32-character address (as short as Solana addresses get) passes the length limit: only the address check drops it.
    recordMetric("x", 1, { ok: "fine_value", wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", short: "11111111111111111111111111111111", msg: "error: something with spaces", long: "a".repeat(41), url: "https://evil.example/x" });
    expect(emitted()[0].tags).toEqual({ ok: "fine_value" });
    recordMetric("x", Number.NaN);
    expect(emitted()).toHaveLength(1);
    vi.mocked(metric).mockImplementation(() => { throw new RangeError("too big"); });
    expect(() => recordMetric("x", 1)).not.toThrow();
  });

  it("RPC: a provider's failures and its circuit opening are counted; calls that skip an open circuit are not", async () => {
    vi.stubEnv("HELIUS_API_KEY", "test-helius-key");
    vi.stubEnv("SOLANA_CLUSTER", "mainnet-beta");
    vi.stubEnv("SOLANA_DISABLE_PUBLIC_FALLBACK", "false");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("helius")) throw new TypeError("fetch failed");
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: 1 }));
    }));
    for (let i = 0; i < RPC_FAILURES_TO_OPEN + 4; i++) await rpcCall("getLatestBlockhash", [], { retries: 0 });
    const rpc = emitted().filter((m) => m.name.startsWith("rpc."));
    expect(rpc.filter((m) => m.name === "rpc.provider_failed")).toHaveLength(RPC_FAILURES_TO_OPEN);
    expect(rpc.filter((m) => m.name === "rpc.circuit_opened")).toEqual([{ name: "rpc.circuit_opened", value: 1, tags: { provider: "helius" } }]);
  });
});
