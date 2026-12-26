import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { AuthorityType, createApproveInstruction, createCloseAccountInstruction, createInitializeAccount2Instruction, createInitializeAccount3Instruction, createInitializeAccountInstruction, createSetAuthorityInstruction, createTransferInstruction, NATIVE_MINT } from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { clearIdlCache, idlAddress } from "@/lib/anchor/source";
import { evaluateTransactionRisk, rentExemptMinimum } from "@/lib/security/rules/transaction";
import { rpcCall } from "@/lib/solana/client";
import { ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/solana/constants";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import { ATTACKER, buildTx, key, WALLET } from "../helpers/fixtures";

/**
 * Audit 2026-10-18/19, SOL-001 and SOL-002: a direct (non-multisig) admin transfer that an Anchor IDL names was
 * rated SAFE / COMPLETE / no_known_risk, and rent paid into an account an unverified program owns was "explained".
 */

vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));
const rpc = vi.mocked(rpcCall);

const W = WALLET.toBase58();
const A = ATTACKER.toBase58();
const DRIFT = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const UNKNOWN = key(77);
const STATE = key(91);
const sys = (lamports: number) => ({ lamports, owner: SYSTEM_PROGRAM_ID, executable: false, rentEpoch: 0, space: 0, data: ["", "base64"] });

/** A legacy Anchor IDL account (8-byte discriminator, 32-byte authority, u32 length, zlib JSON). */
function idlAccount(idl: object) {
  const z = deflateSync(Buffer.from(JSON.stringify(idl)));
  const out = Buffer.alloc(44 + z.length);
  out.writeUInt32LE(z.length, 40);
  z.copy(out, 44);
  return Uint8Array.from(out);
}

function serve(owner: PublicKey, idl: Map<string, { data: Uint8Array; owner: string }> = new Map()) {
  const state = { lamports: 5_000_000, owner: owner.toBase58(), executable: false, data: ["AAAA", "base64"] };
  const pre = (a: string) => (a === W ? sys(1_000_000_000) : a === STATE.toBase58() ? state : null);
  const post = (a: string) => (a === W ? sys(999_995_000) : a === STATE.toBase58() ? state : null);
  const ok = (result: unknown) => ({ result, source: "HELIUS_RPC" as const, fallbackUsed: false });
  rpc.mockImplementation((async (method: string, params: unknown[]) => {
    switch (method) {
      case "getMultipleAccounts":
        return ok({ context: { slot: 100 }, value: (params[0] as string[]).map(pre) });
      case "simulateTransaction": {
        const addrs = (params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
        return ok({ context: { slot: 100 }, value: { err: null, logs: [], accounts: addrs.map(post), unitsConsumed: 900, innerInstructions: [] } });
      }
      case "isBlockhashValid": return ok({ context: { slot: 100 }, value: true });
      case "getFeeForMessage": return ok({ context: { slot: 100 }, value: 5000 });
      case "getAccountInfo": {
        const a = idl.get(params[0] as string);
        return ok({ context: { slot: 100 }, value: a ? { data: [Buffer.from(a.data).toString("base64"), "base64"], owner: a.owner, lamports: 1, executable: false } : null });
      }
      default: throw new Error(`unexpected rpc ${method}`);
    }
  }) as unknown as typeof rpcCall);
}

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const ixFor = (program: PublicKey, name: string, arg: PublicKey | null) =>
  new TransactionInstruction({ programId: program, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: STATE, isSigner: false, isWritable: true }], data: arg ? Buffer.concat([disc(name), arg.toBuffer()]) : disc(name) });
const IDL = {
  name: "drift",
  version: "2.150.0",
  instructions: [
    { name: "updateAdmin", accounts: [{ name: "admin", isMut: true, isSigner: true }, { name: "state", isMut: true, isSigner: false }], args: [{ name: "admin", type: "publicKey" }] },
    { name: "transferOwnership", accounts: [{ name: "owner", isMut: true, isSigner: true }, { name: "state", isMut: true, isSigner: false }], args: [{ name: "newOwner", type: "publicKey" }] },
    { name: "updatePerpFeeStructure", accounts: [{ name: "admin", isMut: true, isSigner: true }, { name: "state", isMut: true, isSigner: false }], args: [] },
  ],
};
const withIdl = async (program: PublicKey, idl: object) => new Map([[await idlAddress(program.toBase58()), { data: idlAccount(idl), owner: program.toBase58() }]]);

beforeEach(() => {
  rpc.mockReset();
  clearIdlCache();
});

describe("SOL-001 — privileged actions in a plain transaction", () => {
  it("Drift updateAdmin(attacker) signed by the admin key, IDL loaded: HIGH and block (was SAFE / no_known_risk)", async () => {
    serve(DRIFT, await withIdl(DRIFT, IDL));
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, "update_admin", ATTACKER)]).base64);
    expect(r.decoded.instructions[0].type).toBe("anchor:updateAdmin");
    expect(r.risk.signals.map((s) => s.code)).toContain("TX_ADMIN_AUTHORITY_TRANSFER:0");
    expect(r.risk.level).toBe("HIGH");
    expect(r.gate).toBe("block");
    const signal = r.risk.signals.find((s) => s.code.startsWith("TX_ADMIN_AUTHORITY_TRANSFER"))!;
    expect(r.risk.evidence.filter((e) => signal.evidenceIds.includes(e.id)).map((e) => e.observed).join(" ")).toContain(A);
  });

  it("transferOwnership(newOwner) is classified the same way", async () => {
    serve(DRIFT, await withIdl(DRIFT, IDL));
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, "transfer_ownership", ATTACKER)]).base64);
    expect(r.risk.signals.map((s) => s.code)).toContain("TX_ADMIN_AUTHORITY_TRANSFER:0");
    expect(r.gate).toBe("block");
  });

  it("an admin role kept by the signing key itself raises no transfer signal", async () => {
    serve(DRIFT, await withIdl(DRIFT, IDL));
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, "update_admin", WALLET)]).base64);
    expect(r.risk.signals.map((s) => s.code).filter((c) => c.startsWith("TX_ADMIN"))).toEqual([]);
  });

  it("an administrative (non-transfer) call signed as admin is MEDIUM, reviewed by a human", async () => {
    serve(DRIFT, await withIdl(DRIFT, IDL));
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, "update_perp_fee_structure", null)]).base64);
    expect(r.risk.signals.find((s) => s.code.startsWith("TX_ADMIN_ACTION"))?.severity).toBe("MEDIUM");
    expect(r.gate).toBe("require_human_review");
  });

  it("an unidentified program that publishes its own IDL does not make the analysis COMPLETE", async () => {
    serve(UNKNOWN, await withIdl(UNKNOWN, { ...IDL, name: "rewards" }));
    const r = await analyzeTransaction(buildTx([ixFor(UNKNOWN, "update_admin", ATTACKER)]).base64);
    expect(r.decoded.instructions[0].type).toBe("anchor:updateAdmin");
    expect(r.risk.status).toBe("PARTIAL");
    expect(r.gate).not.toBe("no_known_risk");
    expect(r.risk.evidence.map((e) => e.label)).toContain("Instructions named only from an IDL");
  });

  it("without the IDL the call stays undecoded and PARTIAL (unchanged)", async () => {
    serve(DRIFT);
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, "update_admin", ATTACKER)]).base64);
    expect(r.risk.status).toBe("PARTIAL");
    expect(r.gate).toBe("require_human_review");
  });
});

