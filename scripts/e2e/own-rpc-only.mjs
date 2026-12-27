// A self-hosted Presign with PRESIGN_ONLY_RPC_URL (plan 2.3), as a real server: does it connect anywhere else?
// Two production servers (`npm run build` first) start side by side, with throwaway keys for every outside service:
//   - one with PRESIGN_ONLY_RPC_URL set to the local mock RPC;
//   - a control without it, which must be seen trying to reach the outside services.
// Both run under scripts/e2e/no-network.mjs: every connection or lookup to a non-loopback host is refused and written down.
// Usage: node scripts/e2e/own-rpc-only.mjs   (under a minute; no browser, nothing leaves this machine)
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { smoke } from "../ops/smoke.mjs";
import { startMockRpc } from "./mock-rpc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!existsSync(path.join(root, ".next", "BUILD_ID"))) {
  console.error("cannot start: no production build; run `npm run build` first");
  process.exit(2);
}
const work = await mkdtemp(path.join(tmpdir(), "presign-e2e-own-rpc-"));
const wallet = Keypair.fromSeed(new Uint8Array(32).fill(77)).publicKey;
const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failed++;
};

/** Starts a server, uses everything that has an outside service behind it, and returns what it tried to reach. */
async function run(name, port, only) {
  const rpc = await startMockRpc();
  const log = path.join(work, `${name}.log`);
  writeFileSync(log, "");
  const server = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, "scripts", "e2e", "no-network.mjs")).href}`,
      E2E_BLOCKED_LOG: log,
      PRESIGN_SESSION_SECRET: randomBytes(32).toString("hex"),
      PRESIGN_SINGLE_INSTANCE: "true",
      PRESIGN_CANONICAL_ORIGIN: "",
      PRESIGN_APPROVAL_SIGNING_KEY: "",
      SOLANA_CLUSTER: "mainnet", // RugCheck is asked on mainnet only
      PRESIGN_ONLY_RPC_URL: only ? rpc.url : "",
      // Every outside service configured, with values that look real and authenticate nothing.
      HELIUS_API_KEY: "throwaway",
      SOLANA_FALLBACK_RPC_URL: rpc.url,
      SOLANA_DISABLE_PUBLIC_FALLBACK: "false",
      RUGCHECK_DISABLED: "false",
      OTTERSEC_DISABLED: "false",
      ANTHROPIC_API_KEY: `sk-ant-${"0".repeat(40)}`,
      GEMINI_API_KEY: "throwaway",
      GEMINI_PAID_TIER: "true",
      UPSTASH_REDIS_REST_URL: "https://store.e2e.invalid",
      UPSTASH_REDIS_REST_TOKEN: "throwaway",
      PRESIGN_ALERT_WEBHOOK_URL: "https://hooks.e2e.invalid/x",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const origin = `http://localhost:${port}`;
  const post = async (p, body) => {
    const r = await fetch(origin + p, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body), signal: AbortSignal.timeout(50_000) });
    return r.json().catch(() => null);
  };
  try {
    for (const start = Date.now(); !(await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)); await sleep(300)) if (server.exitCode !== null || Date.now() - start > 40_000) throw new Error(`the ${name} server did not start`);
    const { blockhash } = (await (await fetch(rpc.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash" }) })).json()).result.value;
    const input = Buffer.from(new Transaction({ feePayer: wallet, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: wallet, toPubkey: Keypair.fromSeed(new Uint8Array(32).fill(43)).publicKey, lamports: 1 })).serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
    const [analysis] = await Promise.all([post("/api/transaction/analyze", { input }), post("/api/token", { mint }), post("/api/wallet/scan", { address: wallet.toBase58() }), post("/api/ai/diagnose", {}), fetch(`${origin}/private-engine.js`)]);
    const problems = only ? await smoke(origin, { profile: "self-hosted" }) : [];
    const csp = (await fetch(`${origin}/transaction`)).headers.get("content-security-policy") ?? "";
    await sleep(1_000);
    return { analysis, problems, csp, simulated: rpc.counts.simulateTransaction ?? 0, reached: [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[1]))].sort() };
  } finally {
    server.kill();
    await rpc.close();
  }
}

try {
  const [own, control] = await Promise.all([run("own", 3172, true), run("control", 3173, false)]);
  check(own.reached.length === 0, "with PRESIGN_ONLY_RPC_URL the server tried to reach nothing but that RPC", own.reached.join(", "));
  check(own.simulated > 0 && own.analysis?.data?.risk?.status === "COMPLETE", "a transfer is analyzed completely through that RPC", JSON.stringify(own.analysis)?.slice(0, 300));
  check(own.problems.length === 0, "smoke.mjs --profile self-hosted passes", own.problems.join("; "));
  check(own.csp.includes("connect-src 'self' ws://localhost:*;"), "its pages may contact only the server itself", own.csp);
  const wanted = ["mainnet.helius-rpc.com", "api.rugcheck.xyz", "api.anthropic.com", "generativelanguage.googleapis.com", "store.e2e.invalid", "hooks.e2e.invalid"];
  check(wanted.every((h) => control.reached.includes(h)), "control: without it, the same requests do try the outside services, and they are recorded", `recorded: ${control.reached.join(", ")}`);
} catch (error) {
  check(false, "the run finished", error.message);
}
await sleep(500);
await rm(work, { recursive: true, force: true }).catch(() => undefined);
console.log(failed ? `\n${failed} check(s) failed` : "\nOwn RPC only: all checks passed");
process.exit(failed ? 1 : 0);
