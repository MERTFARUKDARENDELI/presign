import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearIdlCache } from "@/lib/anchor/source";
import { clearProposalHistoryCache } from "@/lib/multisig/history";
import { rpcCall } from "@/lib/solana/client";
import { SQUADS_V4_PROGRAM_ID } from "@/lib/squads/constants";
import { proposalPda, transactionPda, vaultPda } from "@/lib/squads/pda";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { simulateTransaction, type SimulationOutput } from "@/lib/transaction/simulate";
import { buildTx, key } from "../helpers/fixtures";
import { accountInfoValue, multisigAccountBytes, proposalAccountBytes, vaultSolTransfer, vaultTransactionBytes, type ChainAccount } from "../helpers/squads";

// Audit 2026-10-18 (SOL-006): every Squads instruction was analyzed against the first multisig in the transaction.
// A harmless instruction on multisig A placed first turned the execution of a proposal that drains multisig B's vault
// (CRITICAL) into MEDIUM / PARTIAL with "it will fail at execution" — B's vault looked like a foreign signer of A.

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn() }));
const rpc = vi.mocked(rpcCall);
const simulate = vi.mocked(simulateTransaction);

const A = key(80).toBase58();
const B = key(81).toBase58();
const MEMBER = key(41);
const M2 = key(42).toBase58();
const OUTSIDER = key(44).toBase58();
const VAULT_B = vaultPda(B, 0);
const SOL = 1_000_000_000n;

function chain(): Map<string, ChainAccount> {
  const m = new Map<string, ChainAccount>();
  for (const ms of [A, B]) {
    m.set(ms, { data: multisigAccountBytes({ members: [MEMBER.toBase58(), M2], threshold: 2, transactionIndex: 3n }), owner: SQUADS_V4_PROGRAM_ID });
    m.set(proposalPda(ms, 3n), { data: proposalAccountBytes(ms, 3n, 1, [M2]), owner: SQUADS_V4_PROGRAM_ID });
  }
  // A's proposal #3 is harmless (1 lamport between its own vault and itself is irrelevant: it is not executed here).
  m.set(transactionPda(A, 3n), { data: vaultTransactionBytes(A, M2, 3n, 0, vaultSolTransfer(vaultPda(A, 0), vaultPda(A, 1), 1n)), owner: SQUADS_V4_PROGRAM_ID });
  // B's proposal #3 sends 1000 SOL from B's vault to an outsider.
  m.set(transactionPda(B, 3n), { data: vaultTransactionBytes(B, M2, 3n, 0, vaultSolTransfer(VAULT_B, OUTSIDER, 1_000n * SOL)), owner: SQUADS_V4_PROGRAM_ID });
  return m;
}

function serve(accounts: Map<string, ChainAccount>) {
  rpc.mockImplementation((async (method: string, params: unknown[]) => {
    const ok = (result: unknown) => ({ result, source: "HELIUS_RPC", fallbackUsed: false });
    if (method === "getAccountInfo") return ok({ context: { slot: 1 }, value: accountInfoValue(accounts.get(params[0] as string)) });
    if (method === "getMultipleAccounts") return ok({ context: { slot: 1 }, value: (params[0] as string[]).map((a) => accountInfoValue(accounts.get(a))) });
    if (method === "getSignaturesForAddress") return ok([]);
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}

const effects = (address: string, pre: bigint, post: bigint): SimulationOutput => ({
  effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 10, preStateSlot: 10, stale: false, blockhashValid: null, feeLamports: "5000", solChanges: [{ address, preLamports: String(pre), postLamports: String(post), deltaLamports: String(post - pre) }], tokenChanges: [], accountChanges: [], notes: [] },
  effectsStatus: "COMPLETE",
  tokenAccountOwners: {},
  tokenAccountMints: {},
  innerInstructions: null,
});

const ix = (data: string, keys: Array<[string, boolean, boolean]>) =>
  new TransactionInstruction({ programId: new PublicKey(SQUADS_V4_PROGRAM_ID), keys: keys.map(([k, isSigner, isWritable]) => ({ pubkey: new PublicKey(k), isSigner, isWritable })), data: Buffer.from(data, "hex") });
/** proposalApprove(memo: None) on `ms`'s proposal #3. */
const approve = (ms: string) => ix("9025a488bcd82af800", [[ms, false, false], [MEMBER.toBase58(), true, true], [proposalPda(ms, 3n), false, true]]);
/** vaultTransactionExecute of `ms`'s proposal #3. */
const execute = (ms: string) => ix("c208a15799a419ab", [[ms, false, false], [proposalPda(ms, 3n), false, true], [transactionPda(ms, 3n), false, false], [MEMBER.toBase58(), true, false]]);

beforeEach(() => {
  rpc.mockReset();
  simulate.mockReset();
  clearIdlCache();
  clearProposalHistoryCache();
  serve(chain());
  // The vault simulation of B's proposal drains it; the member's own transaction only pays the fee.
  simulate.mockImplementation((async (_tx: unknown, _d: unknown, wallets: string[]) =>
    wallets.includes(VAULT_B) ? effects(VAULT_B, 1_000_500_000_000n, 500_000_000n) : effects(MEMBER.toBase58(), SOL, SOL - 5000n)) as unknown as typeof simulateTransaction);
});

const signalsOf = async (ixs: TransactionInstruction[]) => (await analyzeTransaction(buildTx(ixs, MEMBER).base64, MEMBER.toBase58())).risk;

describe("a transaction that acts on two multisigs", () => {
  it("baseline: executing B's draining proposal alone is CRITICAL", async () => {
    const r = await signalsOf([execute(B)]);
    expect(r.level).toBe("CRITICAL");
    expect(r.signals.map((s) => s.code).some((c) => c.startsWith("VAULT_TX_SOL_DRAIN"))).toBe(true);
  });

  it("an approve on A placed first does not lower B's drain (still CRITICAL, no false 'will fail at execution')", async () => {
    const r = await signalsOf([approve(A), execute(B)]);
    expect(r.level).toBe("CRITICAL");
    const codes = r.signals.map((s) => s.code);
    expect(codes.some((c) => c.startsWith("VAULT_TX_SOL_DRAIN"))).toBe(true);
    expect(codes.some((c) => c.startsWith("MS_FOREIGN_SIGNER"))).toBe(false);
    expect(codes).toContain("MS_MULTIPLE_MULTISIGS");
  });

  it("each multisig is analyzed with its own configuration; the first one stays the primary analysis", async () => {
    const a = await analyzeTransaction(buildTx([approve(A), execute(B)], MEMBER).base64, MEMBER.toBase58());
    expect(a.multisig?.multisig).toBe(A);
    expect(a.multisig?.others?.map((o) => o.multisig)).toEqual([B]);
    expect(a.multisig?.others?.[0].payloads[0]).toMatchObject({ vault: VAULT_B, status: "DECODED" });
    expect(a.gate).toBe("block");
  });
});
