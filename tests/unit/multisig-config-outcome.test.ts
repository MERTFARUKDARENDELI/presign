import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { clearIdlCache } from "@/lib/anchor/source";
import { clearProposalHistoryCache } from "@/lib/multisig/history";
import type { MultisigAnalysis } from "@/lib/multisig/types";
import { evaluatePolicy } from "@/lib/policy/evaluate";
import { policySchema } from "@/lib/policy/schema";
import { evaluateProposalRisk } from "@/lib/security/rules/multisig";
import { rpcCall } from "@/lib/solana/client";
import { SQUADS_V4_PROGRAM_ID } from "@/lib/squads/constants";
import { controlledAddresses, vaultPda } from "@/lib/squads/pda";
import type { ConfigAction, MultisigAccount, SquadsPermission } from "@/lib/squads/types";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { simulateTransaction } from "@/lib/transaction/simulate";
import { buildTx, key } from "../helpers/fixtures";
import { accountInfoValue, multisigAccountBytes, type ChainAccount } from "../helpers/squads";

// Audit 2026-10-18: SOL-008 (configuration changes rated one by one, not by the configuration they leave behind),
// SOL-009 (spendingLimitUse rated only from the member's own balance), SOL-019 (an unlimited spending limit for an
// outside key, to any destination, only MEDIUM), SOL-024 (removing the config authority rated CRITICAL).

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn() }));

const MS = key(40).toBase58();
const [M1, M2, M3] = [key(41), key(42), key(43)].map((k) => k.toBase58());
const [X1, X2] = [key(70), key(71)].map((k) => k.toBase58());
const ALL: SquadsPermission[] = ["Initiate", "Vote", "Execute"];
const U64_MAX = (2n ** 64n - 1n).toString();

const account = (threshold = 2, configAuthority: string | null = null): MultisigAccount =>
  ({ createKey: key(60).toBase58(), configAuthority, threshold, timeLock: 86_400, transactionIndex: "3", staleTransactionIndex: "0", rentCollector: null, bump: 255, members: [M1, M2, M3].map((k) => ({ key: k, permissions: ALL })) }) as MultisigAccount;
const analysis = (actions: ConfigAction[], acc: MultisigAccount | null = account()): MultisigAnalysis => ({
  programId: SQUADS_V4_PROGRAM_ID,
  multisig: MS,
  account: acc,
  accountStatus: acc ? "OK" : "NOT_FOUND",
  instructions: [],
  proposals: [],
  payloads: [],
  configActions: actions.map((action) => ({ origin: "config transaction #3", action })),
  controlled: controlledAddresses(MS),
  malformed: [],
});
const add = (k: string): ConfigAction => ({ type: "AddMember", member: { key: k, permissions: ALL } });
const remove = (k: string): ConfigAction => ({ type: "RemoveMember", member: k });
const sev = (a: MultisigAnalysis, code: string) => evaluateProposalRisk(a).signals.find((s) => s.code === code || s.code.startsWith(`${code}:`))?.severity;

describe("SOL-008 — configuration changes are rated by the configuration they leave behind", () => {
  it("two outside keys added to a 2-of-3 reach the threshold alone: CRITICAL takeover (each addition alone was MEDIUM)", () => {
    const a = analysis([add(X1), add(X2)]);
    expect(sev(a, "MS_MEMBER_ADDED")).toBe("MEDIUM");
    expect(sev(a, "MS_CONFIG_TAKEOVER")).toBe("CRITICAL");
    expect(evaluateProposalRisk(a).level).toBe("CRITICAL");
  });

  it("one key added while the threshold drops to 1: CRITICAL (the new key alone passes anything)", () => {
    expect(sev(analysis([add(X1), { type: "ChangeThreshold", newThreshold: 1 }]), "MS_CONFIG_TAKEOVER")).toBe("CRITICAL");
  });

  it("removing two honest members and adding one key: the remaining member cannot pass anything without it (HIGH)", () => {
    expect(sev(analysis([remove(M2), remove(M3), add(X1)]), "MS_CONFIG_CONTROL_LOST")).toBe("HIGH");
  });

  it("swapping an honest member for a new key in a 2-of-3: the new key plus any one member (the proposer) suffice (HIGH)", () => {
    const a = analysis([remove(M3), add(X1)]);
    expect(sev(a, "MS_CONFIG_MEMBER_SWAP")).toBe("HIGH");
    expect(evaluateProposalRisk(a).level).toBe("HIGH");
  });

  it("adding one member without removing anyone stays MEDIUM; with an unknown current configuration nothing is inferred", () => {
    const a = analysis([add(X1)]);
    const codes = evaluateProposalRisk(a).signals.map((s) => s.code);
    expect(codes.some((c) => /^MS_CONFIG_(TAKEOVER|CONTROL_LOST|MEMBER_SWAP)/.test(c))).toBe(false);
    expect(evaluateProposalRisk(a).level).toBe("MEDIUM");
    expect(evaluateProposalRisk(analysis([add(X1), add(X2)], null)).signals.some((s) => s.code === "MS_CONFIG_TAKEOVER")).toBe(false);
  });
});