/** Audit 2026-12-25, AUD-01: every IDL-decoded call a wallet signed was an "administrative action" (MEDIUM). */
describe("AUD-01 — an ordinary call is not an administrative action", () => {
  const rate = async (name: string, signerName: string, arg?: { name: string; value: PublicKey }) => {
    const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    const idl = { name: "drift", version: "2.150.0", instructions: [{ name, accounts: [{ name: signerName, isMut: true, isSigner: true }, { name: "state", isMut: true, isSigner: false }], args: arg ? [{ name: arg.name, type: "publicKey" }] : [] }] };
    serve(DRIFT, await withIdl(DRIFT, idl));
    const r = await analyzeTransaction(buildTx([ixFor(DRIFT, snake, arg?.value ?? null)]).base64);
    expect(r.decoded.instructions[0].type).toBe(`anchor:${name}`);
    return { admin: r.risk.signals.filter((s) => s.code.startsWith("TX_ADMIN")).map((s) => `${s.code}:${s.severity}`), gate: r.gate, risk: r.risk };
  };

  it.each([
    ["route", "userTransferAuthority"],
    ["sharedAccountsRoute", "userTransferAuthority"],
    ["swapV2", "tokenAuthority"],
    ["swap", "payer"],
    ["deposit", "authority"],
    ["withdraw", "owner"],
    ["placePerpOrder", "authority"],
    ["claim", "claimant"],
    ["openPosition", "funder"],
    ["registerVoter", "payer"],
    ["liquidUnstake", "getMsolFromAuthority"],
    ["collectFees", "positionAuthority"],
    ["collectFeesV2", "positionAuthority"],
    ["claimPositionFee", "owner"],
    ["updateFeesAndRewards", "payer"],
  ])("%s signed as %s raises no admin signal", async (name, signer) => {
    const r = await rate(name, signer);
    expect(r.admin).toEqual([]);
    expect(r.gate).toBe("no_known_risk");
  });

  it.each([
    ["pause", "authority"],
    ["updatePerpFeeStructure", "authority"],
    ["collectProtocolFees", "collectAuthority"],
    ["withdrawProtocolFees", "owner"],
    ["setMaxDeposit", "authority"],
    ["approve", "payer"],
    ["registerThing", "authority"],
    ["sync", "poolOwner"],
    ["withdraw", "adminAuthority"],
    ["withdraw", "governanceAuthority"],
    ["withdraw", "treasuryAuthority"],
    ["deposit", "superadmin"],
    ["updateUserDelegate", "authority"],
    ["mintTokens", "admin"],
    ["closeVault", "protocolAdmin"],
    ["execute", "upgradeAuthority"],
  ])("%s signed as %s still needs a human (MEDIUM)", async (name, signer) => {
    const r = await rate(name, signer);
    expect(r.admin).toEqual(["TX_ADMIN_ACTION:0:MEDIUM"]);
    expect(r.gate).toBe("require_human_review");
  });

  it("an authority handed to another key stays HIGH whatever the signer is called", async () => {
    const r = await rate("setAuthority", "payer", { name: "newAuthority", value: ATTACKER });
    expect(r.admin).toEqual(["TX_ADMIN_AUTHORITY_TRANSFER:0:HIGH"]);
    expect(r.gate).toBe("block");
  });

  it.each([
    ["handOver", "newAdmin"],
    ["deposit", "pendingOwner"],
    ["sync", "governance"],
  ])("%s that names a new holder in %s is a hand-over, whatever it is called", async (name, arg) => {
    expect((await rate(name, "payer", { name: arg, value: ATTACKER })).admin).toEqual(["TX_ADMIN_AUTHORITY_TRANSFER:0:HIGH"]);
    expect((await rate(name, "payer", { name: arg, value: WALLET })).admin).toEqual([]);
  });

  it("an everyday call that lets another key act for the wallet needs a human; the wallet's own key does not", async () => {
    expect((await rate("deposit", "authority", { name: "delegate", value: ATTACKER })).admin).toEqual(["TX_ADMIN_ACTION:0:MEDIUM"]);
    expect((await rate("deposit", "authority", { name: "delegate", value: WALLET })).admin).toEqual([]);
  });

  it("a new admin given as an account counts although an argument names the wallet", async () => {
    const accounts = [{ name: "payer", isMut: true, isSigner: true }, { name: "newAdmin", isMut: true, isSigner: false }];
    const run = async (name: string, args: Array<{ name: string; type: unknown }>, data: Buffer) => {
      const idl = { name: "drift", version: "2.150.0", instructions: [{ name, accounts, args }] };
      serve(DRIFT, await withIdl(DRIFT, idl));
      const ix = new TransactionInstruction({ programId: DRIFT, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: STATE, isSigner: false, isWritable: true }], data: Buffer.concat([disc(name), data]) });
      const r = await analyzeTransaction(buildTx([ix]).base64);
      return { codes: r.risk.signals.filter((x) => x.code.startsWith("TX_ADMIN")).map((x) => `${x.code}:${x.severity}`), evidence: r.risk.evidence.map((e) => e.observed).join(" ") };
    };
    const both = await run("sync", [{ name: "newAdmin", type: "publicKey" }], WALLET.toBuffer());
    expect(both.codes).toEqual(["TX_ADMIN_AUTHORITY_TRANSFER:0:HIGH"]);
    expect(both.evidence).toContain(STATE.toBase58());
  });

  describe("optional keys", () => {
    const run = async (name: string, arg: string, value: PublicKey | null) => {
      const idl = { name: "drift", version: "2.150.0", instructions: [{ name, accounts: [{ name: "payer", isMut: true, isSigner: true }, { name: "state", isMut: true, isSigner: false }], args: [{ name: arg, type: { option: "publicKey" } }] }] };
      serve(DRIFT, await withIdl(DRIFT, idl));
      const data = value ? Buffer.concat([disc(name), Buffer.from([1]), value.toBuffer()]) : Buffer.concat([disc(name), Buffer.from([0])]);
      const ix = new TransactionInstruction({ programId: DRIFT, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: STATE, isSigner: false, isWritable: true }], data });
      const r = await analyzeTransaction(buildTx([ix]).base64);
      expect(r.decoded.instructions[0].type).toBe(`anchor:${name}`);
      return r.risk.signals.filter((x) => x.code.startsWith("TX_ADMIN")).map((x) => `${x.code}:${x.severity}`);
    };
    it.each([
      ["deposit", "newAdmin", ATTACKER, ["TX_ADMIN_AUTHORITY_TRANSFER:0:HIGH"]],
      ["deposit", "delegate", ATTACKER, ["TX_ADMIN_ACTION:0:MEDIUM"]],
      ["deposit", "newAdmin", null, []],
      ["deposit", "delegate", null, []],
      ["deposit", "delegate", WALLET, []],
    ] as Array<[string, string, PublicKey | null, string[]]>)("%s with optional %s (case %#)", async (name, arg, value, expected) => {
      expect(await run(name, arg, value)).toEqual(expected);
    });
  });

  it("a settings change that keeps the admin is still a settings change", async () => {
    expect((await rate("setFees", "payer", { name: "admin", value: WALLET })).admin).toEqual(["TX_ADMIN_ACTION:0:MEDIUM"]);
  });

  describe("a role counts as kept only where the call says so", () => {
    const run = async (name: string, args: Array<{ name: string; type: unknown }>, data: Buffer[], second = "state") => {
      clearIdlCache(); // each case publishes its own IDL for the same program
      const idl = { name: "drift", version: "2.150.0", instructions: [{ name, accounts: [{ name: "payer", isMut: true, isSigner: true }, { name: second, isMut: true, isSigner: false }], args }] };
      serve(DRIFT, await withIdl(DRIFT, idl));
      const ix = new TransactionInstruction({ programId: DRIFT, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: STATE, isSigner: false, isWritable: true }], data: Buffer.concat([disc(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()), ...data]) });
      const r = await analyzeTransaction(buildTx([ix]).base64);
      expect(r.decoded.instructions[0].type).toBe(`anchor:${name}`);
      return r.risk.signals.filter((x) => x.code.startsWith("TX_ADMIN")).map((x) => `${x.code}:${x.severity}`);
    };
    const key32 = (name: string) => ({ name, type: "publicKey" });
    const optional = (name: string) => ({ name, type: { option: "publicKey" } });
    const [mine, theirs, none] = [WALLET.toBuffer(), ATTACKER.toBuffer(), Buffer.from([0])];

    it("another key beside a plain `admin` that is the wallet: the new holder is not known (HIGH)", async () => {
      expect(await run("setAdmin", [key32("admin"), key32("candidate")], [mine, theirs])).toEqual(["TX_ADMIN_CHANGE_UNKNOWN_TARGET:0:HIGH"]);
      expect(await run("setAdmin", [key32("newAdmin"), key32("market")], [mine, theirs])).toEqual([]);
      expect(await run("sync", [key32("admin"), key32("candidate")], [mine, theirs])).toEqual(["TX_ADMIN_ACTION:0:MEDIUM"]);
    });

    it("an optional new holder left empty is not the wallet keeping the role", async () => {
      for (const name of ["newAdmin", "successor"]) expect(await run("setAdmin", [key32("admin"), optional(name)], [mine, none])).toEqual(["TX_ADMIN_CHANGE_UNKNOWN_TARGET:0:HIGH"]);
    });

    it.each([["a list of keys", { vec: "publicKey" }, [Buffer.from([1, 0, 0, 0]), ATTACKER.toBuffer()]], ["32 bytes", { array: ["u8", 32] }, [ATTACKER.toBuffer()]], ["bytes", "bytes", [Buffer.from([32, 0, 0, 0]), ATTACKER.toBuffer()]], ["text", "string", [Buffer.from([44, 0, 0, 0]), Buffer.from(ATTACKER.toBase58().padEnd(44))]], ["a struct that cannot be read", { defined: "Params" }, [ATTACKER.toBuffer()]]] as Array<[string, unknown, Buffer[]]>)("%s beside a plain `admin` may name the new holder; a number cannot", async (_, type, data) => {
      expect(await run("setAdmin", [key32("admin"), { name: "extra", type }], [mine, ...data])).toEqual(["TX_ADMIN_CHANGE_UNKNOWN_TARGET:0:HIGH"]);
      expect(await run("setAdmin", [key32("admin"), { name: "delay", type: "u8" }], [mine, Buffer.from([1])])).toEqual([]);
    });

    it.each(["newAdmin", "pendingAdmin", "newGovernor", "newSuperAdmin", "pendingSuperAdmin"])("the next holder in the account %s counts", async (account) => {
      expect(await run("sync", [], [], account)).toEqual(["TX_ADMIN_AUTHORITY_TRANSFER:0:HIGH"]);
    });
  });

  it("an ordinary `owner` argument is no hand-over", async () => {
    expect((await rate("deposit", "payer", { name: "owner", value: ATTACKER })).admin).toEqual([]);
  });

  it("the evidence names the wallet's key, never a multisig vault", async () => {
    const labels = (await rate("mintTokens", "admin")).risk.evidence.map((e) => e.label).join(" ");
    expect(labels).toContain('your key is the account "admin"');
    expect(labels).not.toContain("multisig");
  });
});

