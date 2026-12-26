// Private mode (plan 2.1): the transaction analysis runs in the browser and talks to the person's own RPC provider only.
// These tests build the real browser bundle, run it, and record every request it makes. The page and the browser's own
// enforcement are checked in tests/ui/private-page.test.tsx and, in a real Chrome, scripts/e2e/private-mode.mjs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync, gzipSync } from "node:zlib";
import { createTransferInstruction } from "@solana/spl-token";
import { SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inflate as nodeInflate } from "@/lib/anchor/inflate";
import { toJson } from "@/lib/api/response";
import { parseRpcAddress } from "@/lib/client/private-lock";
import { inflate } from "@/lib/private/inflate";
import { createHash } from "@/lib/private/node-crypto";
import { GENESIS_HASH } from "@/lib/solana/cluster";
import { SYSTEM_PROGRAM_ID } from "@/lib/solana/constants";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import type { TransactionAnalysis } from "@/lib/transaction/types";
import { bundlePrivateEngine } from "@/scripts/build-private-engine.mjs";
import { ATTACKER, ATTACKER_ATA, buildTx, MINT, parsedMint, parsedTokenAccount, WALLET, WALLET_ATA } from "../helpers/fixtures";

type Engine = typeof import("@/lib/private/engine");
const RPC = "https://rpc.customer.example/?api-key=test-only";
const W = WALLET.toBase58();

let dir: string;
let engine: Engine;
let bundle: { code: string; modules: string[] };
beforeAll(async () => {
  bundle = await bundlePrivateEngine();
  dir = mkdtempSync(path.join(tmpdir(), "presign-private-"));
  const file = path.join(dir, "engine.mjs");
  writeFileSync(file, bundle.code);
  engine = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Engine;
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// ---------------------------------------------------------------- a stand-in for the RPC provider
const system = (lamports: number, owner = SYSTEM_PROGRAM_ID) => ({ lamports, owner, data: ["", "base64"], executable: false, space: 0 });
interface Chain {
  genesis?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  das?: boolean;
  simulation?: "ok" | "refused";
}
const requests: Array<{ url: string; method: string }> = [];
function serve({ genesis = GENESIS_HASH["mainnet-beta"], before = {}, after = {}, das = true, simulation = "ok" }: Chain = {}) {
  const pre = (a: string) => before[a] ?? system(2_000_000_000);
  const at = (value: unknown) => ({ context: { slot: 100 }, value });
  const methods: Record<string, (p: never) => unknown> = {
    getGenesisHash: () => genesis,
    getMultipleAccounts: ([addresses]: [string[]]) => at(addresses.map(pre)),
    getAccountInfo: () => at(null),
    simulateTransaction: ([, c]: [string, { accounts: { addresses: string[] } }]) => at({ err: null, logs: [], unitsConsumed: 1, innerInstructions: [], accounts: c.accounts.addresses.map((a) => after[a] ?? (a === W ? system(1_999_995_000) : pre(a))) }),
    isBlockhashValid: () => at(true),
    getFeeForMessage: () => at(5000),
    getSignaturesForAddress: () => [],
    ...(das ? { getAssetBatch: () => [] } : {}),
  };
  if (simulation === "refused") delete methods.simulateTransaction;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: never };
    requests.push({ url: String(url), method });
    const answer = methods[method];
    return Response.json(answer ? { jsonrpc: "2.0", id: 1, result: answer(params) } : { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } });
  });
}

const transfer = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]).base64;
/** The wallet receives a token: what RugCheck and the token's name would be asked about. */
const receives: Chain = {
  before: { [MINT.toBase58()]: parsedMint({}), [WALLET_ATA.toBase58()]: parsedTokenAccount({ amount: "0" }), [ATTACKER_ATA.toBase58()]: parsedTokenAccount({ owner: ATTACKER.toBase58(), amount: "9000000" }) },
  after: { [WALLET_ATA.toBase58()]: parsedTokenAccount({ amount: "5000000" }), [ATTACKER_ATA.toBase58()]: parsedTokenAccount({ owner: ATTACKER.toBase58(), amount: "4000000" }) },
};
const receiveTx = () => buildTx([createTransferInstruction(ATTACKER_ATA, WALLET_ATA, ATTACKER, 5_000_000n)]).base64;

async function check(input: string, chain?: Chain): Promise<TransactionAnalysis> {
  serve(chain);
  expect(await engine.connect(RPC)).toMatchObject({ ok: true });
  const r = await engine.analyze({ input });
  if (!r.ok) throw new Error(r.message);
  return r.analysis;
}