describe("SOL-024 — removing the config authority is not a key gaining control", () => {
  it("Pubkey::default: LOW MS_CONFIG_AUTHORITY_REMOVED (needs a human for automation); a real key stays CRITICAL", () => {
    const removed = analysis([{ type: "SetConfigAuthority", newConfigAuthority: SystemProgram.programId.toBase58() }], account(2, M1));
    const r = evaluateProposalRisk(removed);
    expect(r.signals.map((s) => [s.code.split(":")[0], s.severity])).toContainEqual(["MS_CONFIG_AUTHORITY_REMOVED", "LOW"]);
    expect(r.signals.some((s) => s.code.startsWith("MS_CONFIG_AUTHORITY_SET"))).toBe(false);
    expect(gateFor(r.level, "COMPLETE", r.signals)).not.toBe("no_known_risk");
    expect(sev(analysis([{ type: "SetConfigAuthority", newConfigAuthority: X1 }]), "MS_CONFIG_AUTHORITY_SET")).toBe("CRITICAL");
    // The policy check already treated Pubkey::default as removal: the two agree.
    const p = policySchema.parse({ version: 1, name: "t", authorityHolders: [M1] });
    const subject = { mode: "proposal" as const, multisig: MS, account: account(2, M1), controlled: [], payloads: [], configActions: removed.configActions, usesDurableNonce: false };
    expect(evaluatePolicy(p, subject, { guardProgram: null }).checks.every((c) => c.status !== "violation")).toBe(true);
  });
});

describe("SOL-019 — spending limits are rated by who may spend, how much and where", () => {
  const limit = (members: string[], amount: string, destinations: string[] = []): ConfigAction => ({ type: "AddSpendingLimit", createKey: key(61).toBase58(), vaultIndex: 0, mint: SystemProgram.programId.toBase58(), amount, period: "Day", members, destinations });
  it.each([
    ["an outside key, unlimited, to any destination", [X1], U64_MAX, [], "CRITICAL"],
    ["an outside key, a bounded amount", [X1], "1000", [], "HIGH"],
    ["a member, unlimited, to any destination", [M1], U64_MAX, [], "HIGH"],
    ["a member, bounded, to any destination", [M1], "1000", [], "MEDIUM"],
    ["a member, bounded, to listed destinations", [M1], "1000", [M2], "LOW"],
  ] as const)("%s → %s", (_, members, amount, destinations, expected) => {
    expect(sev(analysis([limit([...members], amount, [...destinations])]), "MS_SPENDING_LIMIT_ADDED")).toBe(expected);
  });

  it("a key added as a member by the same proposal is not an outsider", () => {
    expect(sev(analysis([add(X1), limit([X1], "1000", [M2])]), "MS_SPENDING_LIMIT_ADDED")).toBe("LOW");
  });
});