describe("AUD-01 — a withdrawal or claim that pays someone else", () => {
  const MINT = key(60).toBase58();
  const [VAULT, MINE, THEIRS, POOL_PDA] = [key(61), key(62), key(63), key(64)].map((k) => k.toBase58());
  type Move = { to: string; amount: string; from?: string };
  function rated(name: string, moves: Move[], opts: { sol?: Record<string, string>; owners?: Record<string, string>; tip?: string; tokenAccountOwners?: Record<string, string>; change?: (d: DecodedTransaction, e: TransactionEffects) => void } = {}) {
    const ix = new TransactionInstruction({ programId: DRIFT, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }], data: Buffer.from([1]) });
    const d = decodeTransaction(VersionedTransaction.deserialize(buildTx([ix]).bytes));
    d.instructions[0].type = `anchor:${name}`;
    d.undecodedInstructions = [];
    d.tokenTransfers = moves.map((m) => ({ instruction: 0, cpi: true, program: "spl-token", source: m.from ?? VAULT, destination: m.to, authority: POOL_PDA, amountRaw: m.amount, mint: MINT, decimals: 6 }));
    if (opts.tip) d.solTransfers = [{ instruction: 1, from: W, to: A, lamports: opts.tip }];
    const owners: Record<string, string> = opts.owners ?? { [MINE]: W, [THEIRS]: A };
    const sol = { [W]: "-5000", ...opts.sol };
    const effects: TransactionEffects = {
      source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 1, preStateSlot: 1, preStateConsistency: { kind: "EXACT", laterSlot: null, concurrent: [] }, stale: false, blockhashValid: true, feeLamports: "5000",
      solChanges: Object.entries(sol).map(([address, deltaLamports]) => ({ address, preLamports: "1000000000", postLamports: (1_000_000_000n + BigInt(deltaLamports)).toString(), deltaLamports })),
      tokenChanges: Object.entries(owners).map(([tokenAccount, owner]) => {
        const delta = moves.reduce((sum, m) => sum + (m.to === tokenAccount ? BigInt(m.amount) : 0n) - (m.from === tokenAccount ? BigInt(m.amount) : 0n), 0n);
        return { tokenAccount, owner, mint: MINT, decimals: 6, preRaw: "10000", postRaw: (10_000n + delta).toString(), deltaRaw: delta.toString() };
      }).filter((c) => c.deltaRaw !== "0"),
      accountChanges: [], notes: [],
    };
    opts.change?.(d, effects);
    const r = evaluateTransactionRisk({ decoded: d, effects, wallet: W, effectsStatus: "COMPLETE", ...(opts.tokenAccountOwners ? { tokenAccountOwners: opts.tokenAccountOwners } : {}) });
    return { payout: r.signals.filter((s) => s.code.startsWith("TX_PAYOUT")).map((s) => `${s.code}:${s.severity}`), gate: gateFor(r.level, r.status, r.signals), risk: r };
  }

  it.each(["withdraw", "claim", "collectFees", "decreaseLiquidityV2", "closePosition"])("%s paid to another owner needs a human, and the evidence names the receiver", (name) => {
    const r = rated(name, [{ to: THEIRS, amount: "500" }]);
    expect(r.payout).toEqual(["TX_PAYOUT_NOT_TO_WALLET:0:MEDIUM"]);
    expect(r.gate).toBe("require_human_review");
    expect(r.risk.evidence.map((e) => e.observed).join(" ")).toContain(A);
  });

  it("SOL released to someone else is caught too", () => {
    expect(rated("withdraw", [], { sol: { [A]: "700000" } }).payout).toHaveLength(1);
  });

  it("a receiver whose owner cannot be read is caught when the wallet gains nothing", () => {
    expect(rated("withdraw", [{ to: THEIRS, amount: "500" }], { owners: {}, sol: { [THEIRS]: "2039280" } }).payout).toHaveLength(1);
  });

  it("a gain elsewhere in the transaction does not hide it, whatever its size", () => {
    expect(rated("withdraw", [{ to: THEIRS, amount: "500" }], { sol: { [W]: "900000000" } }).payout).toHaveLength(1);
    expect(rated("withdraw", [], { sol: { [W]: "20000", [A]: "700000000" } }).payout).toHaveLength(1);
    const unknownOwner = rated("withdraw", [{ to: THEIRS, amount: "500" }], { owners: {}, sol: { [W]: "900000000" } });
    expect(unknownOwner.payout).toHaveLength(1);
  });

  it("a payout split between the wallet and someone else is caught above a fee-like share", () => {
    const split = (theirs: string) => rated("withdraw", [{ to: MINE, amount: "900" }, { to: THEIRS, amount: theirs }]).payout;
    expect(split("99")).toEqual([]);
    expect(split("101")).toHaveLength(1);
  });

  it("an account that only passes the tokens on is not a receiver", () => {
    expect(rated("withdraw", [{ to: THEIRS, amount: "500" }, { to: MINE, amount: "500", from: THEIRS }]).payout).toEqual([]);
  });

  it("a tip the wallet pays from its own SOL is not a redirected payout", () => {
    expect(rated("claim", [], { sol: { [W]: "400000", [A]: "100000" }, tip: "100000" }).payout).toEqual([]);
  });

  describe("a gain or payment of the wallet does not hide it", () => {
    const WSOL = "So11111111111111111111111111111111111111112";
    const token = (tokenAccount: string, owner: string | null, mint: string, deltaRaw: string) => ({ tokenAccount, owner, mint, decimals: 9, preRaw: "1000000000000", postRaw: (1_000_000_000_000n + BigInt(deltaRaw)).toString(), deltaRaw });
    const send = (instruction: number, from: string, to: string, lamports: string, cpi = false) => ({ instruction, ...(cpi ? { cpi: true as const } : {}), from, to, lamports });
    const mintTo = (type: string, account: Record<string, string>) => ({ index: 0, parentIndex: 0, programId: TOKEN_PROGRAM_ID, programName: "SPL Token", type, info: { mint: MINT, amount: "500", ...account }, accounts: [] }) as unknown as DecodedTransaction["innerInstructions"][number];

    it("SOL sent through an account and back does not count as paid (net, not gross)", () => {
      const change = (d: DecodedTransaction) => (d.solTransfers = [send(1, W, VAULT, "900000000"), send(2, VAULT, W, "900000000")]);
      expect(rated("withdraw", [], { sol: { [A]: "700000000" }, change }).payout).toHaveLength(1);
      // Sent to a pool that gives it back by changing balances directly: the pool gained nothing.
      expect(rated("withdraw", [], { sol: { [A]: "700000000", [VAULT]: "-700000000" }, change: (d) => (d.solTransfers = [send(1, W, VAULT, "900000000")]) }).payout).toHaveLength(1);
    });

    it("no more than a receiver really gained counts as sent to it", () => {
      const change = (d: DecodedTransaction) => (d.solTransfers = [send(1, W, VAULT, "900000000")]);
      expect(rated("withdraw", [], { sol: { [W]: "-1005000", [VAULT]: "1000000", [A]: "90000000" }, change }).payout).toHaveLength(1);
    });

    it("SOL released into someone's token account counts beyond its rent", () => {
      const run = (lamports: string, pre = "0") =>
        rated("withdraw", [{ to: MINE, amount: "500" }], {
          sol: { [THEIRS]: lamports },
          change: (_, e) => {
            e.tokenChanges.push(token(THEIRS, A, MINT, "0"));
            e.solChanges.find((c) => c.address === THEIRS)!.preLamports = pre;
          },
        }).payout;
      expect(run("2039280")).toEqual([]);
      expect(run("700000000")).toHaveLength(1);
      expect(run("2039280", "2039280")).toHaveLength(1);
    });

    it("SOL released into someone's wrapped-SOL account is caught; a swap's wrapped-SOL transfer is not", () => {
      const change = (transfer: boolean) => (d: DecodedTransaction, e: TransactionEffects) => {
        e.tokenChanges.push(token(THEIRS, A, WSOL, "700000000"));
        if (transfer) d.tokenTransfers.push({ instruction: 1, cpi: true, program: "spl-token", source: VAULT, destination: THEIRS, authority: POOL_PDA, amountRaw: "700000000", mint: WSOL, decimals: 9 });
      };
      expect(rated("claim", [{ to: MINE, amount: "500" }], { sol: { [THEIRS]: "700000000" }, change: change(false) }).payout).toHaveLength(1);
      expect(rated("claim", [{ to: MINE, amount: "500" }], { sol: { [THEIRS]: "700000000" }, change: change(true) }).payout).toEqual([]);
    });

    it.each([["token:mintTo", "account"], ["token:mintToChecked", "account"], ["token-2022:mintTo", "destination"]])("a payout minted to someone else is caught (%s)", (type, field) => {
      const run = (to: string) => rated("claim", [], { change: (d, e) => (d.innerInstructions.push(mintTo(type, { [field]: to })), e.tokenChanges.push(token(to, to === MINE ? W : A, MINT, "500"))) }).payout;
      expect(run(THEIRS)).toHaveLength(1);
      expect(run(MINE)).toEqual([]);
      // Minted by another call of the transaction, not by the payout.
      const elsewhere = { ...mintTo(type, { [field]: THEIRS }), parentIndex: 1 };
      expect(rated("claim", [], { change: (d, e) => (d.innerInstructions.push(elsewhere), e.tokenChanges.push(token(THEIRS, A, MINT, "500"))) }).payout).toEqual([]);
    });

    it("tokens that arrive without a decoded transfer are judged per token, whatever else the wallet gains", () => {
      const other = key(65).toBase58();
      const run = (theirs: string) => rated("claim", [], { sol: { [W]: "900000000" }, change: (_, e) => e.tokenChanges.push(token(MINE, W, MINT, "900"), token(THEIRS, A, theirs, "500")) }).payout;
      expect(run(other)).toHaveLength(1);
      expect(run(MINT)).toHaveLength(1);
    });

    it("a small payment by the wallet in the same call does not switch the check off", () => {
      expect(rated("withdraw", [{ to: VAULT, from: MINE, amount: "1" }, { to: THEIRS, amount: "500" }]).payout).toHaveLength(1);
      // A receipt token handed in and nothing else of it moved: that is the wallet's own payment.
      expect(rated("withdraw", [{ to: VAULT, from: MINE, amount: "500" }]).payout).toEqual([]);
    });

    it("a payout that reaches the wallet and is sent on by the next instruction is caught; keeping most of it is not", () => {
      const run = (amount: string) =>
        rated("withdraw", [{ to: MINE, amount: "500" }], {
          change: (d, e) => {
            d.tokenTransfers.push({ instruction: 1, program: "spl-token", source: MINE, destination: THEIRS, authority: W, amountRaw: amount, mint: MINT, decimals: 6 });
            e.tokenChanges = [token(MINE, W, MINT, String(500 - Number(amount))), token(THEIRS, A, MINT, amount)];
          },
        }).payout;
      expect(run("500")).toHaveLength(1);
      expect(run("250")).toHaveLength(1);
      expect(run("249")).toEqual([]);
      expect(run("100")).toEqual([]);
      expect(rated("withdraw", [], { sol: { [W]: "-5000", [A]: "700000000" }, tip: "700000000" }).payout).toHaveLength(1);
      // The same asset from another call does not hide that the payout went on.
      const elsewhere = rated("withdraw", [{ to: MINE, amount: "500" }], {
        change: (d, e) => {
          d.tokenTransfers.push({ instruction: 1, program: "spl-token", source: MINE, destination: THEIRS, authority: W, amountRaw: "500", mint: MINT, decimals: 6 }, { instruction: 2, cpi: true, program: "spl-token", source: VAULT, destination: MINE, authority: POOL_PDA, amountRaw: "90000", mint: MINT, decimals: 6 });
          e.tokenChanges = [token(MINE, W, MINT, "90000"), token(THEIRS, A, MINT, "500")];
        },
      });
      expect(elsewhere.payout).toHaveLength(1);
      expect(rated("withdraw", [], { sol: { [W]: "8999995000", [A]: "700000000" }, change: (d) => (d.solTransfers = [send(1, W, A, "700000000"), send(2, VAULT, W, "9000000000", true)]) }).payout).toHaveLength(1);
    });

    it("wrapped SOL that comes and goes beside it does not hide a payout that is sent on", () => {
      const wsol = (instruction: number, cpi: boolean, source: string, destination: string) => ({ instruction, ...(cpi ? { cpi: true as const } : {}), program: "spl-token" as const, source, destination, authority: W, amountRaw: "9000000000", mint: WSOL, decimals: 9 });
      const run = (mints: Array<string | null>, balances: boolean) =>
        rated("withdraw", [], {
          sol: { [W]: "-5000", [A]: "700000000" },
          tokenAccountOwners: { [MINE]: W },
          change: (d, e) => {
            d.solTransfers = [send(3, W, A, "700000000")];
            d.tokenTransfers = [{ ...wsol(1, true, VAULT, MINE), mint: mints[0] }, { ...wsol(2, false, MINE, VAULT), mint: mints[1] }];
            e.tokenChanges = balances ? [token(MINE, W, WSOL, "0"), token(VAULT, POOL_PDA, WSOL, "0")] : [];
          },
        }).payout;
      expect(run([WSOL, WSOL], true)).toHaveLength(1);
      // A plain transfer names no mint: known from the balances, or from the other transfer of the same account.
      expect(run([null, null], true)).toHaveLength(1);
      expect(run([WSOL, null], false)).toHaveLength(1);
    });

    it("SOL another call gives the wallet does not make a redirected payout look like a fee", () => {
      const run = (instruction: number) => rated("withdraw", [], { sol: { [W]: "8999995000", [A]: "700000000" }, change: (d) => (d.solTransfers = [send(instruction, VAULT, W, "9000000000", true)]) }).payout;
      expect(run(1)).toHaveLength(1);
      expect(run(0)).toEqual([]);
    });

    it("rent the wallet pays for someone's new token account is not a payout", () => {
      const change = (d: DecodedTransaction, e: TransactionEffects) => {
        d.solTransfers = [send(0, W, THEIRS, "2039280", true)];
        e.tokenChanges.push(token(THEIRS, A, MINT, "0"));
        e.solChanges.find((c) => c.address === THEIRS)!.preLamports = "0";
      };
      expect(rated("claim", [], { sol: { [W]: "8000000", [THEIRS]: "2039280" }, change }).payout).toEqual([]);
    });
  });

  describe("a token account opened for the wallet and closed again in the same transaction", () => {
    const [TEMP, POOL_WSOL, SOMEONES] = [key(66), key(67), key(68)];
    const PAID = 700_000_000n;
    const cpi = (type: string, info: Record<string, string | object>) => ({ program: "spl-token", programId: TOKEN_PROGRAM_ID, parsed: { type, info } });
    const openFor = (owner: PublicKey) => createInitializeAccount3Instruction(TEMP, NATIVE_MINT, owner);
    const close = (to: PublicKey = WALLET) => createCloseAccountInstruction(TEMP, to, WALLET);
    const send = (to: PublicKey, lamports: bigint) => SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: to, lamports });

    /**
     * A withdrawal whose program pays wrapped SOL into TEMP. No balance names TEMP's owner: it exists neither before
     * nor after. `opened`: how the account is opened; `after`: what follows the withdrawal; `sol`: lamport changes.
     */
    function rate(opened: TransactionInstruction | "cpi" | null, after: TransactionInstruction[], sol: Record<string, bigint>, tokens: TransactionEffects["tokenChanges"] = [], inside: ReturnType<typeof cpi>[] = []) {
      const program = new TransactionInstruction({ programId: DRIFT, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: TEMP, isSigner: false, isWritable: true }], data: Buffer.from([1]) });
      const first = opened instanceof TransactionInstruction ? opened : new TransactionInstruction({ programId: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }], data: Buffer.from([1]) });
      const d = decodeTransaction(VersionedTransaction.deserialize(buildTx([first, program, ...after]).bytes));
      d.instructions[1].type = "anchor:withdraw";
      d.undecodedInstructions = [];
      const paid = { source: POOL_WSOL.toBase58(), destination: TEMP.toBase58(), authority: POOL_PDA, mint: NATIVE_MINT.toBase58(), tokenAmount: { amount: PAID.toString(), decimals: 9 } };
      applyInnerInstructions(d, [
        ...(opened === "cpi" ? [{ index: 0, instructions: [cpi("initializeAccount3", { account: TEMP.toBase58(), mint: NATIVE_MINT.toBase58(), owner: W })] }] : []),
        { index: 1, instructions: [cpi("transferChecked", paid), ...inside] },
      ], "SIMULATION");
      const effects: TransactionEffects = {
        source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 1, preStateSlot: 1, preStateConsistency: { kind: "EXACT", laterSlot: null, concurrent: [] }, stale: false, blockhashValid: true, feeLamports: "5000",
        solChanges: Object.entries(sol).map(([address, delta]) => ({ address, preLamports: "10000000000", postLamports: (10_000_000_000n + delta).toString(), deltaLamports: delta.toString() })),
        tokenChanges: tokens, accountChanges: [], notes: [],
      };
      const r = evaluateTransactionRisk({ decoded: d, effects, wallet: W, effectsStatus: "COMPLETE" });
      return { payout: r.signals.filter((s) => s.code.startsWith("TX_PAYOUT")).map((s) => s.code), observed: r.evidence.filter((e) => e.label.endsWith("who is paid")).map((e) => e.observed).join(" ") };
    }
    const home = { [W]: PAID - 5000n, [POOL_WSOL.toBase58()]: -PAID };
    const gone = { [W]: -5000n, [POOL_WSOL.toBase58()]: -PAID, [A]: PAID };

    it.each([
      ["initializeAccount", createInitializeAccountInstruction(TEMP, NATIVE_MINT, WALLET)],
      ["initializeAccount2", createInitializeAccount2Instruction(TEMP, NATIVE_MINT, WALLET)],
      ["initializeAccount3", openFor(WALLET)],
      ["a call of the associated token program", "cpi"],
    ] as Array<[string, TransactionInstruction | "cpi"]>)("is the wallet's: the payout is not someone else's (opened by %s)", (_, opened) => {
      expect(rate(opened, [close()], home).payout).toEqual([]);
    });

    it("is not the wallet's when nothing shows it was opened for the wallet", () => {
      expect(rate(null, [close()], home).payout).toHaveLength(1);
      expect(rate(openFor(ATTACKER), [close()], home).payout).toHaveLength(1);
      // Opened twice, once for someone else.
      expect(rate(openFor(WALLET), [close(), openFor(ATTACKER), close()], home).payout).toHaveLength(1);
    });

    it("is not the wallet's when it closes to someone else, or is never closed", () => {
      expect(rate(openFor(WALLET), [close(ATTACKER)], gone).payout).toHaveLength(1);
      expect(rate(openFor(WALLET), [close(), openFor(WALLET), close(ATTACKER)], gone).payout).toHaveLength(1);
      expect(rate(openFor(WALLET), [], home).payout).toHaveLength(1);
      // Also when a far larger gain of the wallet would make that look like a fee.
      expect(rate(openFor(WALLET), [close(ATTACKER)], { ...gone, [W]: PAID * 20n }).payout).toHaveLength(1);
    });

    it("is not the wallet's once an authority over it changes, or an instruction on it cannot be read", () => {
      for (const type of [AuthorityType.AccountOwner, AuthorityType.CloseAccount]) expect(rate(openFor(WALLET), [createSetAuthorityInstruction(TEMP, WALLET, type, ATTACKER), close()], home).payout).toHaveLength(1);
      const unread = new TransactionInstruction({ programId: new PublicKey(TOKEN_PROGRAM_ID), keys: [{ pubkey: TEMP, isSigner: false, isWritable: true }, { pubkey: ATTACKER, isSigner: false, isWritable: true }, { pubkey: WALLET, isSigner: true, isWritable: false }], data: Buffer.from([200]) });
      expect(rate(openFor(WALLET), [unread, close()], home).payout).toHaveLength(1);
      // Reading it does not depend on a delegate: the approval has its own rule.
      expect(rate(openFor(WALLET), [createApproveInstruction(TEMP, ATTACKER, WALLET, 1n), close()], home).payout).toEqual([]);
    });

    it("a balance that names another owner wins over the opening", () => {
      const owned = { tokenAccount: TEMP.toBase58(), owner: A, mint: NATIVE_MINT.toBase58(), decimals: 9, preRaw: "0", postRaw: PAID.toString(), deltaRaw: PAID.toString() };
      expect(rate(openFor(WALLET), [close()], home, [owned]).payout).toHaveLength(1);
    });

    it("a payout into it that is sent on is still caught: as SOL after the close, or as wrapped SOL before it", () => {
      const asSol = rate(openFor(WALLET), [close(), send(ATTACKER, PAID)], gone);
      expect(asSol.payout).toHaveLength(1);
      expect(asSol.observed).toContain(`${PAID} lamports sent on to ${A}`);
      const theirs = { tokenAccount: SOMEONES.toBase58(), owner: A, mint: NATIVE_MINT.toBase58(), decimals: 9, preRaw: "0", postRaw: PAID.toString(), deltaRaw: PAID.toString() };
      const wrapped = { [W]: -5000n, [POOL_WSOL.toBase58()]: -PAID, [SOMEONES.toBase58()]: PAID };
      expect(rate(openFor(WALLET), [createTransferInstruction(TEMP, SOMEONES, WALLET, PAID), close()], wrapped, [theirs]).payout).toHaveLength(1);
      // The same call passes it on to someone else.
      expect(rate(openFor(WALLET), [close()], wrapped, [theirs], [cpi("transfer", { source: TEMP.toBase58(), destination: SOMEONES.toBase58(), authority: W, amount: PAID.toString() })]).payout).toHaveLength(1);
    });
  });

  describe("rent the wallet pays for an account another call opens", () => {
    const POSITION = key(69).toBase58();
    const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
    const RENT = rentExemptMinimum(216n);
    /**
     * The withdrawal (instruction 0) also gives the wallet the rent of what it closes, as moving a liquidity position
     * does; instruction 1 opens an account with `deposit` lamports of `payer`, which ends with `gain`.
     */
    const run = (o: { deposit?: bigint; gain?: bigint; payer?: string; owner?: string; pre?: string; back?: bigint } = {}) => {
      const { deposit = RENT, gain = deposit, payer = W, owner = TOKEN_2022, pre = "0", back = 0n } = o;
      return rated("decreaseLiquidityV2", [{ to: MINE, amount: "500" }], {
        sol: { [W]: (RENT - 5000n - (payer === W ? deposit - back : 0n)).toString(), [POSITION]: gain.toString() },
        change: (d, e) => {
          applyInnerInstructions(d, [{ index: 1, instructions: [{ program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "createAccount", info: { source: payer, newAccount: POSITION, lamports: Number(deposit), space: 216, owner } } }] }], "SIMULATION");
          e.solChanges.find((c) => c.address === POSITION)!.preLamports = pre;
        },
      }).payout;
    };

    it("is not a payout, also when the program returns part of the deposit", () => {
      expect(run()).toEqual([]);
      expect(run({ deposit: RENT * 2n, gain: RENT, back: RENT })).toEqual([]);
    });

    it("counts beyond the rent, or when the wallet did not pay it", () => {
      expect(run({ deposit: RENT * 3n })).toHaveLength(1);
      expect(run({ payer: VAULT })).toHaveLength(1);
      // Only what the wallet paid is rent; the rest came from the payout.
      expect(run({ deposit: 100_000n, gain: RENT })).toHaveLength(1);
    });

    it("counts when the account was there before, or an unverified program could take it back", () => {
      expect(run({ pre: "2000000" })).toHaveLength(1);
      expect(run({ owner: UNKNOWN.toBase58() })).toHaveLength(1);
    });
  });

  describe("a payout-named call inside another call", () => {
    const [USDC, POOL_USDC, HOP_IN, HOP_OUT, WSOL_ACC] = [70, 71, 72, 73, 74].map((n) => key(n).toBase58());
    const HOP = key(75).toBase58();
    const WSOL = NATIVE_MINT.toBase58();
    type Call = { height: number | null; name?: string; type?: string; info?: Record<string, unknown> };
    const transfer = (height: number | null, source: string, destination: string, mint: string | null, amount: number): Call =>
      mint ? { height, type: "transferChecked", info: { source, destination, authority: POOL_PDA, mint, tokenAmount: { amount: String(amount), decimals: 6 } } } : { height, type: "transfer", info: { source, destination, authority: POOL_PDA, amount: String(amount) } };
    const payout = (height: number | null, name = "closeUserVolumeAccumulator"): Call => ({ height, name });

    /** One `route` call of the wallet that makes `calls`; `tokens`: [account, owner, mint, delta]. */
    function rate(calls: Call[], tokens: Array<[string, string, string, number]>, sol: Record<string, number> = {}) {
      return rated("route", [], {
        sol: Object.fromEntries(Object.entries(sol).map(([a, n]) => [a, String(n)])),
        change: (d, e) => {
          applyInnerInstructions(d, [{ index: 0, instructions: calls.map((c) => ({
            ...(c.height === null ? {} : { stackHeight: c.height }),
            ...(c.name ? { programId: DRIFT.toBase58(), accounts: [W], data: "2" } : c.type === "solTransfer" ? { program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "transfer", info: c.info } } : { program: "spl-token", programId: TOKEN_PROGRAM_ID, parsed: { type: c.type, info: c.info } }),
          })) }], "SIMULATION");
          calls.forEach((c, i) => c.name && Object.assign(d.innerInstructions[i], { type: `anchor:${c.name}`, parsed: true }));
          e.tokenChanges = tokens.map(([tokenAccount, owner, mint, n]) => ({ tokenAccount, owner, mint, decimals: 6, preRaw: "1000000", postRaw: String(1_000_000 + n), deltaRaw: String(n) }));
        },
      }).payout;
    }
    /** A two-hop swap: the wallet's MINT for HOP in one pool, HOP for USDC in the next. */
    const swap = (h: number | null) => [transfer(h, MINE, VAULT, MINT, 500), transfer(h, HOP_OUT, HOP_IN, HOP, 900), transfer(h, POOL_USDC, USDC, "usdc".padEnd(32, "1"), 300)];
    const swapped: Array<[string, string, string, number]> = [[MINE, W, MINT, -500], [VAULT, POOL_PDA, MINT, 500], [HOP_OUT, POOL_PDA, HOP, -900], [HOP_IN, A, HOP, 900], [POOL_USDC, POOL_PDA, "usdc".padEnd(32, "1"), -300], [USDC, W, "usdc".padEnd(32, "1"), 300]];

    it("does not make the rest of that call a payout: a swap that closes a small account on the way", () => {
      expect(rate([...swap(2), payout(2)], swapped)).toEqual([]);
      expect(rate([payout(2), ...swap(2)], swapped)).toEqual([]);
    });

    it("is judged when it pays someone else itself, at any depth below it", () => {
      const theirs: Array<[string, string, string, number]> = [[VAULT, POOL_PDA, MINT, -500], [THEIRS, A, MINT, 500]];
      expect(rate([payout(2, "withdraw"), transfer(3, VAULT, THEIRS, MINT, 500)], theirs)).toHaveLength(1);
      expect(rate([payout(2, "withdraw"), { height: 3, name: "settle" }, transfer(4, VAULT, THEIRS, null, 500)], theirs)).toHaveLength(1);
      // A second payout in the same call counts as well as the first.
      expect(rate([payout(2), payout(2, "withdraw"), transfer(3, VAULT, THEIRS, MINT, 500)], theirs)).toHaveLength(1);
    });

    it("is judged when the call around it passes the payout on, also as SOL", () => {
      const passed: Array<[string, string, string, number]> = [[VAULT, POOL_PDA, MINT, -500], [THEIRS, A, MINT, 500]];
      expect(rate([payout(2, "withdraw"), transfer(3, VAULT, MINE, MINT, 500), transfer(2, MINE, THEIRS, MINT, 500)], passed)).toHaveLength(1);
      const paid = transfer(3, POOL_USDC, WSOL_ACC, WSOL, 700_000_000);
      const onward: Call = { height: 2, type: "solTransfer", info: { source: VAULT, destination: A, lamports: 700_000_000 } };
      // Nothing but the transfer shows where the SOL went: the wrapped SOL the payout moved stands for it.
      expect(rate([payout(2, "withdraw"), paid, onward], [[WSOL_ACC, W, WSOL, 0]])).toHaveLength(1);
    });

    it("the whole call is judged when the calls cannot be placed in a tree", () => {
      expect(rate([...swap(null), payout(null)], swapped)).toHaveLength(1);
    });
  });

  it.each([
    ["withdraw", [{ to: "MINE", amount: "500" }], {}],
    ["claim", [{ to: "MINE", amount: "500" }, { to: "THEIRS", amount: "5" }], {}],
    ["collectFees", [], {}],
    ["withdraw", [], { sol: { [WALLET.toBase58()]: "900000" } }],
    ["deposit", [{ to: "THEIRS", amount: "500" }], {}],
  ] as Array<[string, Move[], { sol?: Record<string, string> }]>)("%s: paid to the wallet, nothing to pay, or no payout call: no signal (case %#)", (name, moves, opts) => {
    expect(rated(name, moves.map((m) => ({ ...m, to: m.to === "MINE" ? MINE : THEIRS })), opts).payout).toEqual([]);
  });
});

