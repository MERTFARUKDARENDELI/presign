import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { clearIdlCache } from "@/lib/anchor/source";
import { clearProposalHistoryCache, HISTORY_LIMIT, loadProposalHistory, SIGNATURE_PAGE } from "@/lib/multisig/history";
import type { MultisigAnalysis } from "@/lib/multisig/types";
import { evaluatePolicy } from "@/lib/policy/evaluate";
import { policySchema } from "@/lib/policy/schema";
import { evaluateProposalRisk } from "@/lib/security/rules/multisig";
import { rpcCall } from "@/lib/solana/client";
import { SQUADS_V4_PROGRAM_ID } from "@/lib/squads/constants";
import { proposalPda } from "@/lib/squads/pda";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { simulateTransaction } from "@/lib/transaction/simulate";
import drift from "../fixtures/drift-2026-04-01.json";
import { buildTx, key } from "../helpers/fixtures";
import { accountInfoValue, multisigAccountBytes, proposalAccountBytes, type ChainAccount } from "../helpers/squads";

// Audit 2026-10-18 (SOL-005): the proposal history was one page of 25 signatures, so ~25 cheap transactions that
// merely reference the proposal pushed a vote signed in advance out of view; and a PARTIAL or FAILED history left the
// analysis COMPLETE (SAFE / no_known_risk). The pre-sign approve / execute path did not load the history at all.

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn() }));
const rpc = vi.mocked(rpcCall);

const MULTISIG = "2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88";
const PROPOSAL_7 = proposalPda(MULTISIG, 7n);
const SIGNER_1 = "39JyWrdbVdRqjzw9yyEjxNtTbTKcTPLdtdCgbz7C7Aq8";
const MEMBER = key(41);
const ok = (result: unknown) => ({ result, source: "HELIUS_RPC" as const, fallbackUsed: false });

/** A landed transaction that references the proposal and does nothing: what an attacker sends to bury the history. */
const SPAM_TX = buildTx([new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: new PublicKey(PROPOSAL_7), isSigner: false, isWritable: false }], data: Buffer.from([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) })], key(66)).base64;
const spam = (n: number, tag = "s") => Array.from({ length: n }, (_, i) => ({ signature: `${tag}${i}`.padEnd(88, "1"), err: null as unknown }));
const vote = (i: number) => ({ signature: drift.transactions[i].signature, err: null as unknown });