describe("SOL-009 — spendingLimitUse: the vault's outflow and recipient are rated", () => {
  const VAULT = vaultPda(MS, 0);
  const ATTACKER = key(72).toBase58();
  const u64 = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  /** spendingLimitUse(amount, decimals 9, memo None) of SOL from vault 0 to `to`; absent optional accounts are the program id. */
  const use = (to: string, lamports: bigint) =>
    new TransactionInstruction({
      programId: new PublicKey(SQUADS_V4_PROGRAM_ID),
      keys: [MS, M1, key(62).toBase58(), VAULT, to, SystemProgram.programId.toBase58(), SQUADS_V4_PROGRAM_ID, SQUADS_V4_PROGRAM_ID, SQUADS_V4_PROGRAM_ID, SQUADS_V4_PROGRAM_ID].map((k, i) => ({ pubkey: new PublicKey(k), isSigner: i === 1, isWritable: i === 2 || i === 3 || i === 4 })),
      data: Buffer.concat([Buffer.from("1039827fc1149b86", "hex"), u64(lamports), Buffer.from([9, 0])]),
    });

  beforeEach(() => {
    clearIdlCache();
    clearProposalHistoryCache();
    const accounts = new Map<string, ChainAccount>([[MS, { data: multisigAccountBytes({ members: [M1, M2, M3], threshold: 2, transactionIndex: 3n }), owner: SQUADS_V4_PROGRAM_ID }]]);
    vi.mocked(rpcCall).mockReset().mockImplementation((async (method: string, params: unknown[]) => {
      const ok = (result: unknown) => ({ result, source: "HELIUS_RPC", fallbackUsed: false });
      if (method === "getAccountInfo") return ok({ context: { slot: 1 }, value: accountInfoValue(accounts.get(params[0] as string)) });
      if (method === "getMultipleAccounts") return ok({ context: { slot: 1 }, value: (params[0] as string[]).map((a) => accountInfoValue(accounts.get(a))) });
      if (method === "getSignaturesForAddress") return ok([]);
      throw new Error(`unexpected rpc ${method}`);
    }) as unknown as typeof rpcCall);
    // The member only pays the fee; the 500 SOL leave the vault.
    vi.mocked(simulateTransaction).mockReset().mockResolvedValue({ effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 2, preStateSlot: 1, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: M1, preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }, { address: VAULT, preLamports: "600000000000", postLamports: "100000000000", deltaLamports: "-500000000000" }], tokenChanges: [], accountChanges: [], notes: [] }, effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: null });
  });

  it("500 SOL from the vault to an outside address: MEDIUM MS_SPENDING_LIMIT_USE naming amount and recipient", async () => {
    const r = await analyzeTransaction(buildTx([use(ATTACKER, 500_000_000_000n)], key(41)).base64, M1);
    const s = r.risk.signals.find((x) => x.code.startsWith("MS_SPENDING_LIMIT_USE"));
    expect(s?.severity).toBe("MEDIUM");
    expect(r.risk.evidence.find((e) => e.id === s!.evidenceIds[0])?.observed).toContain(`500 SOL from vault ${VAULT} to ${ATTACKER}`);
    expect(r.gate).toBe("require_human_review");
  });

  it("the same spend signed with a durable nonce is CRITICAL (was only TX_DURABLE_NONCE MEDIUM)", async () => {
    const nonce = SystemProgram.nonceAdvance({ noncePubkey: key(63), authorizedPubkey: key(41) });
    const r = await analyzeTransaction(buildTx([nonce, use(ATTACKER, 500_000_000_000n)], key(41)).base64, M1);
    expect(r.risk.signals.find((x) => x.code.startsWith("MS_DURABLE_NONCE_SPENDING"))?.severity).toBe("CRITICAL");
    expect(r.risk.level).toBe("CRITICAL");
    expect(r.gate).toBe("block");
  });

  it("a spend between the multisig's own vaults is LOW, and still needs a human for automation", async () => {
    const r = await analyzeTransaction(buildTx([use(vaultPda(MS, 1), 1_000_000_000n)], key(41)).base64, M1);
    expect(r.risk.signals.find((x) => x.code.startsWith("MS_SPENDING_LIMIT_USE"))?.severity).toBe("LOW");
    expect(r.gate).not.toBe("no_known_risk");
  });
});
