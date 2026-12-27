// PRESIGN_ONLY_RPC_URL (plan 2.3): a self-hosted Presign connects to its organization's RPC and to nothing else, also
// when every other service is configured. Each test runs with all of them configured and records where requests go.
// The same on the real server, with every outside connection recorded: scripts/e2e/own-rpc-only.mjs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { configuredKey } from "@/lib/ai/client";
import { diagnoseGemini, geminiKey, geminiKeyHeldBack } from "@/lib/ai/gemini";
import { diagnoseAi, resetAiStatus } from "@/lib/ai/status";
import { queueAlert } from "@/lib/api/alerts";
import { sharedStoreConfig, singleUseMode } from "@/lib/api/shared-store";
import { onlyRpc } from "@/lib/outbound";
import { rpcCall } from "@/lib/solana/client";
import { getRpcProviders } from "@/lib/solana/config";
import { getRugcheckReport } from "@/lib/token/rugcheck";
import { analyzeToken } from "@/lib/token/scanner";
import { verifiedBuildStatus } from "@/lib/verify/upgrade";
import { MINT, parsedMint, WALLET } from "../helpers/fixtures";

const OWN = "http://rpc.example.internal:8899/";
const mint = () => MINT.toBase58();
let asked: string[] = [];

/** Everything an operator can configure, with values that would work. */
function everythingConfigured(only: string) {
  const settings = {
    PRESIGN_ONLY_RPC_URL: only,
    SOLANA_CLUSTER: "mainnet",
    HELIUS_API_KEY: "test-helius",
    SOLANA_FALLBACK_RPC_URL: "https://other-rpc.example",
    SOLANA_DISABLE_PUBLIC_FALLBACK: "false",
    RUGCHECK_DISABLED: "false",
    OTTERSEC_DISABLED: "false",
    ANTHROPIC_API_KEY: `sk-ant-${"t".repeat(30)}`,
    GEMINI_API_KEY: "test-gemini",
    GEMINI_PAID_TIER: "true",
    UPSTASH_REDIS_REST_URL: "https://store.example",
    UPSTASH_REDIS_REST_TOKEN: "test-store",
    PRESIGN_ALERT_WEBHOOK_URL: "https://hooks.example/x",
  };
  for (const [k, v] of Object.entries(settings)) vi.stubEnv(k, v);
}

/** One use of each outside service. */
async function useEverything() {
  await rpcCall("getSlot", [], { retries: 0 }).catch(() => undefined);
  await getRugcheckReport(mint(), "summary");
  await verifiedBuildStatus(WALLET.toBase58());
  await diagnoseAi();
  await diagnoseGemini();
  queueAlert("error", `test.${Math.random()}`, {});
  await healthRoute(new Request("https://presign.example.internal/api/health", { headers: { "x-forwarded-for": "10.9.9.9" } }));
}

beforeEach(() => {
  asked = [];
  resetAiStatus();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    asked.push(url.host);
    if (url.host === "rpc.example.internal:8899") {
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      if (method === "getAssetBatch") return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } });
      if (method === "getMultipleAccounts") return Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: (params[0] as string[]).map(() => parsedMint({})) } });
      return Response.json({ jsonrpc: "2.0", id: 1, result: method === "getSlot" ? 1 : [] });
    }
    return Response.json({}, { status: 503 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("one RPC and nothing else", () => {
  it("with every other service configured, only the organization's RPC is contacted", async () => {
    everythingConfigured(OWN);
    await useEverything();
    expect([...new Set(asked)]).toEqual(["rpc.example.internal:8899"]);
  });

  it("control: without the setting, the same calls do reach the other services", async () => {
    everythingConfigured("");
    await useEverything();
    expect(asked).toEqual(expect.arrayContaining(["mainnet.helius-rpc.com", "api.rugcheck.xyz", "verify.osec.io", "api.anthropic.com", "generativelanguage.googleapis.com", "store.example", "hooks.example"]));
  });

  it("when that RPC fails there is no second provider: the call fails", async () => {
    everythingConfigured(OWN);
    vi.stubGlobal("fetch", async (url: string) => (asked.push(new URL(url).host), Response.json({}, { status: 401 })));
    await expect(rpcCall("getSlot", [], { retries: 0 })).rejects.toThrow();
    expect(asked).toEqual(["rpc.example.internal:8899"]);
  });

  it.each(["rpc.example.internal", "ftp://rpc.example.internal", "https://user:pass@rpc.example.internal", "https://api.mainnet.solana.com", "off", "false"])("an unusable value (%s) contacts nothing at all; it does not switch the others back on", async (value) => {
    everythingConfigured(value);
    expect(onlyRpc()).toEqual({ state: "INVALID" });
    await useEverything();
    expect(asked).toEqual([]);
    expect(() => getRpcProviders()).toThrow(/PRESIGN_ONLY_RPC_URL is not a usable RPC address/);
  });

  it("keys and stores of the services that are off are not used, and single use needs one declared instance", () => {
    everythingConfigured(OWN);
    vi.stubEnv("NODE_ENV", "production");
    expect([configuredKey(), geminiKey(), geminiKeyHeldBack(), sharedStoreConfig()]).toEqual([null, null, false, null]);
    expect(singleUseMode()).toBe("refused");
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "true");
    expect(singleUseMode()).toBe("memory");
  });
});

describe("what people see", () => {
  it("checks that did not run are reported as missing, never as passed", async () => {
    everythingConfigured(OWN);
    const report = await analyzeToken(mint());
    expect(report.risk.status).toBe("PARTIAL");
    expect(report.risk.level).not.toBe("SAFE");
    for (const source of ["RUGCHECK", "HELIUS_DAS"]) expect(report.risk.sources).toContainEqual(expect.objectContaining({ source, status: "FAILED" }));
  });

  it("/api/health says so, without the address", async () => {
    const health = async () => {
      const text = await (await healthRoute(new Request("https://presign.example.internal/api/health", { headers: { "x-forwarded-for": "10.9.9.8" } }))).text();
      expect(text).not.toContain("rpc.example.internal");
      return (JSON.parse(text) as { data: Record<string, unknown> }).data;
    };
    everythingConfigured(OWN);
    expect(await health()).toMatchObject({ onlyRpc: "OK", helius: false, publicRpcFallback: false, rugcheck: false, verifiedBuilds: false, ai: "NOT_CONFIGURED", aiBackup: false, alertWebhook: false, sharedStore: { configured: false } });
    everythingConfigured("nonsense");
    expect(await health()).toMatchObject({ onlyRpc: "INVALID" });
    everythingConfigured("");
    expect(await health()).toMatchObject({ onlyRpc: "OFF", helius: true, rugcheck: true });
  });
});
