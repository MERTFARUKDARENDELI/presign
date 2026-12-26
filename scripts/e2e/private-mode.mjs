// Private mode (/private, plan 2.1) in a real Chrome: what reaches Presign while a transaction is checked there.
//   - Presign: the production build (`npm run build` first), behind a recorder that writes down every request it gets;
//   - RPC: scripts/e2e/mock-rpc.mjs, the provider the person connects;
//   - every other host is unresolvable, and the server's outside connections are refused (scripts/e2e/no-network.mjs).
// After the lock nothing may arrive at the recorder, also when the page itself tries. The same transaction checked on
// /transaction does arrive there: that proves the recorder would have seen it. Nothing here signs or broadcasts.
// Usage: node scripts/e2e/private-mode.mjs   (about 30 seconds; E2E_SHOT=<file.png> also saves a picture of the result)
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { startMockRpc } from "./mock-rpc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const NEXT_PORT = 3171;
const PORT = 3170;
const PRESIGN = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!existsSync(path.join(root, ".next", "BUILD_ID")) || !existsSync(path.join(root, "public", "private-engine.js"))) {
  console.error("cannot start: no production build; run `npm run build` first");
  process.exit(2);
}

const work = await mkdtemp(path.join(tmpdir(), "presign-e2e-private-"));
const blockedLog = path.join(work, "blocked.log");
writeFileSync(blockedLog, "");
const rpc = await startMockRpc();
const next = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(NEXT_PORT)], {
  cwd: root,
  env: {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, "scripts", "e2e", "no-network.mjs")).href}`,
    E2E_BLOCKED_LOG: blockedLog,
    PRESIGN_SESSION_SECRET: randomBytes(32).toString("hex"),
    PRESIGN_SINGLE_INSTANCE: "true",
    PRESIGN_CANONICAL_ORIGIN: "",
    PRESIGN_ALERT_WEBHOOK_URL: "",
    SOLANA_CLUSTER: "devnet",
    SOLANA_FALLBACK_RPC_URL: rpc.url,
    HELIUS_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    RUGCHECK_DISABLED: "true",
    OTTERSEC_DISABLED: "true",
    KV_REST_API_URL: "",
    KV_REST_API_TOKEN: "",
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
  },
  stdio: ["ignore", "ignore", "inherit"],
});

// ---------------------------------------------------------------- the recorder at Presign's door
const arrived = [];
const recorder = createServer((req, res) => {
  const chunks = [];
  req.on("data", (d) => chunks.push(d));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    arrived.push({ line: `${req.method} ${req.url}`, text: `${decodeURIComponent(req.url)} ${JSON.stringify(req.headers)} ${body.toString("utf8")}` });
    const up = request({ host: "127.0.0.1", port: NEXT_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    up.end(body);
  });
}).listen(PORT, "127.0.0.1");

// ---------------------------------------------------------------- Chrome over the DevTools pipe
const chrome = spawn(CHROME, [`--user-data-dir=${path.join(work, "profile")}`, "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-pings", "--window-size=1280,1400", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
let buf = "";
let nextId = 0;
const pending = new Map();
chrome.stdio[4].on("data", (d) => {
  buf += d.toString("utf8");
  for (let i; (i = buf.indexOf("\0")) >= 0; buf = buf.slice(i + 1)) {
    const msg = JSON.parse(buf.slice(0, i));
    const p = pending.get(msg.id);
    if (!p) continue;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }
});
let session;
const cdp = (method, params = {}) =>
  new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject });
    chrome.stdio[3].write(`${JSON.stringify({ id: nextId, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
  });
const run = async (expression) => {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
async function until(expression, what, ms = 30_000) {
  for (const start = Date.now(); Date.now() - start < ms; await sleep(150)) if (await run(`Boolean(${expression})`).catch(() => false)) return;
  throw new Error(`timed out waiting for ${what}; the page says: ${await run("document.querySelector('main')?.innerText.slice(0, 600)").catch(() => "?")}`);
}
const open = async (p) => {
  await cdp("Page.navigate", { url: PRESIGN + p });
  await until(`location.pathname === ${JSON.stringify(p)} && document.readyState === "complete"`, p);
};
/** Types like a person: through React's own change handling. */
const type = (id, value) => run(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
const press = (text) => until(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes(${JSON.stringify(text)}) && !x.disabled); b?.click(); return Boolean(b); })()`, `the button "${text}"`);
/** Fills the address once the page is interactive, and connects. */
async function connect() {
  await until(`document.getElementById("rpc-address")`, "the RPC field");
  await until(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("Connect and lock")); return b && Object.keys(b).some((k) => k.startsWith("__react")); })()`, "the page to be interactive");
  await type("rpc-address", rpc.url);
  await press("Connect and lock");
  await until(`document.getElementById("private-tx")`, "the locked page");
}

let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failed++;
};