/** `pages[n]` = the proposal's n-th signature page (newest first); everything else as on chain. */
function serve(pages: Array<Array<{ signature: string; err?: unknown }>>, accounts = new Map<string, ChainAccount>()) {
  rpc.mockImplementation((async (method: string, params: unknown[]) => {
    if (method === "getSignaturesForAddress" && params[0] === PROPOSAL_7) {
      const before = (params[1] as { before?: string }).before;
      const at = before ? pages.findIndex((p) => p.length && p[p.length - 1].signature === before) + 1 : 0;
      return ok((pages[at] ?? []).map((r) => ({ slot: 1, blockTime: 1, memo: null, err: null, ...r })));
    }
    if (method === "getSignaturesForAddress") return ok([]);
    if (method === "getTransaction") {
      const t = drift.transactions.find((x) => x.signature === params[0]);
      if (t) return ok({ slot: t.slot, blockTime: t.blockTime, transaction: [t.transaction, "base64"], meta: t.meta });
      return ok({ slot: 2, blockTime: 2, transaction: [SPAM_TX, "base64"], meta: { err: null, fee: 5000, preBalances: [], postBalances: [], loadedAddresses: { writable: [], readonly: [] } } });
    }
    if (method === "getAccountInfo") return ok({ context: { slot: 1 }, value: accountInfoValue(accounts.get(params[0] as string)) });
    if (method === "getMultipleAccounts") return ok({ context: { slot: 1 }, value: (params[0] as string[]).map((a) => accountInfoValue(accounts.get(a))) });
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}

const emptyAnalysis = (): MultisigAnalysis => ({ programId: SQUADS_V4_PROGRAM_ID, multisig: MULTISIG, account: null, accountStatus: "OK", instructions: [], proposals: [], payloads: [], configActions: [], controlled: [], malformed: [] });
/** A proposal whose contents are fully known and harmless, so only the history decides whether the verdict is complete. */
const harmless = (): MultisigAnalysis => ({ ...emptyAnalysis(), payloads: [{ source: "EXECUTION_CPI", transaction: null, transactionIndex: null, vaultIndex: null, vault: null, status: "DECODED", detail: null, decoded: null, privileged: [] }] });

beforeEach(() => {
  rpc.mockReset();
  clearProposalHistoryCache();
  clearIdlCache();
  vi.mocked(simulateTransaction).mockReset();
});

describe("the history is read back to the proposal's creation", () => {
  it("25 transactions referencing the proposal no longer hide the vote signed in advance", async () => {
    serve([[...spam(20), vote(1), vote(0)]]);
    const h = await loadProposalHistory(PROPOSAL_7);
    expect(h.status).toBe("OK");
    expect(h.nonceSigned.map((n) => n.signature)).toEqual([drift.transactions[0].signature, drift.transactions[1].signature]);
    expect(evaluateProposalRisk(emptyAnalysis(), null, h).signals.map((s) => s.code)).toContain("MS_VOTE_SIGNED_IN_ADVANCE");
  });

  it("follows the `before` cursor past a full page (a page of failed spam does not end the history)", async () => {
    const failedSpam = spam(SIGNATURE_PAGE, "f").map((r) => ({ ...r, err: { InstructionError: [0, "Custom"] } }));
    serve([failedSpam, [vote(0)]]);
    const h = await loadProposalHistory(PROPOSAL_7);
    const calls = rpc.mock.calls.filter(([m, p]) => m === "getSignaturesForAddress" && (p as unknown[])[0] === PROPOSAL_7);
    expect(calls).toHaveLength(2);
    expect((calls[1][1] as Array<{ before?: string }>)[1].before).toBe(failedSpam[failedSpam.length - 1].signature);
    expect(h).toMatchObject({ status: "OK", checked: 1 });
    expect(h.nonceSigned).toHaveLength(1);
  });

  it("more landed transactions than the inspection cap: PARTIAL, never OK", async () => {
    serve([[...spam(HISTORY_LIMIT), vote(1), vote(0)]]);
    const h = await loadProposalHistory(PROPOSAL_7);
    expect(h.status).toBe("PARTIAL");
    expect(h.checked).toBe(HISTORY_LIMIT);
  });

  it("a history longer than the page cap: PARTIAL", async () => {
    const full = (tag: string) => spam(SIGNATURE_PAGE, tag).map((r) => ({ ...r, err: { InstructionError: [0, "Custom"] } }));
    serve([full("a"), full("b"), full("c"), [vote(0)]]);
    expect((await loadProposalHistory(PROPOSAL_7)).status).toBe("PARTIAL");
  });

  it("a malformed signature list is FAILED, not an empty (OK) history", async () => {
    rpc.mockResolvedValue(ok({ not: "a list" }) as never);
    expect((await loadProposalHistory(PROPOSAL_7)).status).toBe("FAILED");
  });
});

describe("an incomplete history keeps the verdict incomplete", () => {
  it.each(["PARTIAL", "FAILED"] as const)("%s history: PARTIAL, require_human_review — not SAFE / COMPLETE / no_known_risk", (status) => {
    const r = evaluateProposalRisk(harmless(), null, { status, checked: status === "FAILED" ? 0 : 10, nonceSigned: [] });
    expect(r.status).toBe("PARTIAL");
    expect(gateFor(r.level, r.status, r.signals)).toBe("require_human_review");
    expect(r.evidence.map((e) => e.label)).toContain("Proposal history incomplete");
    const baseline = evaluateProposalRisk(harmless(), null, { status: "OK", checked: 3, nonceSigned: [] });
    expect([baseline.status, gateFor(baseline.level, baseline.status, baseline.signals)]).toEqual(["COMPLETE", "no_known_risk"]);
  });

  it("a no-durable-nonce policy is unverifiable on a PARTIAL history", () => {
    const p = policySchema.parse({ version: 1, name: "Council", forbidDurableNonce: true });
    const subject = { mode: "proposal" as const, multisig: MULTISIG, account: null, controlled: [], payloads: [], configActions: [], usesDurableNonce: false, history: { status: "PARTIAL" as const, checked: 24, nonceSigned: [] } };
    expect(evaluatePolicy(p, subject, { guardProgram: null }).checks.find((c) => c.rule === "forbidDurableNonce")!.status).toBe("unverifiable");
  });
});

describe("the pre-sign approve path loads the proposal's history", () => {
  it("approving a proposal whose earlier votes landed inside durable nonces shows MS_VOTE_SIGNED_IN_ADVANCE", async () => {
    const accounts = new Map<string, ChainAccount>([
      [MULTISIG, { data: multisigAccountBytes({ members: [SIGNER_1, MEMBER.toBase58(), key(42).toBase58()], threshold: 2, transactionIndex: 7n }), owner: SQUADS_V4_PROGRAM_ID }],
      [PROPOSAL_7, { data: proposalAccountBytes(MULTISIG, 7n, 1, [SIGNER_1]), owner: SQUADS_V4_PROGRAM_ID }],
    ]);
    serve([[vote(1), vote(0)]], accounts);
    // proposalApprove(memo: None): sha256("global:proposal_approve")[0..8] + Option::None.
    const approve = new TransactionInstruction({
      programId: new PublicKey(SQUADS_V4_PROGRAM_ID),
      keys: [
        { pubkey: new PublicKey(MULTISIG), isSigner: false, isWritable: false },
        { pubkey: MEMBER, isSigner: true, isWritable: true },
        { pubkey: new PublicKey(PROPOSAL_7), isSigner: false, isWritable: true },
      ],
      data: Buffer.from("9025a488bcd82af800", "hex"),
    });
    vi.mocked(simulateTransaction).mockResolvedValue({ effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 2, preStateSlot: 1, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: MEMBER.toBase58(), preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [] }, effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: null });
    const r = await analyzeTransaction(buildTx([approve], MEMBER).base64, MEMBER.toBase58());
    expect(r.multisig?.history).toMatchObject({ status: "OK" });
    const s = r.risk.signals.find((x) => x.code === "MS_VOTE_SIGNED_IN_ADVANCE");
    expect(s?.severity).toBe("HIGH");
    expect(r.gate).toBe("block");
  });
});
