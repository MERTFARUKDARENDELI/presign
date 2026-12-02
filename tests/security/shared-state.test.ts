import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { isAppError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { addressBucket, checkRateLimit, checkRateLimitShared, clientKey, resetRateLimits } from "@/lib/api/rate-limit";
import { resetSharedStoreCircuit, sharedStoreStatus, singleUseMode } from "@/lib/api/shared-store";
import { consumeOnce, resetReplayRegistry } from "@/lib/presign/replay";

const STORE = "https://presign-test.upstash.io";

beforeEach(() => {
  resetReplayRegistry();
  resetRateLimits();
  resetSharedStoreCircuit();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("single use survives pressure (no wipe of live entries)", () => {
  it("when the registry is full of live entries it refuses new work, and spent tokens stay spent", async () => {
    const now = 1_000_000;
    const exp = now + 120_000;
    expect(await consumeOnce("approve", "spent", exp, now)).toBe(true);
    // Up to the capacity of 50,000 live entries ("spent" is one of them).
    for (let i = 0; i < 49_999; i++) await consumeOnce("approve", `filler-${i}`, exp, now);
    let error: unknown;
    try {
      await consumeOnce("approve", "new-request", exp, now);
    } catch (e) {
      error = e;
    }
    expect(isAppError(error) && error.code).toBe("RATE_LIMITED");
    // The old behavior cleared everything here, which made "spent" usable again.
    expect(await consumeOnce("approve", "spent", exp, now)).toBe(false);
    // Once entries expire there is room again.
    expect(await consumeOnce("approve", "later", exp + 200_000, exp + 1)).toBe(true);
  });
});

describe("rate limiter evicts the least recently used clients, not everyone", () => {
  it("a client that is being limited stays limited while thousands of other keys come and go", () => {
    const now = 5_000_000;
    for (let i = 0; i < 3; i++) checkRateLimit("route:abuser", 3, 60_000, now);
    expect(checkRateLimit("route:abuser", 3, 60_000, now).allowed).toBe(false);
    for (let i = 0; i < 10_050; i++) {
      checkRateLimit(`route:other-${i}`, 3, 60_000, now);
      if (i % 1_000 === 0) checkRateLimit("route:abuser", 3, 60_000, now);
    }
    expect(checkRateLimit("route:abuser", 3, 60_000, now).allowed).toBe(false);
  });
});

// Plan A1-10: production without a shared store used to keep single use per instance, silently — removing the store's
// variables by mistake let another instance accept the same approval or submission again.
describe("production without a shared store", () => {
  const noStore = () => {
    for (const name of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "PRESIGN_SINGLE_INSTANCE"]) vi.stubEnv(name, "");
  };
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e;
    }
    return null;
  };

  it("refuses single-use claims (503, SHARED_STORE_NOT_CONFIGURED) and keeps nothing in memory", async () => {
    noStore();
    vi.stubEnv("NODE_ENV", "production");
    expect(singleUseMode()).toBe("refused");
    const now = Date.now();
    const error = await refusal(consumeOnce("approve", "rid-p", now + 60_000, now));
    expect(isAppError(error) && error.status).toBe(503);
    expect(isAppError(error) && (error.details as { reason?: string }).reason).toBe("SHARED_STORE_NOT_CONFIGURED");
    // Declaring one instance afterwards finds nothing already taken: the refusal claimed nothing.
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "true");
    expect(await consumeOnce("approve", "rid-p", now + 60_000, now)).toBe(true);
  });

  it("a deployment that declares one instance keeps single use in memory, replays still refused", async () => {
    noStore();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "true");
    expect(singleUseMode()).toBe("memory");
    const now = Date.now();
    expect(await consumeOnce("submit", "rid-s", now + 60_000, now)).toBe(true);
    expect(await consumeOnce("submit", "rid-s", now + 60_000, now)).toBe(false);
    // Only the exact value "true" declares it.
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "1");
    expect(singleUseMode()).toBe("refused");
  });

  it("development keeps memory; a configured store is always used", () => {
    noStore();
    vi.stubEnv("NODE_ENV", "development");
    expect(singleUseMode()).toBe("memory");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("KV_REST_API_URL", STORE);
    vi.stubEnv("KV_REST_API_TOKEN", "test-token");
    expect(singleUseMode()).toBe("shared");
  });

  it("/api/health reports the mode as singleUse", async () => {
    noStore();
    vi.stubEnv("NODE_ENV", "production");
    const res = await healthRoute(new Request("https://presign-app.vercel.app/api/health"));
    expect(((await res.json()) as { data: { singleUse: string } }).data.singleUse).toBe("refused");
  });
});

