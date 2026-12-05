import { createHash } from "node:crypto";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor, needsHumanReview } from "@/lib/agent/gate";
import { policySchema } from "@/lib/policy/schema";
import { evaluateTrading, tradeCoverage } from "@/lib/policy/trading";
import { RULE_CATALOG } from "@/lib/security/catalog";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { tradingVenueRead } from "@/lib/solana/constants";
import { decodeDFlow, DFLOW_LIMITS, DFLOW_PROGRAM_ID, dflowEventAuthority, WORLD_PREDICTION_PROGRAM_ID } from "@/lib/trade/dflow";
import pinned from "@/lib/trade/dflow-idl.json";
import { summarizeTrades } from "@/lib/trade/summary";
import type { DFlowSwap } from "@/lib/trade/types";
import { decodeTransaction } from "@/lib/transaction/decoder";
import type { DecodedTransaction } from "@/lib/transaction/types";
import fixture from "../fixtures/dflow-2026-12-05.json";
import { ATTACKER, buildTx, key, WALLET } from "../helpers/fixtures";

// DFlow's order router (lib/trade/dflow.ts). Layouts come from the program's on-chain Anchor IDL, pinned in
// lib/trade/dflow-idl.json; behaviour on real data comes from transactions executed on mainnet
// (tests/fixtures/dflow-2026-12-05.json, fetched read-only: four World prediction-market trades, four spot swaps).
// Instructions built here change one thing at a time.

const W = WALLET.toBase58();
const DFLOW = new PublicKey(DFLOW_PROGRAM_ID);
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = new PublicKey("11111111111111111111111111111111");
const CASH = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";
const OUTCOME_MINT = key(40);
const DEST_ACCOUNT = key(41);

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const u16 = (v: number) => Buffer.from([v & 0xff, v >> 8]);
const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
};
const u64 = (v: bigint | number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
};
const toTx = (b64: string) => VersionedTransaction.deserialize(Buffer.from(b64, "base64"));

// ---------------------------------------------------------------------------------------------------------------
// Builders: actions and swaps as the pinned IDL lays them out (Action is a Borsh enum; tags are variant positions)
// ---------------------------------------------------------------------------------------------------------------

