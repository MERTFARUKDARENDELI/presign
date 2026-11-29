import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Audit 2026-10-18 (API-001, SOL-011): the automated-signer gate of /api/transaction/analyze — which MCP, the AI
// tools and the /transaction report use — skipped the context checks of the pre-sign review (tokens the wallet would
// receive, address-poisoning recipients): for the same bytes a human saw HIGH/block and a machine SAFE/no_known_risk.
// And every LOW + COMPLETE verdict was no_known_risk, including LOW signals an automated signer must not act on alone.

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn(), resolveLookupTables: vi.fn() }));
vi.mock("@/lib/solana/tokens", async (o) => ({ ...(await o<object>()), getTokenMetadataBatch: vi.fn(async () => new Map()) }));
vi.mock("@/lib/token/scanner", async (o) => ({ ...(await o<object>()), analyzeTokensBatch: vi.fn() }));

import { gateFor, LOW_SIGNALS_NEEDING_REVIEW, needsHumanReview } from "@/lib/agent/gate";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning } from "@/lib/presign/signing";
import { rpcCall } from "@/lib/solana/client";
import { MEMO_PROGRAM_ID } from "@/lib/solana/constants";
import { analyzeTokensBatch } from "@/lib/token/scanner";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionEffects } from "@/lib/transaction/types";
import { ATTACKER, buildTx, MINT, WALLET, WALLET_ATA } from "../helpers/fixtures";

const W = WALLET.toBase58();
const A = ATTACKER.toBase58();
const SID = "session-aaaaaaaaaaaaaaaaaaaaaaaa";
const memo = () => new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from("swap") });

function effects(o: Partial<TransactionEffects> = {}): TransactionEffects {
  return { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 2, preStateSlot: 1, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: W, preLamports: "100000000", postLamports: "99995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [], ...o };
}
const sim = (e: TransactionEffects) =>
  vi.mocked(simulateTransaction).mockResolvedValue({ effects: e, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W }, tokenAccountMints: {}, innerInstructions: null });
const honeypot = () =>
  vi.mocked(analyzeTokensBatch).mockResolvedValue(new Map([[MINT.toBase58(), { mint: MINT.toBase58(), risk: { level: "CRITICAL", status: "COMPLETE", score: 90, summary: "", signals: [{ code: "TOKEN_PERMANENT_DELEGATE", title: "Permanent delegate", description: "issuer can take it back", severity: "CRITICAL", evidenceIds: [] }], evidence: [], sources: [] } }]]) as never);