describe("shared store (Upstash Redis REST / Vercel KV) when configured", () => {
  const configure = () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", STORE);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
  };

  it("single use is claimed with SET NX PX on the shared store, so every instance sees it", async () => {
    configure();
    const taken = new Set<string>();
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const cmd = JSON.parse(String(init.body)) as string[];
      expect(url).toBe(STORE);
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
      expect(cmd.slice(0, 1).concat(cmd.slice(3, 5))).toEqual(["SET", "NX", "PX"]);
      const first = !taken.has(cmd[1]);
      taken.add(cmd[1]);
      return new Response(JSON.stringify({ result: first ? "OK" : null }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const now = Date.now();
    expect(await consumeOnce("submit", "rid-1", now + 60_000, now)).toBe(true);
    resetReplayRegistry(); // another instance: no local memory of it
    expect(await consumeOnce("submit", "rid-1", now + 60_000, now)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // Audit 2026-10-18 (OPS-001): a configured store that did not answer made single use per instance — another
  // instance accepted the same approval again — and every request waited 1.5 s for it, with no breaker.
  it("if a configured store does not answer, single use is refused (503), never claimed in one instance's memory", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    const now = Date.now();
    let error: unknown;
    try {
      await consumeOnce("approve", "rid-x", now + 60_000, now);
    } catch (e) {
      error = e;
    }
    expect(isAppError(error) && error.status === 503 && (error.details as { reason?: string }).reason === "SHARED_STORE_UNAVAILABLE").toBe(true);
    resetSharedStoreCircuit();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ result: "OK" }))));
    // Once it answers, the claim goes to the store (the failed attempt took nothing locally).
    expect(await consumeOnce("approve", "rid-x", now + 60_000, now)).toBe(true);
  });

  it("a store that keeps failing is skipped for 30 s after 3 failures (no per-request wait); rate limits use memory", async () => {
    configure();
    const fetchMock = vi.fn(async () => {
      throw new Error("timeout");
    });
    vi.stubGlobal("fetch", fetchMock);
    const now = Date.now();
    for (let i = 0; i < 5; i++) expect((await checkRateLimitShared("route:x", 100, 60_000, now)).allowed).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sharedStoreStatus(now)).toEqual({ configured: true, reachable: false, circuitOpen: true });
    expect(sharedStoreStatus(now + 31_000).circuitOpen).toBe(false);
  });

  it("route limits are counted on the shared store", async () => {
    configure();
    let count = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      expect(url).toBe(`${STORE}/pipeline`);
      count++;
      return new Response(JSON.stringify([{ result: count }, { result: 1 }]));
    }));
    const route = withApi({ name: "shared-test", limit: 2, windowMs: 60_000 }, async () => new Response("ok"));
    const req = () => new Request("https://presign-app.vercel.app/api/x", { headers: { "x-forwarded-for": "1.2.3.4" } });
    expect((await route(req())).status).toBe(200);
    expect((await route(req())).status).toBe(200);
    const blocked = await route(req());
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

// Audit 2026-10-18 (OPS-001): per-client limits only; many clients together could run up the AI provider bill.
describe("global caps shared by all clients", () => {
  it("a route with a global cap refuses everyone once it is used up, whichever client asks", async () => {
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "1");
    const { aiDailyCap } = await import("@/lib/api/handler");
    vi.stubEnv("PRESIGN_AI_DAILY_LIMIT", "3");
    const cap = aiDailyCap();
    expect(cap).toEqual({ name: "ai", limit: 3, windowMs: 86_400_000 });
    const a = withApi({ name: "ai-a", limit: 100, windowMs: 60_000, global: cap }, async () => new Response("ok"));
    const b = withApi({ name: "ai-b", limit: 100, windowMs: 60_000, global: cap }, async () => new Response("ok"));
    const from = (ip: string) => new Request("https://presign-app.vercel.app/api/x", { headers: { "x-forwarded-for": ip } });
    expect((await a(from("1.1.1.1"))).status).toBe(200);
    expect((await b(from("2.2.2.2"))).status).toBe(200);
    expect((await a(from("3.3.3.3"))).status).toBe(200);
    const refused = await b(from("4.4.4.4"));
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain("daily capacity");
    vi.stubEnv("PRESIGN_AI_DAILY_LIMIT", "not-a-number");
    expect(aiDailyCap().limit).toBe(2_000);
  });
});

describe("client address", () => {
  it("on Vercel, the platform's own address header wins over a client-supplied X-Forwarded-For", () => {
    vi.stubEnv("VERCEL", "1");
    const r = new Request("https://presign-app.vercel.app/api/x", { headers: { "x-forwarded-for": "6.6.6.6", "x-vercel-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4" } });
    expect(clientKey(r)).toBe("1.2.3.4");
  });

  it("behind declared proxies, the address the outermost trusted proxy appended; the client's own entries are ignored", () => {
    vi.stubEnv("VERCEL", "");
    const r = new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "6.6.6.6, 9.9.9.9, 10.0.0.1" } });
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "1");
    expect(clientKey(r)).toBe("10.0.0.1");
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "2");
    expect(clientKey(r)).toBe("9.9.9.9");
  });

  // Audit 2026-10-18 (OPS-001): 50 addresses of one /64 were 50 buckets.
  it("IPv6 addresses share the bucket of their /64; IPv4 and IPv4-mapped addresses are kept", () => {
    const a = addressBucket("2001:db8:abcd:12:1::1");
    expect(a).toBe("2001:db8:abcd:12::/64");
    for (const ip of ["2001:0db8:abcd:0012:ffff:ffff:ffff:ffff", "2001:db8:abcd:12::99", "[2001:db8:abcd:12::5]:443", "2001:DB8:ABCD:12:0:0:0:7%eth0"]) expect(addressBucket(ip), ip).toBe(a);
    expect(addressBucket("2001:db8:abcd:13::1")).not.toBe(a);
    expect(addressBucket("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(addressBucket("1.2.3.4")).toBe("1.2.3.4");
    vi.stubEnv("VERCEL", "1");
    expect(clientKey(new Request("https://presign-app.vercel.app/api/x", { headers: { "x-vercel-forwarded-for": "2001:db8:abcd:12::77" } }))).toBe(a);
  });

  it("without a trusted proxy, X-Forwarded-For and X-Real-IP are client-controlled: everyone shares one bucket", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "");
    expect(clientKey(new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8" } }))).toBe("direct");
    expect(clientKey(new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "7.7.7.7" } }))).toBe("direct");
  });
});