beforeEach(() => {
  requests.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("where the transaction goes", () => {
  it("every request goes to the person's RPC address: no Presign, no RugCheck, no OtterSec, no other provider", async () => {
    await check(transfer());
    await check(receiveTx(), receives);
    expect(requests.map((r) => r.method)).toEqual(expect.arrayContaining(["getGenesisHash", "simulateTransaction", "getAssetBatch"]));
    expect([...new Set(requests.map((r) => r.url))]).toEqual([RPC]);
  });

  it("before a transaction is there, connecting asks only which cluster the endpoint serves", async () => {
    serve();
    expect(await engine.connect(RPC)).toEqual({ ok: true, cluster: "mainnet-beta" });
    expect(requests.map((r) => r.method)).toEqual(["getGenesisHash"]);
  });

  it("nothing about it is written to the browser's console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await check(receiveTx(), { ...receives, das: false });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("the result", () => {
  // The clock is fixed so that both runs stamp the same time.
  const withoutIds = (a: unknown) => JSON.parse(toJson(a)) as TransactionAnalysis;

  it.each<[string, () => TransactionInstruction[], Chain]>([
    ["a transfer", () => [SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })], {}],
    ["an account handed to another program", () => [SystemProgram.assign({ accountPubkey: WALLET, programId: ATTACKER })], { after: { [W]: system(1_999_995_000, ATTACKER.toBase58()) } }],
    ["a simulation the provider refuses", () => [SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })], { simulation: "refused" }],
  ])("is the server's own, to the last field: %s", async (_name, instructions, chain) => {
    const input = buildTx(instructions()).base64;
    vi.useFakeTimers({ now: new Date("2027-01-15T00:00:00Z"), toFake: ["Date"] });
    try {
      const here = await check(input, chain);
      vi.stubEnv("SOLANA_CLUSTER", "mainnet-beta");
      vi.stubEnv("HELIUS_API_KEY", "test-only");
      vi.stubEnv("RUGCHECK_DISABLED", "true");
      vi.stubEnv("OTTERSEC_DISABLED", "true");
      expect(here).toEqual(withoutIds(await analyzeTransaction(input)));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the dangerous one is CRITICAL and blocked for automation; a plain transfer is not", async () => {
    const assign = buildTx([SystemProgram.assign({ accountPubkey: WALLET, programId: ATTACKER })]).base64;
    expect(await check(assign, { after: { [W]: system(1_999_995_000, ATTACKER.toBase58()) } })).toMatchObject({ risk: { level: "CRITICAL" }, gate: "block" });
    expect(await check(transfer())).toMatchObject({ risk: { status: "COMPLETE" }, gate: "no_known_risk" });
  });

  it("a check that private mode cannot run shows as PARTIAL, never as passed", async () => {
    const received = await check(receiveTx(), receives);
    expect(received.effects?.tokenChanges).toContainEqual(expect.objectContaining({ owner: W, deltaRaw: "5000000" }));
    expect(received.risk.status).toBe("PARTIAL");
    expect(received.gate).toBe("require_human_review");
    expect(received.risk.sources).toContainEqual(expect.objectContaining({ source: "RUGCHECK", status: "FAILED" }));
    // A provider without token names (DAS) makes one more missing check.
    const unnamed = await check(receiveTx(), { ...receives, das: false });
    expect(unnamed.risk.sources).toContainEqual(expect.objectContaining({ source: "HELIUS_DAS", status: "FAILED" }));
  });

  it("no simulation, no verdict of safety", async () => {
    const r = await check(transfer(), { simulation: "refused" });
    expect(r.risk.level).not.toBe("SAFE");
    expect(r.risk.status).not.toBe("COMPLETE");
    expect(r.gate).toBe("require_human_review");
  });

  it("a team policy saved in the browser is applied", async () => {
    serve();
    await engine.connect(RPC);
    const r = await engine.analyze({ input: transfer(), policy: { version: 1, name: "ours", allowedRecipients: [W] } });
    expect(r).toMatchObject({ ok: true, analysis: { policy: { name: "ours", checks: [expect.objectContaining({ rule: "allowedRecipients" })] } } });
  });

  it("the cluster is the endpoint's own; an unknown or silent endpoint is refused, and bad input is explained", async () => {
    serve({ genesis: GENESIS_HASH.devnet });
    expect(await engine.connect(RPC)).toEqual({ ok: true, cluster: "devnet" });
    expect((await engine.analyze({ input: transfer() })) as object).toMatchObject({ analysis: { cluster: "devnet" } });
    serve({ genesis: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY" });
    expect(await engine.connect(RPC)).toEqual({ ok: false, reason: "UNKNOWN_CLUSTER" });
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("Failed to fetch")));
    // More than the circuit breaker allows: a corrected address must still get its own answer.
    for (let i = 0; i < 4; i++) expect(await engine.connect(RPC)).toEqual({ ok: false, reason: "NO_ANSWER" });
    serve();
    expect(await engine.connect(RPC)).toMatchObject({ ok: true });
    expect(await engine.analyze({ input: "not a transaction" })).toMatchObject({ ok: false, message: expect.stringMatching(/\w/) });
    expect(await engine.analyze({ input: transfer(), walletAddress: "nope" })).toMatchObject({ ok: false });
  });
});

