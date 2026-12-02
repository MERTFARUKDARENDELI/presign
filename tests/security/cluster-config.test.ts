import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as diagnoseRoute } from "@/app/api/ai/diagnose/route";
import { GET as healthRoute } from "@/app/api/health/route";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { clusterConfigError, getCluster, getRpcProviders } from "@/lib/solana/config";

// Audit 2026-10-18: CONFIG-001 (SOLANA_CLUSTER=testnet or a typo silently meant mainnet-beta) and OPS-007 (the
// operator's "Verify AI" check was offered to every public visitor; the diagnose endpoint had no global cap).

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimits();
});

describe("CONFIG-001 — an unsupported cluster is an error, never mainnet", () => {
  it.each(["testnet", "localnet", "mainnet", "devnett", "Mainnet Beta"])("SOLANA_CLUSTER=%j: getCluster refuses (503 NOT_CONFIGURED), no RPC provider is built", (value) => {
    vi.stubEnv("SOLANA_CLUSTER", value);
    expect(clusterConfigError()).toMatch(/unsupported value/);
    expect(() => getCluster()).toThrow(expect.objectContaining({ code: "NOT_CONFIGURED", details: { reason: "INVALID_CLUSTER" } }));
    expect(() => getRpcProviders()).toThrow(/unsupported value/);
  });

  it("unset means the documented default (mainnet-beta); devnet and mainnet-beta are accepted, case and spaces aside", () => {
    vi.stubEnv("SOLANA_CLUSTER", "");
    expect(getCluster()).toBe("mainnet-beta");
    vi.stubEnv("SOLANA_CLUSTER", " Devnet ");
    expect(getCluster()).toBe("devnet");
    vi.stubEnv("SOLANA_CLUSTER", "mainnet-beta");
    expect(getCluster()).toBe("mainnet-beta");
  });

  it("/api/health still answers and reports the misconfiguration (no secret, no value echoed)", async () => {
    vi.stubEnv("SOLANA_CLUSTER", "testnet");
    const res = await healthRoute(new Request("https://presign.example/api/health", { headers: { "x-forwarded-for": "10.3.3.3" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { cluster: string; clusterError: string; rugcheck: boolean } };
    expect(body.data).toMatchObject({ cluster: "INVALID", rugcheck: false });
    expect(body.data.clusterError).not.toContain("testnet");
  });

  it("the browser side flags an invalid NEXT_PUBLIC_SOLANA_CLUSTER instead of assuming mainnet", () => {
    const src = readFileSync("components/providers/WalletProviders.tsx", "utf8");
    expect(src).toContain("export const CLIENT_CLUSTER_VALID");
    expect(readFileSync("components/SystemStatus.tsx", "utf8")).toContain("Cluster misconfigured");
  });
});

describe("OPS-007 — the AI key check is an operator tool", () => {
  it("the header offers 'Verify AI' only with NEXT_PUBLIC_PRESIGN_OPERATOR_TOOLS=true (or in development)", () => {
    const src = readFileSync("components/SystemStatus.tsx", "utf8");
    expect(src).toContain('process.env.NEXT_PUBLIC_PRESIGN_OPERATOR_TOOLS === "true" || process.env.NODE_ENV !== "production"');
    expect(src).toMatch(/\{OPERATOR_TOOLS && \(health\.ai === "CONFIGURED"/);
  });

  it("/api/ai/diagnose is capped for all clients together (60 per hour)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "1");
    const call = (i: number) => diagnoseRoute(new Request("https://presign.example/api/ai/diagnose", { method: "POST", headers: { "x-forwarded-for": `10.4.${Math.floor(i / 250)}.${i % 250}` } }));
    for (let i = 0; i < 60; i++) expect((await call(i)).status, String(i)).toBe(200);
    expect((await call(60)).status).toBe(429);
  });
});
