import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { resetAlerts } from "@/lib/api/alerts";
import { AppError } from "@/lib/api/errors";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { openRpcCircuits, RPC_FAILURES_TO_OPEN, RPC_OPEN_MS, rpcCall } from "@/lib/solana/client";

// Plan A3-11: an RPC provider that is down is skipped for a while instead of costing every call its timeout and
// retries; a provider that answers, even with an error, is up.

type Reply = Response | Error | unknown;
let helius: () => Reply;
let fallback: () => Reply;
let calls: string[];

beforeEach(() => {
  vi.stubEnv("HELIUS_API_KEY", "test-helius-key");
  vi.stubEnv("SOLANA_CLUSTER", "mainnet-beta");
  vi.stubEnv("SOLANA_DISABLE_PUBLIC_FALLBACK", "false");
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  calls = [];
  helius = () => ({ value: "helius" });
  fallback = () => ({ value: "fallback" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://hooks.example.com/")) {
      calls.push("alert");
      return new Response("ok");
    }
    const isHelius = url.includes("helius");
    calls.push(isHelius ? "helius" : "fallback");
    const r = isHelius ? helius() : fallback();
    if (r instanceof Response) return r;
    if (r instanceof Error) throw r;
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: r }), { status: 200 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// A method no caller can make slow (no caller-chosen parameters): its timeouts and 5xx count.
const call = () => rpcCall<{ value: string }>("getLatestBlockhash", [{ commitment: "confirmed" }], { retries: 0 });
const down = () => new TypeError("fetch failed");

describe("RPC circuit breaker (plan A3-11)", () => {
  it("after repeated transport failures Helius is skipped: calls go straight to the fallback", async () => {
    helius = down;
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) expect((await call()).result.value).toBe("fallback");
    expect(calls.filter((c) => c === "helius")).toHaveLength(RPC_FAILURES_TO_OPEN);
    expect(openRpcCircuits()).toEqual(["helius"]);
    calls = [];
    for (let i = 0; i < 10; i++) expect((await call()).result.value).toBe("fallback");
    expect(calls).toEqual(new Array(10).fill("fallback"));
  });

  it("after the open period one probe is let through: an answer closes the circuit, a failure reopens it", async () => {
    helius = down;
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) await call();
    vi.setSystemTime(Date.now() + RPC_OPEN_MS + 1);
    calls = [];
    await call(); // the probe fails: open again at once, no second chance
    expect(calls).toEqual(["helius", "fallback"]);
    expect(openRpcCircuits()).toEqual(["helius"]);
    calls = [];
    await call();
    expect(calls).toEqual(["fallback"]);
    vi.setSystemTime(Date.now() + RPC_OPEN_MS + 1);
    helius = () => ({ value: "helius" });
    expect((await call()).result.value).toBe("helius");
    expect(openRpcCircuits()).toEqual([]);
  });

  it("with every provider down, calls fail at once as unavailable, without a request", async () => {
    helius = down;
    fallback = () => new Response("down", { status: 503 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) await expect(call()).rejects.toBeInstanceOf(AppError);
    expect(openRpcCircuits().sort()).toEqual(["fallback", "helius"]);
    calls = [];
    await expect(call()).rejects.toMatchObject({ code: "RPC_ERROR", message: expect.stringMatching(/currently unavailable/) });
    expect(calls).toEqual([]);
  });

  it("a provider that answers is up: rate limits, rejected requests and missing methods never open its circuit", async () => {
    helius = () => new Response("slow down", { status: 429 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN * 2; i++) await call();
    helius = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } }), { status: 200 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN * 2; i++) await call();
    helius = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }), { status: 200 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN * 2; i++) await expect(call()).rejects.toMatchObject({ code: "RPC_ERROR" });
    expect(openRpcCircuits()).toEqual([]);
  });

  it("failures must be in a row: an answer in between resets the count", async () => {
    for (let i = 0; i < RPC_FAILURES_TO_OPEN * 3; i++) {
      helius = i % RPC_FAILURES_TO_OPEN === RPC_FAILURES_TO_OPEN - 1 ? () => ({ value: "helius" }) : down;
      await call();
    }
    expect(openRpcCircuits()).toEqual([]);
  });

  it("opening a circuit alerts the operator once, and /api/health names the provider, never its URL or key", async () => {
    resetAlerts();
    resetRateLimits();
    vi.stubEnv("PRESIGN_ALERT_WEBHOOK_URL", "https://hooks.example.com/presign");
    helius = down;
    for (let i = 0; i < RPC_FAILURES_TO_OPEN + 3; i++) await call();
    const alerts = calls.filter((c) => c === "alert");
    expect(alerts).toHaveLength(1);
    const res = await healthRoute(new Request("https://presign-app.vercel.app/api/health", { headers: { "x-forwarded-for": "10.7.7.7" } }));
    const text = await res.text();
    expect(JSON.parse(text).data.rpcCircuitsOpen).toEqual(["helius"]);
    expect(text).not.toMatch(/test-helius-key|helius-rpc\.com/);
  });

  it("a heavy query a caller can steer cannot switch a provider off for everyone: its timeouts and 5xx never count", async () => {
    const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    // A method that carries an unsent transaction has no public fallback (audit 2026-12-25, AUD-02): it fails instead.
    const heavy = (method: string) => rpcCall(method, ["x"], { retries: 0 }).catch(() => null);
    helius = timeout;
    // Every method whose parameters a caller chooses, the usually cheap ones too (getSignatureStatuses can search history).
    for (const method of ["simulateTransaction", "getMultipleAccounts", "getAccountInfo", "getSignaturesForAddress", "getProgramAccounts", "getSignatureStatuses", "getBalance", "getFeeForMessage", "isBlockhashValid"]) for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) await heavy(method);
    helius = () => new Response("gateway timeout", { status: 504 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN * 2; i++) await heavy("getMultipleAccounts");
    expect(openRpcCircuits()).toEqual([]);
    // The same timeouts on a method without caller-chosen parameters do mean the provider is struggling.
    helius = timeout;
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) await call();
    expect(openRpcCircuits()).toEqual(["helius"]);
  });

  it("a network failure counts on any method: no request content can cause one", async () => {
    helius = down;
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) await rpcCall("getProgramAccounts", ["x"], { retries: 0 });
    expect(openRpcCircuits()).toEqual(["helius"]);
  });

  it("a rejected key (HTTP 401) counts: the provider cannot serve anything until it changes", async () => {
    helius = () => new Response("unauthorized", { status: 401 });
    for (let i = 0; i < RPC_FAILURES_TO_OPEN; i++) expect((await call()).result.value).toBe("fallback");
    expect(openRpcCircuits()).toEqual(["helius"]);
  });
});