// A transaction that hands the wallet to another program (CRITICAL). It is never signed.
const wallet = Keypair.fromSeed(new Uint8Array(32).fill(77)).publicKey;
const other = Keypair.fromSeed(new Uint8Array(32).fill(43)).publicKey;
const blockhash = (await (await fetch(rpc.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash" }) })).json()).result.value.blockhash;
const tx = Buffer.from(new Transaction({ feePayer: wallet, recentBlockhash: blockhash }).add(SystemProgram.assign({ accountPubkey: wallet, programId: other })).serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
/** The transaction, a part of it, an address in it or the RPC address, in anything Presign received. */
const leaks = (list) => list.filter((r) => [tx, tx.slice(-60), wallet.toBase58(), other.toBase58(), rpc.url].some((s) => r.text.includes(s))).map((r) => r.line);

try {
  for (const start = Date.now(); !(await fetch(`${PRESIGN}/api/health`).then((r) => r.ok, () => false)); await sleep(300)) if (next.exitCode !== null || Date.now() - start > 60_000) throw new Error("the Presign server did not start");
  const { targetId } = await cdp("Target.createTarget", { url: "about:blank" });
  session = (await cdp("Target.attachToTarget", { targetId, flatten: true })).sessionId;

  // The menu changes the address without loading a page; /private must then load itself, to get its own policy.
  await open("/your-data");
  await sleep(1_000);
  await run(`window.__sameDocument = true; document.querySelector('header a[href="/private"], footer a[href="/private"], a[href="/private"]').click()`);
  await until(`location.pathname === "/private" && document.readyState === "complete" && !window.__sameDocument`, "/private in a document of its own");
  await connect();
  check(true, "opened from a link on another page, it loads its own document and connects");

  await open("/private");
  check((await run(`document.getElementById("private-tx")`)) === null, "no box for a transaction before the lock");
  const start = arrived.length;
  await connect();
  check(leaks(arrived.slice(start)).length === 0, "Presign was not told the RPC address", leaks(arrived.slice(start)).join(", "));

  const locked = arrived.length;
  await type("private-tx", tx);
  await press("Check in this browser");
  await until(`document.getElementById("report-risk")`, "the report");
  const report = await run(`document.querySelector("main").innerText`);
  check(/critical/i.test(report), "the report is shown, with the CRITICAL finding", report.slice(0, 300));
  check((rpc.counts.simulateTransaction ?? 0) >= 1, "the person's RPC provider simulated it");
  check(!(await run("location.href")).includes("#"), "the address bar holds nothing of it");
  if (process.env.E2E_SHOT) writeFileSync(process.env.E2E_SHOT, Buffer.from((await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).data, "base64"));

  // The page itself tries every way out a script has without leaving the page.
  const tries = await run(`(async () => {
    const t = ${JSON.stringify(tx)}, u = "/api/health?leak=" + encodeURIComponent(t), out = {};
    const failed = (el) => new Promise((r) => { el.onload = () => r("LOADED"); el.onerror = () => r("blocked"); setTimeout(() => r("no answer"), 1500); });
    out.fetch = await fetch(u).then(() => "SENT", () => "blocked");
    out.xhr = await new Promise((r) => { const x = new XMLHttpRequest(); x.onload = () => r("SENT"); x.onerror = () => r("blocked"); try { x.open("POST", "/api/transaction/analyze"); x.send(t); } catch { r("blocked"); } });
    navigator.sendBeacon(u, t); out.beacon = "tried";
    try { new WebSocket("ws://localhost:${PORT}/" + encodeURIComponent(t)); } catch {} out.websocket = "tried";
    try { new EventSource(u); } catch {} out.eventsource = "tried";
    const img = new Image(); const i = failed(img); img.src = u; out.image = await i;
    const s = document.createElement("script"); const sp = failed(s); s.src = u; document.head.append(s); out.script = await sp;
    const l = document.createElement("link"); l.rel = "stylesheet"; const lp = failed(l); l.href = u; document.head.append(l); out.stylesheet = await lp;
    const f = document.createElement("iframe"); f.src = u; document.body.append(f); out.frame = "tried";
    const form = document.createElement("form"); form.action = u; form.method = "post"; document.body.append(form); form.submit(); out.form = "tried";
    await new Promise((r) => setTimeout(r, 1000));
    return JSON.stringify(out);
  })()`);
  const after = arrived.slice(locked);
  check(after.length === 0, "after the lock NOTHING reached Presign: not from the check, nor when the page tried fetch, XHR, beacon, WebSocket, EventSource, image, script, stylesheet, frame and form", `${after.map((r) => r.line.slice(0, 120)).join(", ")} ${tries}`);

  // The way out for the person: another page opens normally. And the control: there, the recorder does see it.
  await run(`document.querySelector('header a[href="/transaction"], a[href="/transaction"]').click()`);
  await until(`location.pathname === "/transaction" && document.getElementById("tx-input")`, "/transaction after the locked page");
  await sleep(1_500);
  const control = arrived.length;
  await type("tx-input", tx);
  await press("Analyze");
  await until(`document.getElementById("report-risk")`, "the report on /transaction");
  check(leaks(arrived.slice(control)).some((l) => l.startsWith("POST /api/transaction/analyze")), "control: the ordinary check on /transaction does send it, and the recorder sees it");
} catch (error) {
  check(false, "the run finished", error.message);
} finally {
  await Promise.race([cdp("Browser.close").catch(() => undefined), sleep(3_000)]);
  next.kill();
  recorder.closeAllConnections();
  recorder.close();
  await rpc.close();
}
await sleep(500);
await rm(work, { recursive: true, force: true }).catch(() => undefined);
console.log(failed ? `\n${failed} check(s) failed` : "\nPrivate mode: all checks passed");
process.exit(failed ? 1 : 0);
