import { readdirSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { LEGAL_DOCUMENTS, publishedLegalLinks } from "@/lib/legal/documents";
import { publicOrigin, SITEMAP_PAGES } from "@/lib/site";
import { proxy } from "@/proxy";

// Plan item 1.10 (audit 2026-12-25, PS-ENV-01 and PS-SEO-01): search engines list the mainnet site only. The devnet
// site shows the same pages, so a visitor from a search could take test-network results for real ones.
const on = (env: { VERCEL_ENV?: string; SOLANA_CLUSTER?: string; PRESIGN_ENVIRONMENT?: string; PRESIGN_CANONICAL_ORIGIN?: string; VERCEL_PROJECT_PRODUCTION_URL?: string }) => {
  for (const k of ["VERCEL_ENV", "SOLANA_CLUSTER", "PRESIGN_ENVIRONMENT", "PRESIGN_CANONICAL_ORIGIN", "VERCEL_PROJECT_PRODUCTION_URL"] as const) vi.stubEnv(k, env[k] ?? "");
};
const MAINNET = { VERCEL_ENV: "production", SOLANA_CLUSTER: "mainnet", VERCEL_PROJECT_PRODUCTION_URL: "presign-app.vercel.app" };
const DEVNET = { VERCEL_ENV: "production", SOLANA_CLUSTER: "devnet", VERCEL_PROJECT_PRODUCTION_URL: "presign-devnet.vercel.app" };
const header = (url = "https://presign.example/verify") => proxy(new NextRequest(url)).headers.get("x-robots-tag");

afterEach(() => vi.unstubAllEnvs());

describe("search engines", () => {
  it.each([
    ["devnet", DEVNET],
    ["staging", { ...MAINNET, PRESIGN_ENVIRONMENT: "staging" }],
    ["preview", { ...MAINNET, VERCEL_ENV: "preview" }],
    ["self-hosted, nothing declared", {}],
  ])("%s: every page says noindex, the sitemap is empty, and robots.txt lets crawlers read the noindex", (_, env) => {
    on(env);
    expect(header()).toBe("noindex");
    expect(sitemap()).toEqual([]);
    // A page robots.txt blocks is never fetched, so its noindex would never be seen.
    expect(robots()).toEqual({ rules: { userAgent: "*", allow: "/" } });
  });

  it("mainnet production is listed: no noindex, and robots.txt names the sitemap", () => {
    on(MAINNET);
    expect(header()).toBeNull();
    expect(robots()).toEqual({ rules: { userAgent: "*", allow: "/" }, sitemap: "https://presign-app.vercel.app/sitemap.xml" });
    expect(sitemap().map((e) => e.url)).toEqual([...SITEMAP_PAGES, ...publishedLegalLinks().map((l) => l.href)].map((p) => `https://presign-app.vercel.app${p}`));
  });

  it("the declared canonical origin wins over the project's domain; without either nothing is guessed", () => {
    on({ ...MAINNET, PRESIGN_CANONICAL_ORIGIN: "https://presign.example" });
    expect(sitemap()[0].url).toBe("https://presign.example/");
    expect(robots().sitemap).toBe("https://presign.example/sitemap.xml");
    on({ PRESIGN_ENVIRONMENT: "production" });
    expect(publicOrigin()).toBeNull();
    expect(sitemap()).toEqual([]);
    expect(robots().sitemap).toBeUndefined();
  });

  it("every page is either in the sitemap or left out on purpose", () => {
    const app = path.join(import.meta.dirname, "../../app");
    const pages = (readdirSync(app, { recursive: true }) as string[]).map((f) => f.split(path.sep).join("/")).filter((f) => /(^|\/)page\.tsx$/.test(f)).map((f) => `/${f.replace(/\/?page\.tsx$/, "")}`);
    // A step of the signing flow, and one the extension opens; legal pages join once they are published.
    const leftOut = ["/connect", "/extension/review", ...Object.values(LEGAL_DOCUMENTS).map((d) => d.href)];
    expect([...SITEMAP_PAGES, ...leftOut].sort()).toEqual(pages.sort());
  });
});
