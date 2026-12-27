// Post-deploy check (plan A3-14; docs/ops/environments.md): is this deployment healthy enough to keep?
//
//   node scripts/ops/smoke.mjs https://presign-app.vercel.app [--profile production|self-hosted|basic] [--commit <sha>]
//
// "production" (default) checks:
// - /api/health answers;
// - the cluster is valid;
// - the session secret is set;
// - single use is held in the shared store;
// - approval signing has a real key;
// - the main pages load and name Presign;
// - search engines may list the mainnet site, and no other deployment (X-Robots-Tag on the home page).
//
// With --commit, it first waits (up to 3 minutes) until the domain serves that commit (`commit` in /api/health), so the
// check is about the new deployment, not the one before it. An open RPC circuit is printed as a warning only: it means
// a provider outage, which rolling back would not fix.
//
// "self-hosted" is for your own server with PRESIGN_ONLY_RPC_URL (docs/self-host.md): the setting is in place and usable,
// your RPC answers through Presign, the session secret is set, single use is held, and no published test key signs.
//
// "basic" checks only that the health route and the pages answer (a local or preview build without production secrets).
// Exits 0 when every check passes, 1 with the failures listed otherwise. Prints statuses only, never a secret.
import { pathToFileURL } from "node:url";

/** A mint that exists on every cluster. */
const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
export const PAGES = ["/", "/verify", "/transaction", "/case/drift", "/docs", "/dashboard", "/demo"];

/** The failures in a /api/health body for a profile; [] when it is healthy. */
export function healthProblems(body, profile = "production") {
  const d = body && body.success === true ? body.data : null;
  if (!d || typeof d !== "object") return ["/api/health did not answer with success"];
  if (profile === "basic") return [];
  const problems = [];
  if (d.clusterError || (d.cluster !== "mainnet-beta" && d.cluster !== "devnet")) problems.push(`cluster is ${JSON.stringify(d.cluster)}`);
  if (d.presignSessionSecret !== true) problems.push("presignSessionSecret is not set");
  if (profile === "self-hosted") {
    if (d.onlyRpc !== "OK") problems.push(d.onlyRpc === "INVALID" ? "PRESIGN_ONLY_RPC_URL is not a usable address" : "PRESIGN_ONLY_RPC_URL is not set: the server may contact other services");
    if (d.singleUse !== "memory") problems.push(`singleUse is ${JSON.stringify(d.singleUse)}: set PRESIGN_SINGLE_INSTANCE=true and run one container`);
    // "missing" is fine without the browser extension.
    if (d.approvalSigning !== "configured" && d.approvalSigning !== "missing") problems.push(`approvalSigning is ${JSON.stringify(d.approvalSigning)}`);
    return problems;
  }
  if (d.singleUse !== "shared") problems.push(`singleUse is ${JSON.stringify(d.singleUse)}, not "shared"`);
  if (d.approvalSigning !== "configured") problems.push(`approvalSigning is ${JSON.stringify(d.approvalSigning)}, not "configured"`);
  return problems;
}

/** Checks a deployment; returns the failures (empty when healthy). `fetchImpl` is injectable for tests. */
export async function smoke(base, { profile = "production", commit = null, fetchImpl = fetch, waitMs = 180_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), warn = () => {} } = {}) {
  let origin;
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") return [`not an https URL: ${u.origin}`];
    origin = u.origin;
  } catch {
    return ["not a URL"];
  }
  const get = (path) => fetchImpl(`${origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "user-agent": "presign-smoke" } });
  const postToken = () => fetchImpl(`${origin}/api/token`, { method: "POST", signal: AbortSignal.timeout(60_000), headers: { "user-agent": "presign-smoke", "content-type": "application/json" }, body: JSON.stringify({ mint: WRAPPED_SOL }) });
  const problems = [];
  let environment;
  const health = async () => {
    const res = await get("/api/health");
    return { res, body: res.ok ? await res.json().catch(() => null) : null };
  };
  try {
    let { res, body } = await health();
    if (commit) {
      const want = String(commit).slice(0, 12);
      const deadline = Date.now() + waitMs;
      while (body?.data?.commit !== want && Date.now() < deadline) {
        await sleep(10_000);
        ({ res, body } = await health());
      }
      if (body?.data?.commit !== want) problems.push(`the domain still serves commit ${JSON.stringify(body?.data?.commit ?? null)}, not ${want}`);
    }
    problems.push(...(res.ok ? healthProblems(body, profile) : [`/api/health answered HTTP ${res.status}`]));
    if (profile === "production") environment = body?.data?.environment;
    if (Array.isArray(body?.data?.rpcCircuitsOpen) && body.data.rpcCircuitsOpen.length) warn(`RPC circuits open (a provider outage, not this deployment): ${body.data.rpcCircuitsOpen.join(", ")}`);
  } catch (error) {
    problems.push(`/api/health did not answer (${error?.name ?? "error"})`);
  }
  if (profile === "self-hosted") {
    try {
      const res = await postToken();
      const sources = (await res.json())?.data?.risk?.sources;
      if (!Array.isArray(sources) || sources.some((s) => s.detail === "Mint account could not be fetched")) problems.push("the RPC does not answer Presign: check PRESIGN_ONLY_RPC_URL and that the server can reach it");
    } catch (error) {
      problems.push(`the RPC check did not finish (${error?.name ?? "error"})`);
    }
  }
  for (const path of PAGES) {
    try {
      const res = await get(path);
      if (res.status !== 200) problems.push(`${path} answered HTTP ${res.status}`);
      else if (!/Presign/.test(await res.text())) problems.push(`${path} does not name Presign`);
      else if (path === "/" && environment) {
        const hidden = /noindex/i.test(res.headers.get("x-robots-tag") ?? "");
        if (hidden && environment === "production") problems.push("/ is hidden from search engines (X-Robots-Tag) on production");
        if (!hidden && environment !== "production") problems.push(`/ is open to search engines (no X-Robots-Tag: noindex) on ${environment}`);
      }
    } catch (error) {
      problems.push(`${path} did not answer (${error?.name ?? "error"})`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const base = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--profile" && args[i - 1] !== "--commit");
  const pi = args.indexOf("--profile");
  const profile = pi >= 0 ? args[pi + 1] : "production";
  const ci = args.indexOf("--commit");
  const commit = ci >= 0 ? args[ci + 1] : null;
  if (!base || !["production", "self-hosted", "basic"].includes(profile) || (ci >= 0 && !/^[0-9a-f]{7,40}$/.test(commit ?? ""))) {
    console.error("usage: node scripts/ops/smoke.mjs <https://deployment> [--profile production|self-hosted|basic] [--commit <sha>]");
    process.exit(2);
  }
  const problems = await smoke(base, { profile, commit, warn: (w) => console.warn(`warning: ${w}`) });
  if (problems.length) {
    console.error(`Smoke check FAILED for ${new URL(base).origin} (${profile}):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`Smoke check passed for ${new URL(base).origin} (${profile}): health and ${PAGES.length} pages.`);
}