describe("what is in the browser bundle", () => {
  it("no AI, no secret, no session, no store; no setting is left to read", () => {
    expect(bundle.modules).toContain("lib/transaction/analyze.ts");
    const never = /^(lib\/ai\/|lib\/api\/(shared-store|alerts|logger|metrics|handler|rate-limit)|lib\/presign\/(tokens|approval-signer|signing|replay|explain)|lib\/solana\/config\.ts|app\/|node_modules\/(@anthropic-ai|@vercel|next)\/)/;
    expect(bundle.modules.filter((m) => never.test(m))).toEqual([]);
    expect(bundle.code).not.toMatch(/process\.env|anthropic|generativelanguage|api\.rugcheck\.xyz|PRESIGN_SESSION_SECRET/i);
  });

  it("a server-only module nobody reviewed for the browser stops the build", async () => {
    await expect(bundlePrivateEngine("lib/presign/tokens.ts")).rejects.toThrow(/lib\/presign\/tokens\.ts is server-only and not reviewed/);
    await expect(bundlePrivateEngine("lib/ai/client.ts")).rejects.toThrow(/lib\/ai\/client\.ts is server-only and not reviewed/);
  }, 60_000);

  it("is built before every build and dev start, and never committed", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    for (const s of ["dev", "build"]) expect(scripts[s]).toMatch(/^npm run build:private && next /);
    expect(readFileSync(".gitignore", "utf8")).toMatch(/^\/public\/private-engine\.js\r?$/m);
  });
});

describe("the browser's stand-ins for Node modules", () => {
  it("decompress and hash exactly as Node does, with the same limit", async () => {
    const text = Buffer.from(JSON.stringify({ instructions: Array.from({ length: 200 }, (_, i) => ({ name: `ix${i}` })) }));
    for (const [format, data] of [["zlib", deflateSync(text)], ["gzip", gzipSync(text)]] as const) {
      expect(Buffer.from(await inflate(data, format, 1_000_000)).equals(text)).toBe(true);
      expect(Buffer.from(await nodeInflate(data, format, 1_000_000)).equals(text)).toBe(true);
      await expect(inflate(data, format, text.length - 1)).rejects.toThrow();
      await expect(nodeInflate(data, format, text.length - 1)).rejects.toThrow();
      await expect(inflate(data.subarray(0, 20), format, 1_000_000)).rejects.toThrow();
    }
    const node = await import("node:crypto");
    expect(createHash("sha256").update("global:").update(text).digest("hex")).toBe(node.createHash("sha256").update("global:").update(text).digest("hex"));
    expect(() => createHash("md5")).toThrow();
  });
});

describe("the RPC address", () => {
  const here = "https://presign-app.vercel.app";
  it("takes an https provider or a node on this computer, and keeps the key out of what is shown", () => {
    expect(parseRpcAddress(` ${RPC} `, here)).toEqual({ ok: true, url: RPC, origin: "https://rpc.customer.example", host: "rpc.customer.example" });
    expect(parseRpcAddress("http://127.0.0.1:8899", here)).toMatchObject({ ok: true, origin: "http://127.0.0.1:8899" });
  });
  it.each([
    ["", /full address/],
    ["rpc.example.com", /full address/],
    ["http://rpc.example.com", /https/],
    ["http://localhost.evil.example", /https/],
    ["javascript:alert(1)", /https/],
    ["https://user:pass@rpc.example.com", /user name/],
    [`${here}/api/health`, /Presign's own/],
    ["https://api.mainnet.solana.com", /shared public/],
    ["https://API.devnet.solana.com/", /shared public/],
  ])("refuses %s", (raw, why) => {
    const r = parseRpcAddress(raw, here);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(why);
  });
});
