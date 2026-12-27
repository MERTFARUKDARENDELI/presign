import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as script from "../../scripts/ops/smoke.mjs";

// A plain ES module script: its options are typed here.
type SmokeOptions = { profile?: string; commit?: string | null; fetchImpl?: (url: string) => Promise<Response>; waitMs?: number; sleep?: (ms: number) => Promise<void>; warn?: (w: string) => void };
const smoke = script.smoke as unknown as (base: string, options?: SmokeOptions) => Promise<string[]>;
const PAGES = script.PAGES as string[];

// Plan A3-14: the post-deploy check fails a deployment that is misconfigured, broken or not yet the one deployed.
const healthy = { cluster: "mainnet-beta", clusterError: null, presignSessionSecret: true, singleUse: "shared", approvalSigning: "configured", rpcCircuitsOpen: [], commit: "abcdef123456" };

function site(health: Record<string, unknown> | (() => Record<string, unknown>), pages: Record<string, { status: number; body?: string; robots?: string }> = {}) {
  const asked: string[] = [];
  const fetchImpl = async (url: string) => {
    const p = new URL(url).pathname;
    asked.push(p);
    if (p === "/api/health") return new Response(JSON.stringify({ success: true, data: typeof health === "function" ? health() : health }));
    const page = pages[p] ?? { status: 200, body: "<title>Presign</title>" };
    return new Response(page.body ?? "<title>Presign</title>", { status: page.status, headers: page.robots ? { "x-robots-tag": page.robots } : {} });
  };
  return { fetchImpl, asked, sleep: async () => {} };
}

describe("post-deploy check (plan A3-14)", () => {
  it("a healthy production deployment passes: health, configuration and every main page", async () => {
    const s = site(healthy);
    expect(await smoke("https://presign-app.vercel.app", s)).toEqual([]);
    expect(s.asked).toEqual(["/api/health", ...PAGES]);
  });

  it("a deployment missing production configuration fails, naming each problem", async () => {
    const problems = await smoke("https://presign-app.vercel.app", site({ ...healthy, presignSessionSecret: false, singleUse: "refused", approvalSigning: "missing", cluster: "INVALID", clusterError: "x" }));
    expect(problems).toEqual(["cluster is \"INVALID\"", "presignSessionSecret is not set", "singleUse is \"refused\", not \"shared\"", "approvalSigning is \"missing\", not \"configured\""]);
  });

  it("the self-hosted profile wants the one-RPC setting, an RPC that answers, a session secret and one instance (plan 2.3)", async () => {
    const own = { ...healthy, onlyRpc: "OK", singleUse: "memory", approvalSigning: "missing" };
    const check = async (health: Record<string, unknown>, rpcDetail = "Mint account (spl-token)") => {
      const s = site(health);
      const token = new Response(JSON.stringify({ success: true, data: { risk: { sources: [{ source: "ONCHAIN_RPC", detail: rpcDetail }] } } }));
      return smoke("https://presign.example.internal", { ...s, profile: "self-hosted", fetchImpl: async (url) => (url.endsWith("/api/token") ? token : s.fetchImpl(url)) });
    };
    expect(await check(own)).toEqual([]);
    expect(await check({ ...own, onlyRpc: "OFF" })).toEqual([expect.stringContaining("may contact other services")]);
    expect(await check({ ...own, onlyRpc: "INVALID" })).toEqual([expect.stringContaining("not a usable address")]);
    expect(await check({ ...own, singleUse: "refused", approvalSigning: "test", presignSessionSecret: false })).toHaveLength(3);
    expect(await check(own, "Mint account could not be fetched")).toEqual([expect.stringContaining("the RPC does not answer")]);
  });

  it("a mainnet production site hidden from search fails, and so does any other deployment left open to it", async () => {
    const check = (environment: string, robots?: string) => smoke("https://presign-app.vercel.app", site({ ...healthy, environment }, { "/": { status: 200, robots } }));
    expect(await check("production")).toEqual([]);
    expect(await check("devnet", "noindex")).toEqual([]);
    expect(await check("production", "noindex")).toEqual(["/ is hidden from search engines (X-Robots-Tag) on production"]);
    expect(await check("devnet")).toEqual(["/ is open to search engines (no X-Robots-Tag: noindex) on devnet"]);
  });

  it("a broken page fails it; an open RPC circuit (a provider outage) is only a warning", async () => {
    const warnings: string[] = [];
    const problems = await smoke("https://presign-app.vercel.app", { ...site({ ...healthy, rpcCircuitsOpen: ["helius"] }, { "/verify": { status: 500 }, "/docs": { status: 200, body: "nothing here" } }), warn: (w: string) => warnings.push(w) });
    expect(problems).toEqual(["/verify answered HTTP 500", "/docs does not name Presign"]);
    expect(warnings).toEqual([expect.stringMatching(/RPC circuits open .*helius/)]);
  });

  it("it waits until the domain serves the deployed commit, and fails if it never does", async () => {
    let n = 0;
    const later = site(() => ({ ...healthy, commit: ++n < 3 ? "000000000000" : "abcdef123456" }));
    expect(await smoke("https://presign-app.vercel.app", { ...later, commit: "abcdef1234567890abcdef1234567890abcdef12" })).toEqual([]);
    expect(later.asked.filter((p) => p === "/api/health")).toHaveLength(3);
    const never = site({ ...healthy, commit: "000000000000" });
    expect(await smoke("https://presign-app.vercel.app", { ...never, commit: "abcdef123456", waitMs: 0 })).toEqual([expect.stringMatching(/still serves commit "000000000000", not abcdef123456/)]);
  });

  it("only https (or a local address) is checked; the basic profile needs no production configuration", async () => {
    expect(await smoke("http://presign-app.vercel.app", site(healthy))).toEqual(["not an https URL: http://presign-app.vercel.app"]);
    expect(await smoke("not a url", site(healthy))).toEqual(["not a URL"]);
    expect(await smoke("http://localhost:3100", { ...site({ singleUse: "memory" }), profile: "basic" })).toEqual([]);
  });

  it("the workflow is read-only, uses pinned actions, and never interpolates event values into the script", () => {
    // Line endings normalized: a Windows checkout has CRLF (core.autocrlf), CI's Linux checkout LF.
    const wf = readFileSync(path.join(import.meta.dirname, "../../.github/workflows/post-deploy.yml"), "utf8").replace(/\r\n/g, "\n");
    expect(wf).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(wf).not.toMatch(/secrets\./);
    for (const uses of wf.match(/uses: \S+/g) ?? []) expect(uses).toMatch(/@[0-9a-f]{40}$/);
    const runBlocks = wf.split(/\n\s+- name: /).flatMap((step) => step.match(/run: \|?([\s\S]*?)(?=\n\s+- |\n\S|$)/g) ?? []);
    for (const block of runBlocks) expect(block).not.toMatch(/\$\{\{/);
  });
});
