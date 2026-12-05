import { VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { RULE_CATALOG } from "@/lib/security/catalog";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { DFLOW_PROGRAM_ID } from "@/lib/trade/dflow";
import type { DFlowSwap } from "@/lib/trade/types";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import fixture from "../fixtures/dflow-world-executed-2026-12-05.json";
import { ATTACKER, key } from "../helpers/fixtures";

// A World prediction-market trade through DFlow's router (lib/security/rules/dflow-flows.ts): the token the wallet puts
// in leaves inside the router call, in exactly the amount its World action states. The router is not a verified build,
// so the general rule used to rate that outflow HIGH (TX_UNEXPECTED_TOKEN_OUTFLOW). Behaviour on real data comes from
// the four World trades executed on mainnet (tests/fixtures/dflow-world-executed-2026-12-05.json, fetched read-only,
// with their recorded inner instructions); each near miss changes one thing in a real trade.

type Meta = Parameters<typeof effectsFromMeta>[1];
type Inner = Parameters<typeof applyInnerInstructions>[1];
type Kind = "buy-pays-other" | "buy-pays-other-2" | "sell-pays-other" | "buy-with-sol-to-self";
const CASH = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";
const SHARES_SOLD = "2UbVT3GRjKmZFnPp5RmaonjtJ4vXp1N6ZxznxzS7935b";

interface Trade {
  decoded: DecodedTransaction;
  effects: TransactionEffects;
  owners: Record<string, string>;
  wallet: string;
  swap: DFlowSwap;
}

/** Decoded, its recorded calls applied and its effects read from its meta, as the analysis of a signature does it. */
function trade(kind: Kind, source: "EXECUTED" | "SIMULATION" = "EXECUTED"): Trade {
  const f = fixture.transactions.find((t) => t.kind === kind)!;
  const decoded = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(f.transaction, "base64")), { loadedAddresses: f.meta.loadedAddresses, verifiedPrecompiles: true });
  applyInnerInstructions(decoded, f.meta.innerInstructions as unknown as Inner, source);
  const { effects, tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Meta, f.slot);
  // The pre-sign path: the same calls and balances, reported by a simulation instead of the executed record.
  const eff: TransactionEffects = source === "SIMULATION" ? { ...effects, source: "SIMULATION", preStateConsistency: { kind: "EXACT", laterSlot: null, concurrent: [] } } : effects;
  const swap = decoded.trades!.find((t): t is DFlowSwap => t.kind === "dflow-swap")!;
  return { decoded, effects: eff, owners: tokenAccountOwners, wallet: decoded.accounts.find((a) => a.signer)!.address!, swap };
}
const rate = (t: Trade, effectsStatus: "COMPLETE" | "PARTIAL" = "COMPLETE") => evaluateTransactionRisk({ decoded: t.decoded, effects: t.effects, wallet: t.wallet, effectsStatus, tokenAccountOwners: t.owners });
const find = (t: Trade, prefix: string) => rate(t).signals.find((s) => s.code.startsWith(prefix));
const walletTransfers = (t: Trade, mint: string) => t.decoded.tokenTransfers.filter((x) => x.cpi && x.authority === t.wallet && (x.mint === mint || x.mint === null) && t.effects.tokenChanges.some((c) => c.tokenAccount === x.source && c.mint === mint));
/** Back to HIGH: the general rule rates the outflow, the World rule does not. */
const unexplained = (t: Trade, mint = CASH, effectsStatus: "COMPLETE" | "PARTIAL" = "COMPLETE") => {
  const r = rate(t, effectsStatus);
  expect(r.signals.find((s) => s.code === `DFLOW_WORLD_ORDER_INPUT:${mint}`)).toBeUndefined();
  expect(r.signals.find((s) => s.code === `TX_UNEXPECTED_TOKEN_OUTFLOW:${mint}`)?.severity).toBe("HIGH");
  expect(gateFor(r.level, r.status, r.signals)).toBe("block");
};

