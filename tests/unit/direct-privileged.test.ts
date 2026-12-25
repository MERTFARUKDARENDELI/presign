import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { PublicKey, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { clearIdlCache, idlAddress } from "@/lib/anchor/source";
import { evaluateTransactionRisk, rentExemptMinimum } from "@/lib/security/rules/transaction";
import { rpcCall } from "@/lib/solana/client";
import { ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/solana/constants";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import type { TransactionEffects } from "@/lib/transaction/types";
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
  function rated(name: string, moves: Move[], opts: { sol?: Record<string, string>; owners?: Record<string, string>; tip?: string } = {}) {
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
      tokenChanges: moves.filter((m) => owners[m.to]).map((m) => ({ tokenAccount: m.to, owner: owners[m.to], mint: MINT, decimals: 6, preRaw: "0", postRaw: m.amount, deltaRaw: m.amount })),
      accountChanges: [], notes: [],
    };
    const r = evaluateTransactionRisk({ decoded: d, effects, wallet: W, effectsStatus: "COMPLETE" });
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