describe("SOL-002 — rent deposits into accounts an unverified program owns", () => {
  const POOL = key(78);
  function rated(owner: string, space: bigint) {
    const ix = new TransactionInstruction({ programId: UNKNOWN, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: POOL, isSigner: false, isWritable: true }], data: Buffer.from([1]) });
    const d = decodeTransaction(VersionedTransaction.deserialize(buildTx([ix]).bytes));
    const lamports = rentExemptMinimum(space);
    applyInnerInstructions(d, [{ index: 0, instructions: [{ program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "createAccount", info: { source: W, newAccount: POOL.toBase58(), lamports: Number(lamports), space: Number(space), owner } } }] }], "SIMULATION");
    const pre = 100_000_000_000n;
    const fee = 5_000n;
    const effects: TransactionEffects = {
      source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 1, preStateSlot: 1, preStateConsistency: { kind: "EXACT", laterSlot: null, concurrent: [] }, stale: false, blockhashValid: true, feeLamports: fee.toString(),
      solChanges: [{ address: W, preLamports: pre.toString(), postLamports: (pre - fee - lamports).toString(), deltaLamports: (-(fee + lamports)).toString() }],
      tokenChanges: [], accountChanges: [], notes: [],
    };
    return evaluateTransactionRisk({ decoded: d, effects, wallet: W, effectsStatus: "COMPLETE" });
  }

  it("~73 SOL into a 10 MiB account the unverified program owns: unexpected outflow (HIGH, block), not rent (was LOW)", () => {
    const r = rated(UNKNOWN.toBase58(), 10n * 1024n * 1024n);
    expect(r.signals.map((s) => s.code)).toContain("TX_UNEXPECTED_SOL_OUTFLOW");
    expect(r.signals.map((s) => s.code)).not.toContain("TX_RENT_DEPOSIT");
    expect(r.level).toBe("HIGH");
    expect(gateFor(r.level, r.status)).toBe("block");
  });

  it("a System-owned account with data counts as unexplained too (only a caller's PDA can be one)", () => {
    expect(rated(SYSTEM_PROGRAM_ID, 1_000n).signals.map((s) => s.code)).toContain("TX_UNEXPECTED_SOL_OUTFLOW");
  });

  it("rent for a token account (owned by SPL Token) stays an explained, LOW rent deposit", () => {
    const r = rated(TOKEN_PROGRAM_ID, 165n);
    expect(r.signals.map((s) => `${s.code}:${s.severity}`)).toContain("TX_RENT_DEPOSIT:LOW");
    expect(r.signals.map((s) => s.code)).not.toContain("TX_UNEXPECTED_SOL_OUTFLOW");
  });

  it("an account owned by an identified program (Associated Token Account) also stays rent", () => {
    expect(rated(ASSOCIATED_TOKEN_PROGRAM_ID, 165n).signals.map((s) => s.code)).toContain("TX_RENT_DEPOSIT");
  });
});