describe("World trades through DFlow, executed on mainnet", () => {
  it("a buy paid out to another wallet: the CASH it states is what leaves, rated MEDIUM, and a human still decides", () => {
    const t = trade("buy-pays-other");
    expect(walletTransfers(t, CASH).reduce((s, x) => s + BigInt(x.amountRaw), 0n)).toBe(10_005_246n);
    const r = rate(t);
    const s = r.signals.find((x) => x.code === `DFLOW_WORLD_ORDER_INPUT:${CASH}`);
    expect(s?.severity).toBe("MEDIUM");
    expect(r.signals.some((x) => x.code.startsWith("TX_UNEXPECTED_TOKEN_OUTFLOW"))).toBe(false);
    // What else the request does is still said: the payout goes elsewhere, the router is unverified.
    expect(r.signals.map((x) => x.code)).toEqual(expect.arrayContaining(["DFLOW_OUTPUT_TO_OTHER:2", "TRADE_VENUE_UNVERIFIED"]));
    expect(r.level).toBe("MEDIUM");
    expect(gateFor(r.level, r.status, r.signals)).toBe("require_human_review");
    const evidence = r.evidence.filter((e) => s!.evidenceIds.includes(e.id));
    expect(evidence.map((e) => e.source)).toEqual(["ONCHAIN_RPC", "ONCHAIN_RPC"]);
    expect(evidence[1].observed).toMatch(/^10\.005246 stated by the call's World action and moved by 4 transfers inside it/);
  });

  it("the other buy and the sale: same pattern, same rating (the sale spends the shares)", () => {
    const other = rate(trade("buy-pays-other-2"));
    expect(other.signals.find((s) => s.code === `DFLOW_WORLD_ORDER_INPUT:${CASH}`)?.severity).toBe("MEDIUM");
    expect(other.level).toBe("MEDIUM");
    expect(gateFor(other.level, other.status, other.signals)).toBe("require_human_review");
    const sale = trade("sell-pays-other");
    const r = rate(sale);
    expect(r.signals.find((s) => s.code === `DFLOW_WORLD_ORDER_INPUT:${SHARES_SOLD}`)?.severity).toBe("MEDIUM");
    expect(r.level).toBe("MEDIUM");
    expect(gateFor(r.level, r.status, r.signals)).toBe("require_human_review");
  });

  it("the buy paid with SOL to the signer stays HIGH: World hands the new share account's close authority to a third party", () => {
    const r = rate(trade("buy-with-sol-to-self"));
    expect(r.signals.some((s) => s.code.startsWith("DFLOW_WORLD_ORDER_INPUT"))).toBe(false);
    expect(r.signals.filter((s) => s.severity === "HIGH").map((s) => s.code)).toEqual(["TX_CLOSE_AUTHORITY_CHANGE", "TX_UNEXPECTED_SOL_OUTFLOW"]);
    expect(gateFor(r.level, r.status, r.signals)).toBe("block");
  });

  it("the pre-sign path: the same calls reported by a simulation give the same rating, with simulation evidence", () => {
    const t = trade("buy-pays-other", "SIMULATION");
    expect(t.decoded.innerInstructionsSource).toBe("SIMULATION");
    const r = rate(t);
    const s = r.signals.find((x) => x.code === `DFLOW_WORLD_ORDER_INPUT:${CASH}`)!;
    expect(s.severity).toBe("MEDIUM");
    expect(r.evidence.filter((e) => s.evidenceIds.includes(e.id)).map((e) => e.source)).toEqual(["SIMULATION", "SIMULATION"]);
  });

  it("the rule is in the catalog", () => {
    expect(RULE_CATALOG.find((r) => r.code === "DFLOW_WORLD_ORDER_INPUT")?.severity).toBe("MEDIUM");
  });
});

describe("near misses: one change to a real World trade and the HIGH stands", () => {
  it("the stated amount is one unit more, or one unit less, than what leaves", () => {
    for (const d of [1n, -1n]) {
      const t = trade("buy-pays-other");
      const p = t.swap.prediction as { amountInRaw: string };
      p.amountInRaw = (BigInt(p.amountInRaw) + d).toString();
      unexplained(t);
    }
  });

  it("the transfers move one unit less than the wallet loses and the call states", () => {
    const t = trade("buy-pays-other");
    const x = walletTransfers(t, CASH)[0];
    x.amountRaw = (BigInt(x.amountRaw) - 1n).toString();
    unexplained(t);
  });

  it("the wallet loses one unit less than the transfers move and the call states (some comes back)", () => {
    const t = trade("buy-pays-other");
    const acct = t.effects.tokenChanges.find((c) => c.owner === t.wallet && c.mint === CASH)!;
    acct.postRaw = (BigInt(acct.postRaw) + 1n).toString();
    acct.deltaRaw = (BigInt(acct.postRaw) - BigInt(acct.preRaw)).toString();
    unexplained(t);
  });

  it("one of the transfers is made by another instruction", () => {
    const t = trade("buy-pays-other");
    walletTransfers(t, CASH)[0].instruction = 3;
    unexplained(t);
  });

  it("one of the transfers comes from an account that is not the wallet's account of this token", () => {
    const t = trade("buy-pays-other");
    const x = walletTransfers(t, CASH)[0];
    const other = key(90).toBase58();
    t.effects.tokenChanges.push({ tokenAccount: other, owner: ATTACKER.toBase58(), mint: CASH, decimals: 6, preRaw: x.amountRaw, postRaw: "0", deltaRaw: `-${x.amountRaw}` });
    x.source = other;
    unexplained(t);
  });

  it("a second token leaves the wallet in the same transaction", () => {
    const t = trade("buy-pays-other");
    t.effects.tokenChanges.push({ tokenAccount: key(91).toBase58(), owner: t.wallet, mint: key(92).toBase58(), decimals: 6, preRaw: "5", postRaw: "0", deltaRaw: "-5" });
    unexplained(t);
  });

  it("the route has another swap leg before the World one", () => {
    const t = trade("buy-pays-other");
    t.swap.actions.splice(t.swap.actions.indexOf("WorldPredictionMarketSwap"), 0, "WhirlpoolsSwapV2");
    unexplained(t);
  });

  it("the route has two World legs", () => {
    const t = trade("buy-pays-other");
    t.swap.actions.push("WorldPredictionMarketSwap");
    unexplained(t);
  });

  it("the swap is made by a program call, or for another owner", () => {
    const a = trade("buy-pays-other");
    a.swap.cpi = true;
    unexplained(a);
    const b = trade("buy-pays-other");
    b.swap.owner = ATTACKER.toBase58();
    unexplained(b);
  });

  it("the transaction carries a second DFlow swap", () => {
    const t = trade("buy-pays-other");
    t.decoded.trades!.push({ ...t.swap, instruction: 4 });
    unexplained(t);
  });

  it("the router call was named only from the program's on-chain IDL, or not read at all", () => {
    const a = trade("buy-pays-other");
    a.decoded.instructions[a.swap.instruction].info._decodedBy = "on-chain Anchor IDL";
    unexplained(a);
    const b = trade("buy-pays-other");
    b.decoded.instructions[b.swap.instruction].parsed = false;
    unexplained(b);
  });

  it("the call is not DFlow's router", () => {
    const t = trade("buy-pays-other");
    t.decoded.instructions[t.swap.instruction].programId = key(93).toBase58();
    expect(t.decoded.instructions[t.swap.instruction].programId).not.toBe(DFLOW_PROGRAM_ID);
    unexplained(t);
  });

  it("the wallet does not sign the router call", () => {
    const t = trade("buy-pays-other");
    const ix = t.decoded.instructions[t.swap.instruction];
    ix.accounts = ix.accounts.map((a) => (a.address === t.wallet ? { ...a, signer: false } : a));
    unexplained(t);
  });

  it("other transactions changed the wallet's CASH while this one was simulated", () => {
    const t = trade("buy-pays-other", "SIMULATION");
    const acct = t.effects.tokenChanges.find((c) => c.owner === t.wallet && c.mint === CASH)!;
    t.effects.preStateConsistency = { kind: "BRACKETED", laterSlot: 1, concurrent: [{ address: acct.tokenAccount, lamports: { pre: "0", later: "0", post: "0" }, token: { mint: CASH, owner: t.wallet, decimals: 6, pre: acct.preRaw, later: (BigInt(acct.preRaw) + 1n).toString(), post: acct.postRaw } }] };
    const r = rate(t);
    expect(r.signals.some((s) => s.code.startsWith("DFLOW_WORLD_ORDER_INPUT"))).toBe(false);
  });

  // "No other token leaves" is read from the effects: on incomplete or outdated ones an untracked account could hide one.
  it("the simulation could not read every account (effects PARTIAL)", () => {
    unexplained(trade("buy-pays-other", "SIMULATION"), CASH, "PARTIAL");
  });

  it("the simulation result is stale", () => {
    const t = trade("buy-pays-other", "SIMULATION");
    t.effects.stale = true;
    unexplained(t);
  });

  it("the pre-state used for the diff could not be confirmed", () => {
    const t = trade("buy-pays-other", "SIMULATION");
    t.effects.preStateConsistency = { kind: "UNVERIFIED", laterSlot: null, concurrent: [] };
    unexplained(t);
  });
});
