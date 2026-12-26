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

function site(health: Record<string, unknown> | (() => Record<string, unknown>), pages: Record<string, { status: number; body?: string }> = {}) {
  const asked: string[] = [];
  const fetchImpl = async (url: string) => {
    const p = new URL(url).pathname;
    asked.push(p);
    if (p === "/api/health") return new Response(JSON.stringify({ success: true, data: typeof health === "function" ? health() : health }));
    const page = pages[p] ?? { status: 200, body: "<title>Presign</title>" };
    return new Response(page.body ?? "", { status: page.status });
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

  // Line endings normalized: a Windows checkout has CRLF (core.autocrlf), CI's Linux checkout LF.
  const workflow = (file: string) => readFileSync(path.join(import.meta.dirname, "../../.github/workflows", file), "utf8").replace(/\r\n/g, "\n");

  it.each(["post-deploy.yml", "uptime.yml"])("%s is read-only, uses pinned actions, and never interpolates event values into the script", (file) => {
    const wf = workflow(file);
    expect(wf).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(wf).not.toMatch(/secrets\./);
    for (const uses of wf.match(/uses: \S+/g) ?? []) expect(uses).toMatch(/@[0-9a-f]{40}$/);
    const runBlocks = wf.split(/\n\s+- name: /).flatMap((step) => step.match(/run: \|?([\s\S]*?)(?=\n\s+- |\n\S|$)/g) ?? []);
    expect(runBlocks.length).toBeGreaterThan(0);
    for (const block of runBlocks) expect(block).not.toMatch(/\$\{\{/);
  });

  it("the scheduled check covers both production sites with the full profile, and one site down does not hide the other", () => {
    const wf = workflow("uptime.yml");
    expect(wf).toMatch(/^ {2}schedule:\n {4}- cron: "[\d,]+ \* \* \* \*"/m);
    expect(wf).toMatch(/fail-fast: false/);
    expect(wf).toMatch(/site: \[presign-app, presign-devnet\]/);
    expect(wf).toMatch(/node scripts\/ops\/smoke\.mjs "\$url"/);
    expect(wf).not.toMatch(/--profile|continue-on-error|\|\| true/);
  });
});