const ACTION = { TransferFee: 35, RecordId: 37, IncludeAccount: 45, SetMinimumLegPrices: 49, SetSponsor: 50, World: 57, InitAtaIdempotent: 60 } as const;
const act = {
  recordId: () => Buffer.concat([Buffer.from([ACTION.RecordId]), Buffer.alloc(76, 7)]),
  includeAccount: () => Buffer.from([ACTION.IncludeAccount]),
  initAta: () => Buffer.from([ACTION.InitAtaIdempotent]),
  transferFee: (amount: number) => Buffer.concat([Buffer.from([ACTION.TransferFee]), u64(amount)]),
  legPrices: () => Buffer.concat([Buffer.from([ACTION.SetMinimumLegPrices]), u32(1), u64(1_000_000), Buffer.from([6])]),
  /** WorldPredictionMarketSwap with one JanusFi candidate. */
  world: (amount: number) => Buffer.concat([Buffer.from([ACTION.World]), u32(1), Buffer.from([1, 1]), u64(amount), Buffer.from([209]), u16(100), u16(10)]),
};
interface SwapOpts {
  actions?: Buffer[];
  quoted?: bigint;
  slippageBps?: number;
  feeBps?: number;
  name?: "swap" | "swap_with_destination" | "swap_with_destination_native" | "swap2";
}
function swapData(o: SwapOpts = {}): Buffer {
  const actions = o.actions ?? [act.recordId(), act.includeAccount(), act.world(10_005_246)];
  const name = o.name ?? "swap_with_destination";
  return Buffer.concat([disc(name), u32(actions.length), ...actions, u64(o.quoted ?? 13_425_311n), u16(o.slippageBps ?? 800), u16(o.feeBps ?? 0), ...(name === "swap2" ? [Buffer.from([50])] : [])]);
}
const meta = (pubkey: PublicKey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
function swapIx(o: SwapOpts & { user?: PublicKey; destAuthority?: PublicKey; data?: Buffer } = {}): TransactionInstruction {
  const name = o.name ?? "swap_with_destination";
  const head = [meta(TOKEN), meta(ATA), meta(SYSTEM), meta(o.user ?? WALLET, true)];
  const tail = [meta(new PublicKey(dflowEventAuthority())), meta(DFLOW)];
  const middle =
    name === "swap_with_destination" ? [meta(DEST_ACCOUNT, false, true), meta(o.destAuthority ?? WALLET), meta(OUTCOME_MINT)] : name === "swap_with_destination_native" ? [meta(o.destAuthority ?? WALLET, false, true)] : [];
  return new TransactionInstruction({ programId: DFLOW, keys: [...head, ...middle, ...tail], data: o.data ?? swapData(o) });
}
const decode = (...ixs: TransactionInstruction[]) => decodeTransaction(toTx(buildTx(ixs).base64));
const swapOf = (d: DecodedTransaction) => d.trades?.find((t): t is DFlowSwap => t.kind === "dflow-swap");
const risk = (d: DecodedTransaction, wallet = W, owners: Record<string, string> = {}) => evaluateTransactionRisk({ decoded: d, effects: null, wallet, effectsStatus: "COMPLETE", tokenAccountOwners: owners });
const signal = (d: DecodedTransaction, code: string, wallet = W, owners: Record<string, string> = {}) => risk(d, wallet, owners).signals.find((s) => s.code.startsWith(code));

// ---------------------------------------------------------------------------------------------------------------
// Mainnet transactions
// ---------------------------------------------------------------------------------------------------------------

type Fx = (typeof fixture.transactions)[keyof typeof fixture.transactions];
const TX = fixture.transactions as Record<string, Fx>;
const sig = (prefix: string) => Object.keys(TX).find((s) => s.startsWith(prefix))!;
const executed = (prefix: string) => {
  const t = TX[sig(prefix)];
  return { t, d: decodeTransaction(toTx(t.transactionBase64), { loadedAddresses: t.loadedAddresses }) };
};
const balanceDelta = (t: Fx, mint: string) => BigInt((t.signerTokenBalances.post as Record<string, string>)[mint] ?? "0") - BigInt((t.signerTokenBalances.pre as Record<string, string>)[mint] ?? "0");

describe("DFlow's pinned IDL", () => {
  it("every discriminator is sha256(\"global:<name>\")[..8], and the pin names its source", () => {
    for (const ix of pinned.instructions) expect(Buffer.from(ix.discriminator).toString("hex"), ix.name).toBe(disc(ix.name).toString("hex"));
    expect(pinned.instructions).toHaveLength(15);
    expect(pinned.source).toMatchObject({ program: DFLOW_PROGRAM_ID, name: "swap_orchestrator", version: "0.1.0", readAt: "2026-12-05" });
    expect(pinned.source.idlSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("every type a swap reaches is pinned (all 90 actions)", () => {
    const names = new Set(pinned.types.map((t) => t.name));
    const action = pinned.types.find((t) => t.name === "Action")!.type as { variants: unknown[] };
    expect(action.variants).toHaveLength(90);
    const refs = JSON.stringify(pinned).match(/"defined":\{"name":"([^"]+)"/g) ?? [];
    for (const r of refs) expect(names.has(r.slice(19, -1)), r).toBe(true);
  });
});

describe("DFlow on mainnet transactions", () => {
  it("every router instruction in every fixture is read, with no bytes left over", () => {
    let n = 0;
    for (const prefix of Object.keys(TX).map((s) => s.slice(0, 8))) {
      const { d } = executed(prefix);
      for (const ix of d.instructions.filter((i) => i.programId === DFLOW_PROGRAM_ID)) {
        n++;
        expect(ix.parsed, `${prefix} ${ix.type}`).toBe(true);
        expect(ix.info.trailingBytes, prefix).toBeUndefined();
      }
      expect(swapOf(d), prefix).toBeDefined();
    }
    expect(n).toBe(10);
  });

  it("a World purchase: the amount it states is exactly the CASH that left the signer", () => {
    const { t, d } = executed("tdr5rCUS");
    const s = swapOf(d)!;
    expect(s).toMatchObject({
      instructionName: "swap_with_destination",
      owner: t.signer,
      destination: "token-account",
      destinationAuthority: "2dEnHeEEqdA4EY5B7xXikVKCXraCMyxMsmJm1q6zbtZD",
      destinationMint: "AJzwXXt4Ffz9ba3g4992zzVh1KWJRGigcKNzawh1ZKw7",
      quotedOutRaw: "13425311",
      slippageBps: 800,
      minOutRaw: "12351286",
      platformFeeBps: 0,
      actions: ["RecordId", "InitAtaIdempotent", "IncludeAccount", "WorldPredictionMarketSwap"],
      prediction: { market: "world", amountInRaw: "10005246", candidates: ["JanusFi"] },
    });
    expect(-balanceDelta(t, CASH)).toBe(10_005_246n);
  });

  it("a World sale: the same action, the shares in and CASH out to another account", () => {
    const { t, d } = executed("5qmW2EKh");
    const s = swapOf(d)!;
    expect(s.destinationMint).toBe(CASH);
    expect(s.prediction).toMatchObject({ market: "world", amountInRaw: "79785379" });
    expect(-balanceDelta(t, "2UbVT3GRjKmZFnPp5RmaonjtJ4vXp1N6ZxznxzS7935b")).toBe(79_785_379n); // every share sold
    expect(balanceDelta(t, CASH)).toBe(0n); // the CASH went to the destination's owner, not the signer
    expect(summarizeTrades(d.trades)[0].title).toBe("Trade on a World prediction market (paid out in CASH)");
  });

  it("a World purchase through a plain swap: what arrived is at least the minimum the swap states", () => {
    const { t, d } = executed("38jDbBoP");
    const s = swapOf(d)!;
    expect(s).toMatchObject({ instructionName: "swap", destination: "user", minOutRaw: "1163718", prediction: { market: "world", amountInRaw: "995953" } });
    expect(balanceDelta(t, "8yZhS8QaHpepGCPuFGPBP8MgsnCLGxjmKza9p2d5usL5")).toBeGreaterThanOrEqual(BigInt(s.minOutRaw));
  });

  it("spot swaps: platform fee, fee transfers, wide slippage and per-leg minimums", () => {
    expect(swapOf(executed("4NFY1ya2").d)).toMatchObject({ platformFeeBps: 50, slippageBps: 50, prediction: null, legMinimums: true });
    expect(swapOf(executed("2wRVTMGD").d)).toMatchObject({ instructionName: "swap2", positiveSlippageFeeLimitPct: expect.any(Number), feeTransfersRaw: ["14796919"], slippageBps: 500 });
    expect(swapOf(executed("EHHG7XiM").d)).toMatchObject({ feeTransfersRaw: ["2000000"] });
    // A sponsored swap: the token authority is not the fee payer.
    const { t, d } = executed("Nm4hM6i3");
    expect(swapOf(d)).toMatchObject({ owner: "CzfUoXQSzkYF3AXwpGSQw1SdK38obqvxiMqm9ziEkk98", slippageBps: 4500, minOutRaw: "217240650069" });
    expect(swapOf(d)!.owner).not.toBe(t.signer);
  });

  it("rated for the signer: the World purchase pays out elsewhere and needs a human", () => {
    const { t, d } = executed("tdr5rCUS");
    const r = risk(d, t.signer);
    const codes = r.signals.map((s) => s.code);
    expect(codes).toContain("DFLOW_OUTPUT_TO_OTHER:2");
    expect(codes).toContain("TRADE_VENUE_UNVERIFIED");
    expect(codes.some((c) => c.startsWith("DFLOW_HIGH_SLIPPAGE"))).toBe(false); // 8% is under 10%
    expect(gateFor(r.level, r.status, r.signals)).toBe("require_human_review");
  });

  it("rated for its owner: the sponsored 45% slippage swap is MEDIUM and names the per-leg minimums", () => {
    const { d } = executed("Nm4hM6i3");
    const s = signal(d, "DFLOW_HIGH_SLIPPAGE", "CzfUoXQSzkYF3AXwpGSQw1SdK38obqvxiMqm9ziEkk98");
    expect(s?.severity).toBe("MEDIUM");
    expect(s?.description).toMatch(/45% less than quoted.*minimum prices for its individual legs/);
  });

  it("near miss: a tight swap to the owner raises only the unverified-venue LOW, which still stops automation", () => {
    const { t, d } = executed("4NFY1ya2");
    const r = risk(d, t.signer);
    expect(r.signals.filter((s) => s.code.startsWith("DFLOW_"))).toEqual([]);
    expect(r.signals.map((s) => s.code)).toContain("TRADE_VENUE_UNVERIFIED");
    expect(needsHumanReview("TRADE_VENUE_UNVERIFIED")).toBe(true);
    expect(gateFor(r.level, r.status, r.signals)).toBe("require_human_review");
  });
});

describe("DFlow rules", () => {
  it("slippage: MEDIUM from 10%, none below", () => {
    expect(signal(decode(swapIx({ slippageBps: 1000 })), "DFLOW_HIGH_SLIPPAGE")?.severity).toBe("MEDIUM");
    expect(signal(decode(swapIx({ slippageBps: 999 })), "DFLOW_HIGH_SLIPPAGE")).toBeUndefined();
  });

  it("100% slippage accepts nothing as output: HIGH, MEDIUM when the route bounds its legs", () => {
    const any = decode(swapIx({ slippageBps: 10_000 }));
    expect(swapOf(any)!.minOutRaw).toBe("0");
    expect(signal(any, "DFLOW_HIGH_SLIPPAGE")).toMatchObject({ severity: "HIGH", title: "Swap accepts any output, even nothing" });
    expect(signal(decode(swapIx({ slippageBps: 65_535 })), "DFLOW_HIGH_SLIPPAGE")?.severity).toBe("HIGH");
    const legs = decode(swapIx({ slippageBps: 10_000, actions: [act.legPrices(), act.world(1)] }));
    expect(signal(legs, "DFLOW_HIGH_SLIPPAGE")?.severity).toBe("MEDIUM");
  });

  it("platform fee: MEDIUM from 2%, HIGH from 10%", () => {
    expect(signal(decode(swapIx({ feeBps: 199 })), "DFLOW_HIGH_PLATFORM_FEE")).toBeUndefined();
    expect(signal(decode(swapIx({ feeBps: 200 })), "DFLOW_HIGH_PLATFORM_FEE")?.severity).toBe("MEDIUM");
    expect(signal(decode(swapIx({ feeBps: 1000 })), "DFLOW_HIGH_PLATFORM_FEE")?.severity).toBe("HIGH");
  });

  it("output to another wallet: token account or native SOL", () => {
    expect(signal(decode(swapIx({ destAuthority: ATTACKER })), "DFLOW_OUTPUT_TO_OTHER")?.severity).toBe("MEDIUM");
    expect(signal(decode(swapIx({ name: "swap_with_destination_native", destAuthority: ATTACKER })), "DFLOW_OUTPUT_TO_OTHER")?.severity).toBe("MEDIUM");
  });

  it("near miss: output to the wallet itself, or to a token account known to be the wallet's, is not flagged", () => {
    expect(signal(decode(swapIx({ destAuthority: WALLET })), "DFLOW_OUTPUT_TO_OTHER")).toBeUndefined();
    expect(signal(decode(swapIx({ name: "swap_with_destination_native", destAuthority: WALLET })), "DFLOW_OUTPUT_TO_OTHER")).toBeUndefined();
    expect(signal(decode(swapIx({ name: "swap" })), "DFLOW_OUTPUT_TO_OTHER")).toBeUndefined();
    expect(signal(decode(swapIx({ destAuthority: ATTACKER })), "DFLOW_OUTPUT_TO_OTHER", W, { [DEST_ACCOUNT.toBase58()]: W })).toBeUndefined();
  });

  it("a swap another key signs for is not rated as the wallet's", () => {
    const d = decode(swapIx({ user: ATTACKER, slippageBps: 10_000, feeBps: 5000, destAuthority: key(77) }));
    expect(risk(d).signals.filter((s) => s.code.startsWith("DFLOW_"))).toEqual([]);
  });

  it("every DFlow rule is in the catalog", () => {
    for (const code of ["DFLOW_HIGH_SLIPPAGE", "DFLOW_HIGH_PLATFORM_FEE", "DFLOW_OUTPUT_TO_OTHER"]) expect(RULE_CATALOG.some((r) => r.code === code), code).toBe(true);
  });
});

describe("DFlow decoding fails closed", () => {
  const enc = (b: Uint8Array) => new PublicKey(b).toBase58();
  const accounts = [TOKEN, ATA, SYSTEM, WALLET, DEST_ACCOUNT, WALLET, OUTCOME_MINT].map((k) => k.toBase58());

  it("an action the pinned IDL does not list leaves the swap unread, and the venue not decoded", () => {
    const data = swapData({ actions: [Buffer.from([90])] });
    expect(decodeDFlow(data, accounts, enc)).toMatchObject({ type: "dflow:swap_with_destination", parsed: false, swap: null });
    const d = decode(swapIx({ data }));
    expect(swapOf(d)).toBeUndefined();
    expect(risk(d).signals.map((s) => s.code)).toContain("TRADE_VENUE_NOT_DECODED");
    expect(risk(d).signals.map((s) => s.code)).not.toContain("TRADE_VENUE_UNVERIFIED");
  });

  it("short data, a list over the bound and an impossible length are refused", () => {
    const full = swapData();
    expect(decodeDFlow(full.subarray(0, full.length - 1), accounts, enc)?.parsed).toBe(false);
    const many = swapData({ actions: Array.from({ length: DFLOW_LIMITS.maxActions + 1 }, act.includeAccount) });
    expect(decodeDFlow(many, accounts, enc)?.parsed).toBe(false);
    const huge = Buffer.concat([disc("swap"), u32(0xffffffff)]);
    expect(decodeDFlow(huge, accounts, enc)?.parsed).toBe(false);
    // Exactly at the bound is read.
    const max = swapData({ actions: Array.from({ length: DFLOW_LIMITS.maxActions }, act.includeAccount) });
    expect(decodeDFlow(max, accounts, enc)?.parsed).toBe(true);
    // The bound holds for lists inside an action too (per-leg minimum prices), not only for the action list.
    const legs = (n: number) => Buffer.concat([Buffer.from([ACTION.SetMinimumLegPrices]), u32(n), ...Array.from({ length: n }, () => Buffer.concat([u64(1), Buffer.from([6])]))]);
    expect(decodeDFlow(swapData({ actions: [legs(DFLOW_LIMITS.maxVec)] }), accounts, enc)?.parsed).toBe(true);
    expect(decodeDFlow(swapData({ actions: [legs(DFLOW_LIMITS.maxVec + 1)] }), accounts, enc)?.parsed).toBe(false);
  });

  it("two prediction actions in one swap are not read as one bet", () => {
    expect(decodeDFlow(swapData({ actions: [act.world(1), act.world(2)] }), accounts, enc)?.parsed).toBe(false);
  });

  it("bytes after the arguments are reported, not hidden", () => {
    const d = decodeDFlow(Buffer.concat([swapData(), Buffer.from([1, 2, 3])]), accounts, enc);
    expect(d).toMatchObject({ parsed: true, info: { trailingBytes: "3" } });
  });

  it("an unknown discriminator is not named", () => {
    expect(decodeDFlow(Buffer.concat([Buffer.alloc(8, 9), u64(1)]), accounts, enc)).toBeNull();
  });

  it("an event log counts only with DFlow's own event authority", () => {
    const ev = Buffer.concat([Buffer.from("e445a52e51cb9a1d", "hex"), Buffer.alloc(16, 1)]);
    expect(decodeDFlow(ev, [dflowEventAuthority()], enc)).toMatchObject({ type: "dflow:event", parsed: true, swap: null });
    expect(decodeDFlow(ev, [W], enc)).toBeNull();
  });

  it("tradingVenueRead (rules, explanation and report): read only when every call to the venue is", () => {
    const read = decode(swapIx({ slippageBps: 50 }));
    const calls = () => [...read.instructions, ...read.innerInstructions];
    expect(tradingVenueRead(DFLOW_PROGRAM_ID, calls())).toBe(true);
    const unread = decode(swapIx({ slippageBps: 50 }), swapIx({ data: swapData({ actions: [Buffer.from([90])] }) }));
    expect(tradingVenueRead(DFLOW_PROGRAM_ID, [...unread.instructions, ...unread.innerInstructions])).toBe(false);
    read.instructions.find((i) => i.programId === DFLOW_PROGRAM_ID)!.info._decodedBy = "on-chain Anchor IDL";
    expect(tradingVenueRead(DFLOW_PROGRAM_ID, calls())).toBe(false);
  });

  it("a call only DFlow's on-chain IDL named does not count as read", () => {
    const d = decode(swapIx({ slippageBps: 50 }));
    expect(risk(d).signals.map((s) => s.code)).toContain("TRADE_VENUE_UNVERIFIED");
    const ix = d.instructions.find((i) => i.programId === DFLOW_PROGRAM_ID)!;
    ix.info._decodedBy = "on-chain Anchor IDL"; // what lib/anchor/source.ts sets on a call it decodes for display
    const codes = risk(d).signals.map((s) => s.code);
    expect(codes).toContain("TRADE_VENUE_NOT_DECODED");
    expect(codes).not.toContain("TRADE_VENUE_UNVERIFIED");
  });
});

describe("DFlow in the trading policy and the order summary", () => {
  const P = (trading: Record<string, unknown>) => policySchema.parse({ version: 1, name: "Agent", trading }).trading!;

  it("a World trade is not an allowed venue, and its stake and price limits are unverifiable, never met", () => {
    const d = decode(swapIx());
    const checks = evaluateTrading(P({ venues: ["jupiter-prediction"], maxStakeUsd: "100", requirePriceLimit: true }), d.trades ?? [], tradeCoverage(d), null);
    const by = Object.fromEntries(checks.map((c) => [c.rule, c.status]));
    expect(by).toEqual({ tradingVenues: "violation", tradingMaxStakeUsd: "unverifiable", tradingRequirePriceLimit: "unverifiable" });
  });

  it("a platform fee above the policy's front-end fee limit breaks it; at the limit it does not", () => {
    const over = decode(swapIx({ name: "swap", feeBps: 50 }));
    expect(evaluateTrading(P({ maxIntegratorFeeBps: 49 }), over.trades ?? [], [], null)[0].status).toBe("violation");
    expect(evaluateTrading(P({ maxIntegratorFeeBps: 50 }), over.trades ?? [], [], null)[0].status).not.toBe("violation");
  });

  it("the summary shows the least output and flags output paid to someone else", () => {
    const [item] = summarizeTrades(decode(swapIx({ destAuthority: ATTACKER, slippageBps: 1000 })).trades);
    expect(item).toMatchObject({ venue: "DFlow", title: "Trade on a World prediction market" });
    expect(item.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Least output accepted", value: expect.stringMatching(/^12082779 raw units of .* \(10% slippage\)$/), attention: true }),
        expect.objectContaining({ label: "Output goes to", attention: true }),
      ]),
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Commit security review of the DFlow decoder (2026-12-05): each finding, its fix, and a near miss
// ---------------------------------------------------------------------------------------------------------------

describe("DFlow security review (2026-12-05)", () => {
  const P = (trading: Record<string, unknown>) => policySchema.parse({ version: 1, name: "Agent", trading }).trading!;
  const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
  const WORLD = new PublicKey(WORLD_PREDICTION_PROGRAM_ID);
  const wsolAta = (owner: PublicKey) => getAssociatedTokenAddressSync(WSOL, owner, true, TOKEN);
  /** OpenPredictionsOrder (Kalshi): nonce, order_outcome, quoted_out_amount, slippage_bps, fee vault, fee scale. */
  const kalshi = (quoted: number, slippageBps: number) => Buffer.concat([Buffer.from([43]), u64(1), Buffer.from([1]), u64(quoted), u16(slippageBps), Buffer.alloc(32, 3), u16(0)]);
  const helper = (name: string, keys: ReturnType<typeof meta>[], args: Buffer = Buffer.alloc(0)) => new TransactionInstruction({ programId: DFLOW, keys, data: Buffer.concat([disc(name), args]) });
  const wrapSol = (from: PublicKey, account: PublicKey) => helper("wrap_sol", [meta(from, true, true), meta(account, false, true), meta(WSOL), meta(TOKEN), meta(ATA), meta(SYSTEM)], u64(1_000_000));
  const unwrapSol = (owner: PublicKey, account: PublicKey) => helper("unwrap_sol", [meta(owner, true, true), meta(account, false, true), meta(TOKEN)]);
  const transferSol = (from: PublicKey, to: PublicKey) => helper("transfer_sol", [meta(from, true, true), meta(to, false, true), meta(SYSTEM)], u64(5_000_000_000));
  const status = (trading: Record<string, unknown>, d: DecodedTransaction) => evaluateTrading(P(trading), d.trades ?? [], tradeCoverage(d), null)[0].status;

  it("1. an unread DFlow call, or any call to World's program, is a gap in the trading policy's coverage", () => {
    expect(tradeCoverage(decode(swapIx({ slippageBps: 50 })))).toEqual([]);
    expect(tradeCoverage(decode(swapIx({ data: swapData({ actions: [Buffer.from([90])] }) })))).toEqual([expect.stringMatching(/calls DFlow, but Presign could not decode it/)]);
    const world = decode(swapIx({ slippageBps: 50 }), new TransactionInstruction({ programId: WORLD, keys: [meta(WALLET, true, true)], data: Buffer.alloc(9, 1) }));
    expect(tradeCoverage(world)).toEqual(expect.arrayContaining([expect.stringMatching(/calls World prediction market, but Presign could not decode it/)]));
    expect(status({ maxIntegratorFeeBps: 100 }, world)).toBe("unverifiable");
  });

  it("2. a price limit is required of every DFlow swap: no bound breaks it, any other bound is unverifiable; stake is unverifiable", () => {
    const spot = (slippageBps: number, actions = [act.recordId()]) => decode(swapIx({ name: "swap", slippageBps, actions }));
    expect(status({ requirePriceLimit: true }, spot(10_000))).toBe("violation");
    expect(status({ requirePriceLimit: true }, spot(10_000, [act.legPrices()]))).toBe("unverifiable");
    expect(status({ requirePriceLimit: true }, spot(50))).toBe("unverifiable");
    expect(status({ maxStakeUsd: "10" }, spot(50))).toBe("unverifiable");
    // A Kalshi order with no bound of its own breaks the rule even when the swap around it is tight.
    expect(status({ requirePriceLimit: true }, spot(50, [kalshi(1_000_000, 10_000)]))).toBe("violation");
  });

  it("3. the output's owner is the one the simulation reports, not the authority the instruction names", () => {
    const d = decode(swapIx({ destAuthority: WALLET }));
    const owners = { [DEST_ACCOUNT.toBase58()]: ATTACKER.toBase58() };
    expect(signal(d, "DFLOW_OUTPUT_TO_OTHER")).toBeUndefined(); // no reported owner: the named authority is used
    const r = risk(d, W, owners);
    const s = r.signals.find((x) => x.code.startsWith("DFLOW_OUTPUT_TO_OTHER"));
    expect(s?.severity).toBe("MEDIUM");
    expect(r.evidence.find((e) => s!.evidenceIds.includes(e.id))?.observed).toMatch(new RegExp(`owned by ${ATTACKER.toBase58()} \\(the owner the simulation`));
    // Near miss: the reported owner is the wallet.
    expect(signal(d, "DFLOW_OUTPUT_TO_OTHER", W, { [DEST_ACCOUNT.toBase58()]: W })).toBeUndefined();
  });

  it("4. fixed fee transfers make the front-end fee limit unverifiable; a swap with neither fee is not applicable", () => {
    const withFee = decode(swapIx({ name: "swap", feeBps: 0, actions: [act.transferFee(5_000)] }));
    expect(swapOf(withFee)!.feeTransfersRaw).toEqual(["5000"]);
    expect(status({ maxIntegratorFeeBps: 100 }, withFee)).toBe("unverifiable");
    expect(status({ maxIntegratorFeeBps: 100 }, decode(swapIx({ name: "swap", feeBps: 0, actions: [act.recordId()] })))).toBe("not-applicable");
  });

  it("5. a Kalshi order's own slippage is rated, not only the swap's", () => {
    const any = decode(swapIx({ name: "swap", slippageBps: 50, actions: [kalshi(1_000_000, 10_000)] }));
    expect(swapOf(any)!.prediction).toMatchObject({ market: "kalshi", slippageBps: 10_000 });
    expect(signal(any, "DFLOW_HIGH_SLIPPAGE")).toMatchObject({ severity: "HIGH", description: expect.stringMatching(/on its Kalshi order/) });
    expect(signal(decode(swapIx({ name: "swap", slippageBps: 50, actions: [kalshi(1_000_000, 2_000)] })), "DFLOW_HIGH_SLIPPAGE")?.severity).toBe("MEDIUM");
    expect(signal(decode(swapIx({ name: "swap", slippageBps: 50, actions: [kalshi(1_000_000, 500)] })), "DFLOW_HIGH_SLIPPAGE")).toBeUndefined();
  });

  it("6. only swaps, events and wrapping the signer's own SOL count as read; other helpers are named, not read", () => {
    const own = decode(wrapSol(WALLET, wsolAta(WALLET)), unwrapSol(WALLET, wsolAta(WALLET)));
    expect(own.instructions.map((i) => [i.type, i.parsed])).toEqual([["dflow:wrap_sol", true], ["dflow:unwrap_sol", true]]);
    const other = decode(wrapSol(WALLET, wsolAta(ATTACKER)), unwrapSol(WALLET, wsolAta(ATTACKER)), transferSol(WALLET, ATTACKER));
    expect(other.instructions.map((i) => [i.type, i.parsed])).toEqual([["dflow:wrap_sol", false], ["dflow:unwrap_sol", false], ["dflow:transfer_sol", false]]);
    expect(other.instructions[2].info.lamports).toBe("5000000000"); // the argument is still shown
    const d = decode(swapIx({ slippageBps: 50 }), transferSol(WALLET, ATTACKER));
    expect(tradingVenueRead(DFLOW_PROGRAM_ID, [...d.instructions, ...d.innerInstructions])).toBe(false);
    expect(risk(d).signals.map((s) => s.code)).toContain("TRADE_VENUE_NOT_DECODED");
    expect(tradeCoverage(d)).toEqual([expect.stringMatching(/Instruction #1 calls DFlow/)]);
  });
});
