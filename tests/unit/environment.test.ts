import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { deploymentEnvironment } from "@/lib/api/environment";
import { resetRateLimits } from "@/lib/api/rate-limit";

// Plan A3-01: production, staging and preview deployments must be told apart (separate projects and secrets), and a
// declared variable must never make a preview deployment look like production.
const as = (env: { VERCEL_ENV?: string; PRESIGN_ENVIRONMENT?: string; SOLANA_CLUSTER?: string }) => {
  vi.stubEnv("VERCEL_ENV", env.VERCEL_ENV ?? "");
  vi.stubEnv("PRESIGN_ENVIRONMENT", env.PRESIGN_ENVIRONMENT ?? "");
  vi.stubEnv("SOLANA_CLUSTER", env.SOLANA_CLUSTER ?? "");
  return deploymentEnvironment();
};

afterEach(() => vi.unstubAllEnvs());

describe("deployment environment (plan A3-01)", () => {
  it.each([
    [{ VERCEL_ENV: "production" }, "production"],
    [{ VERCEL_ENV: "production", SOLANA_CLUSTER: "mainnet" }, "production"],
    [{ VERCEL_ENV: "production", SOLANA_CLUSTER: " Devnet " }, "devnet"],
    [{ PRESIGN_ENVIRONMENT: "production", SOLANA_CLUSTER: "devnet" }, "devnet"],
    [{ VERCEL_ENV: "production", PRESIGN_ENVIRONMENT: "staging", SOLANA_CLUSTER: "devnet" }, "staging"],
    [{ VERCEL_ENV: "preview", SOLANA_CLUSTER: "devnet" }, "preview"],
    [{ SOLANA_CLUSTER: "devnet" }, "development"],
    [{ VERCEL_ENV: "production", PRESIGN_ENVIRONMENT: "staging" }, "staging"],
    [{ VERCEL_ENV: "production", PRESIGN_ENVIRONMENT: " Staging " }, "staging"],
    [{ VERCEL_ENV: "preview" }, "preview"],
    [{ VERCEL_ENV: "preview", PRESIGN_ENVIRONMENT: "production" }, "preview"],
    [{ VERCEL_ENV: "preview", PRESIGN_ENVIRONMENT: "staging" }, "preview"],
    [{ VERCEL_ENV: "development" }, "development"],
    [{ PRESIGN_ENVIRONMENT: "production" }, "production"],
    [{ PRESIGN_ENVIRONMENT: "staging" }, "staging"],
    [{ PRESIGN_ENVIRONMENT: "anything-else" }, "development"],
    [{}, "development"],
  ] as const)("%j → %s", (env, expected) => {
    expect(as(env)).toBe(expected);
  });

  it("/api/health reports which deployment answered", async () => {
    resetRateLimits();
    as({ VERCEL_ENV: "production", PRESIGN_ENVIRONMENT: "staging" });
    const res = await healthRoute(new Request("https://presign-staging.example/api/health", { headers: { "x-forwarded-for": "10.9.9.9" } }));
    expect((await res.json()).data.environment).toBe("staging");
  });
});
