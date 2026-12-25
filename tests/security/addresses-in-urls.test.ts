import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as token from "@/app/api/token/route";
import * as wallet from "@/app/api/wallet/route";
import * as history from "@/app/api/wallet/history/route";
import * as scan from "@/app/api/wallet/scan/route";
import { resetRateLimits } from "@/lib/api/rate-limit";

// Audit 2026-12-25 (AUD-10): the hosting provider logs the path and query of every request, next to the client's IP
// address. Presign's own pages and tools send wallet addresses, token mints and transactions in the request body.
vi.mock("@/lib/token/scanner", () => ({ analyzeToken: async (mint: string) => ({ mint }) }));
vi.mock("@/lib/solana/wallet", () => ({ getWalletData: async (address: string) => ({ address }) }));
vi.mock("@/lib/solana/history", () => ({ getTransactionHistory: async (address: string, limit: number) => ({ address, limit }) }));
vi.mock("@/lib/wallet/scan", () => ({ scanWallet: async (address: string) => ({ address }) }));

const ADDRESS = "So11111111111111111111111111111111111111112";
const HOST = "presign.example";
type Route = { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response> };
const routes: Array<[string, Route, string, Record<string, unknown>]> = [
  ["/api/token", token, "mint", { mint: ADDRESS }],
  ["/api/wallet", wallet, "address", { address: ADDRESS }],
  ["/api/wallet/history", history, "address", { address: ADDRESS, limit: 20 }],
  ["/api/wallet/scan", scan, "address", { address: ADDRESS }],
];
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://${HOST}${url}`, { method: "POST", headers: { host: HOST, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

beforeEach(() => resetRateLimits());

describe("the address travels in the request body", () => {
  it.each(routes)("%s: POST answers like GET, which older callers keep", async (url, route, name, data) => {
    const viaBody = await (await route.POST(post(url, { [name]: ADDRESS }))).json();
    expect(viaBody).toEqual({ success: true, data, error: null });
    expect(await (await route.GET(new Request(`https://${HOST}${url}?${name}=${ADDRESS}`))).json()).toEqual(viaBody);
  });

  it.each(routes)("%s: a missing or invalid address is refused, and so is another site's page", async (url, route, name) => {
    for (const body of [{}, { [name]: "not-an-address" }, { [name]: 42 }, []]) expect((await route.POST(post(url, body))).status).toBe(400);
    expect((await route.POST(post(url, { [name]: ADDRESS }, { origin: "https://evil.example" }))).status).toBe(409);
  });

  it.each(routes)("%s: POST and GET share one rate limit", async (url, route, name) => {
    let allowed = 0;
    for (let i = 0; i < 40; i++) {
      const res = await (i % 2 ? route.GET(new Request(`https://${HOST}${url}?${name}=${ADDRESS}`)) : route.POST(post(url, { [name]: ADDRESS })));
      if (res.status === 200) allowed++;
    }
    expect(allowed).toBeLessThanOrEqual(30);
  });

  it("the history limit is an integer from 1 to 50", async () => {
    for (const limit of [0, 51, 1.5, "15"]) expect((await history.POST(post("/api/wallet/history", { address: ADDRESS, limit }))).status).toBe(400);
    expect((await (await history.POST(post("/api/wallet/history", { address: ADDRESS, limit: 50 }))).json()).data.limit).toBe(50);
  });
});

it("no page, tool or alert builds a Presign address with a wallet, mint, proposal or transaction in its query", () => {
  const root = path.join(import.meta.dirname, "../..");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const f = path.join(dir, n);
    return statSync(f).isDirectory() ? (n === "node_modules" ? [] : walk(f)) : /\.(tsx?|mjs)$/.test(n) ? [f] : [];
  });
  const files = ["app", "components", "lib", "mcp", "watchtower", "scripts"].flatMap((d) => walk(path.join(root, d)));
  expect(files.length).toBeGreaterThan(200);
  // `${…}` or a quote-joined value right after the "?": prose that names an older form (docs) carries a placeholder.
  const found = files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\/(?:verify|transaction|api\/(?:v1\/)?(?:token|wallet(?:\/\w+)?))\?[^\s"'`<]*(?:\$\{|["'] ?\+)/g)].map((m) => `${path.relative(root, f)}: ${m[0]}`));
  expect(found).toEqual([]);
});