/** Recipient history: `history[address]` = its recent signatures; a signature's parsed transaction from `txs`. */
function chain(history: Record<string, string[]>, txs: Record<string, unknown> = {}) {
  vi.mocked(rpcCall).mockImplementation((async (method: string, params: unknown[]) => {
    const ok = (result: unknown) => ({ result, source: "HELIUS_RPC" as const, fallbackUsed: false });
    if (method === "getSignaturesForAddress") return ok((history[params[0] as string] ?? []).map((signature) => ({ signature, err: null })));
    if (method === "getTransaction") return ok(txs[params[0] as string] ?? null);
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}
/** A parsed transaction in which `from` sent `lamports` to `to` (signed by `from` only). */
const dust = (from: string, to: string, lamports: number) => ({
  slot: 1,
  blockTime: 1,
  meta: { err: null, fee: 5000, preBalances: [1_000_000, 0], postBalances: [1_000_000 - lamports - 5000, lamports], preTokenBalances: [], postTokenBalances: [], innerInstructions: [] },
  transaction: { signatures: ["x"], message: { accountKeys: [{ pubkey: from, signer: true, writable: true }, { pubkey: to, signer: false, writable: true }], instructions: [{ program: "system", programId: "11111111111111111111111111111111", parsed: { type: "transfer", info: { source: from, destination: to, lamports } } }] } },
});

beforeEach(() => {
  resetReplayRegistry();
  vi.mocked(rpcCall).mockReset();
  chain({});
  vi.mocked(resolveLookupTables).mockReset().mockResolvedValue({ writable: [], readonly: [] });
  vi.mocked(simulateTransaction).mockReset();
  vi.mocked(analyzeTokensBatch).mockReset().mockResolvedValue(new Map());
});

describe("one gate for the same bytes on every path", () => {
  it("a received honeypot token: the analysis API (MCP, AI tools, /transaction) blocks like the pre-sign review", async () => {
    sim(effects({ tokenChanges: [{ tokenAccount: WALLET_ATA.toBase58(), owner: W, mint: MINT.toBase58(), decimals: 6, preRaw: "0", postRaw: "1000000000", deltaRaw: "1000000000" }] }));
    honeypot();
    const tx = buildTx([memo()]).base64;
    const machine = await analyzeTransaction(tx, W);
    const review = await analyzeSigning({ type: "TRANSACTION", payload: tx, payloadEncoding: "base64", walletAddress: W }, SID);
    expect(machine.risk.signals.map((s) => s.code)).toContain(`PRESIGN_RECEIVED_RISKY_TOKEN:${MINT.toBase58()}`);
    expect(machine.gate).toBe("block");
    expect(review.decision.gate).toBe(machine.gate);
    expect(review.decision.risk.level).toBe(machine.risk.level);
    // The pre-sign review does not run (and count) the shared checks twice.
    expect(review.findings.signals.filter((s) => s.code.startsWith("PRESIGN_RECEIVED_RISKY_TOKEN"))).toHaveLength(1);
  });

  it("a recipient whose only contact was dust: the analysis API blocks like the pre-sign review", async () => {
    chain({ [W]: ["s1"], [A]: ["s1"] }, { s1: dust(A, W, 1) });
    sim(effects({ solChanges: [{ address: W, preLamports: "9000000000", postLamports: "3999995000", deltaLamports: "-5000005000" }] }));
    const tx = buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 5_000_000_000 })]).base64;
    const machine = await analyzeTransaction(tx, W);
    const review = await analyzeSigning({ type: "TRANSACTION", payload: tx, payloadEncoding: "base64", walletAddress: W }, SID);
    expect(machine.risk.signals.map((s) => s.code)).toContain(`PRESIGN_POISONED_RECIPIENT:${A}`);
    expect(machine.gate).toBe("block");
    expect(review.decision.gate).toBe(machine.gate);
  });

  it("a recipient history that cannot be read keeps the analysis API from COMPLETE", async () => {
    vi.mocked(rpcCall).mockRejectedValue(new Error("RPC down"));
    sim(effects({ solChanges: [{ address: W, preLamports: "9000000000", postLamports: "8999994999", deltaLamports: "-5001" }] }));
    const machine = await analyzeTransaction(buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]).base64, W);
    expect(machine.risk.status).toBe("PARTIAL");
    expect(machine.gate).toBe("require_human_review");
  });
});

describe("LOW signals an automated signer must not act on alone", () => {
  it.each(LOW_SIGNALS_NEEDING_REVIEW.map((c) => [c]))("%s (also suffixed) makes LOW + COMPLETE require a human", (code) => {
    expect(gateFor("LOW", "COMPLETE", [{ code }])).toBe("require_human_review");
    expect(gateFor("LOW", "COMPLETE", [{ code: `${code}:0` }])).toBe("require_human_review");
  });

  it("an informational LOW signal (e.g. a new token) still maps to no_known_risk; a code that only shares a prefix does not match", () => {
    expect(gateFor("LOW", "COMPLETE", [{ code: "TOKEN_NEW" }])).toBe("no_known_risk");
    expect(needsHumanReview("TX_RENT_DEPOSITED_ELSEWHERE")).toBe(false);
  });

  it("the gate never lowers HIGH / CRITICAL / incomplete verdicts", () => {
    expect(gateFor("HIGH", "COMPLETE", [])).toBe("block");
    expect(gateFor("SAFE", "PARTIAL", [])).toBe("require_human_review");
    expect(gateFor("SAFE", "COMPLETE", [])).toBe("no_known_risk");
  });
});
