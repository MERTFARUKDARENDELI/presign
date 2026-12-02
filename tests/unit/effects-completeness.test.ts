import { SystemProgram, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rpcCall } from "@/lib/solana/client";
import { SYSTEM_PROGRAM_ID } from "@/lib/solana/constants";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { MAX_TRACKED_ACCOUNTS, simulateTransaction } from "@/lib/transaction/simulate";
import { ATTACKER, buildTx, key, WALLET } from "../helpers/fixtures";

// Audit 2026-10-18: account changes a simulation (or an executed transaction's record) could not show were
// rated as if they had been seen — a cut account list, unparsed or missing post-states and undecodable CPI
// records only added a note, so the analysis stayed COMPLETE and could be SAFE. Only the RPC edge is mocked.
vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));
const rpc = vi.mocked(rpcCall);

const W = WALLET.toBase58();
const A = ATTACKER.toBase58();
const SOL = 1_000_000_000;
const system = (lamports: number) => ({ lamports, owner: SYSTEM_PROGRAM_ID, executable: false, rentEpoch: 0, space: 0, data: ["", "base64"] });

/** A quiet chain at slot 100 where every listed account is a system account the simulation leaves unchanged. */
function serve(sim: { post?: (accounts: unknown[]) => unknown[]; inner?: unknown; executed?: unknown } = {}) {
  const ok = (result: unknown) => ({ result, source: "HELIUS_RPC" as const, fallbackUsed: false });
  rpc.mockImplementation((async (method: string, params: unknown[]) => {
    const cfg = (params[1] ?? {}) as { accounts?: { addresses: string[] } };
    if (method === "getMultipleAccounts") return ok({ context: { slot: 100 }, value: (params[0] as string[]).map(() => system(SOL)) });
    if (method === "simulateTransaction") {
      const accounts = cfg.accounts!.addresses.map(() => system(SOL));
      return ok({ context: { slot: 100 }, value: { err: null, logs: [], accounts: sim.post ? sim.post(accounts) : accounts, unitsConsumed: 450, innerInstructions: sim.inner ?? [] } });
    }
    if (method === "getTransaction") return ok(sim.executed ?? null);
    // Recipient history (address-poisoning check, shared with the pre-sign review): no earlier contact.
    if (method === "getSignaturesForAddress") return ok([]);
    if (method === "isBlockhashValid") return ok({ context: { slot: 100 }, value: true });
    if (method === "getFeeForMessage") return ok({ context: { slot: 100 }, value: 5000 });
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}

const transfer = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]);

beforeEach(() => {
  rpc.mockReset();
});

describe("a simulation that shows every account change is the baseline", () => {
  it("no change, every check complete: SAFE", async () => {
    serve();
    const r = await analyzeTransaction(transfer().base64);
    expect([r.effectsStatus, r.risk.level, r.risk.status, r.gate]).toEqual(["COMPLETE", "SAFE", "COMPLETE", "no_known_risk"]);
  });
});

describe("what the simulation could not show is never SAFE", () => {
  it(`past ${MAX_TRACKED_ACCOUNTS} accounts the perspective wallet is still tracked, the cut is noted and the effects are PARTIAL`, async () => {
    serve();
    const vtx = VersionedTransaction.deserialize(transfer().bytes);
    const decoded = decodeTransaction(vtx);
    // A v0 transaction can write more accounts than one simulation tracks; stand-in: more writable accounts in the decoded list.
    const more = Array.from({ length: 70 }, (_, i) => key(150 + i).toBase58());
    decoded.accounts.push(...more.map((address, i) => ({ index: decoded.accounts.length + i, address, signer: false, writable: true, source: "lookup" as const })));
    const perspective = key(240).toBase58();

    const sim = await simulateTransaction(vtx, decoded, [perspective]);

    const call = rpc.mock.calls.find(([method]) => method === "simulateTransaction")!;
    const tracked = (call[1] as [string, { accounts: { addresses: string[] } }])[1].accounts.addresses;
    expect(tracked).toHaveLength(MAX_TRACKED_ACCOUNTS);
    expect(tracked).toEqual(expect.arrayContaining([W, A, perspective]));
    expect(sim.effects.notes).toContain(`9 of 73 account(s) were not tracked (at most ${MAX_TRACKED_ACCOUNTS} per simulation); their changes are not shown.`);
    expect(sim.effectsStatus).toBe("PARTIAL");
  });

  it("an account whose post-state cannot be parsed: noted, PARTIAL, not SAFE", async () => {
    serve({ post: (accounts) => accounts.map((a, i) => (i === 0 ? { lamports: "unreadable" } : a)) });
    const r = await analyzeTransaction(transfer().base64);
    expect([r.effectsStatus, r.risk.level, r.risk.status, r.gate]).toEqual(["PARTIAL", "UNKNOWN", "PARTIAL", "require_human_review"]);
    expect(r.effects?.notes).toContain("1 account(s) could not be parsed; their changes are not shown.");
  });

  it("a token account the RPC returns as raw bytes (not jsonParsed): unparsed, PARTIAL — not 'no token change'", async () => {
    const raw = { lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, rentEpoch: 0, space: 165, data: [Buffer.alloc(165).toString("base64"), "base64"] };
    serve({ post: (accounts) => accounts.map((a, i) => (i === 1 ? raw : a)) });
    const r = await analyzeTransaction(transfer().base64);
    expect([r.effectsStatus, r.risk.status]).toEqual(["PARTIAL", "PARTIAL"]);
    expect(r.gate).not.toBe("no_known_risk");
    expect(r.effects?.notes).toContain("1 account(s) could not be parsed; their changes are not shown.");
    // A parsed mint (owned by the token program, not a token account) is not mistaken for an unreadable one.
    const { diffSnapshots } = await import("@/lib/transaction/effects");
    const mint = { lamports: 1_461_600, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { program: "spl-token", parsed: { type: "mint", info: { decimals: 6 } }, space: 82 } };
    expect(diffSnapshots(["m"], [mint], [mint]).unparsed).toEqual([]);
    expect(diffSnapshots(["t"], [raw], [raw]).unparsed).toEqual(["t"]);
  });

  it("a successful simulation that returns fewer post-states than requested: noted, PARTIAL, not SAFE", async () => {
    serve({ post: (accounts) => accounts.slice(0, 1) });
    const r = await analyzeTransaction(transfer().base64);
    expect([r.effectsStatus, r.risk.level, r.risk.status, r.gate]).toEqual(["PARTIAL", "UNKNOWN", "PARTIAL", "require_human_review"]);
    expect(r.effects?.solChanges).toEqual([]);
    expect(r.effects?.notes).toContain("Simulation did not return post-state for all accounts; no balance changes are shown.");
  });
});

describe("inner (CPI) records that cannot be decoded make the analysis PARTIAL", () => {
  const unreadable = [{ index: 0, instructions: [{ programIdIndex: 99, accounts: [0], data: "1" }] }];

  it("from the simulation", async () => {
    serve({ inner: unreadable });
    const r = await analyzeTransaction(transfer().base64);
    expect([r.effectsStatus, r.risk.level, r.risk.status, r.gate]).toEqual(["PARTIAL", "UNKNOWN", "PARTIAL", "require_human_review"]);
    expect(r.effects?.notes).toContain("1 inner (CPI) instruction record(s) could not be decoded; what they do is not shown.");
  });

  it("from an executed transaction's record", async () => {
    const { base64 } = transfer();
    serve({ executed: { slot: 500, blockTime: null, transaction: [base64, "base64"], meta: { err: null, fee: 5000, preBalances: [SOL, SOL, 1], postBalances: [SOL, SOL, 1], innerInstructions: unreadable, logMessages: [] } } });
    const r = await analyzeTransaction(bs58.encode(new Uint8Array(64).fill(7)));
    expect(r.inputKind).toBe("signature");
    expect([r.effectsStatus, r.risk.level, r.risk.status, r.gate]).toEqual(["PARTIAL", "UNKNOWN", "PARTIAL", "require_human_review"]);
    expect(r.effects?.notes).toContain("1 inner (CPI) instruction record(s) could not be decoded; what they do is not shown.");
  });
});
