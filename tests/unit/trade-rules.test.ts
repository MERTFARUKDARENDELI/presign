import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import type { PerpOrder, PredictionOrder } from "@/lib/trade/types";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";
import prediction from "../fixtures/jupiter-prediction-2026-12-02.json";

// Real data only: executed mainnet transactions (rated through the executed-transaction path, as an analysis of their
// signature would be) and unsigned orders Jupiter's APIs built for a public address. Variants are edits of those.

type Meta = Parameters<typeof effectsFromMeta>[1];
type Inner = Parameters<typeof applyInnerInstructions>[1];
const STRANGER = new PublicKey(Buffer.alloc(32, 9)).toBase58();
const toTx = (b64: string) => VersionedTransaction.deserialize(Buffer.from(b64, "base64"));

interface Case {
  decoded: DecodedTransaction;
  effects: TransactionEffects;
  owners: Record<string, string>;
  wallet: string;
}

function executed(kind: string): Case {
  const f = [...perps.transactions, ...prediction.transactions].find((t) => t.kind === kind);
  if (!f) throw new Error(`no fixture ${kind}`);
  const decoded = decodeTransaction(toTx(f.transaction), { loadedAddresses: f.meta.loadedAddresses });
  applyInnerInstructions(decoded, (f.meta as unknown as { innerInstructions: Inner }).innerInstructions, "EXECUTED");
  const { effects, tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Meta, f.slot);
  return { decoded, effects, owners: tokenAccountOwners, wallet: decoded.feePayer! };
}

const rate = (c: Case) => evaluateTransactionRisk({ decoded: c.decoded, effects: c.effects, wallet: c.wallet, tokenAccountOwners: c.owners, effectsStatus: "COMPLETE" });
const codes = (c: Case) => rate(c).signals.map((s) => `${s.code.split(":")[0]}:${s.severity}`).sort();
const gate = (c: Case) => {
  const r = rate(c);
  return gateFor(r.level, r.status, r.signals);
};
/** Decoder-only view (no simulation): the order rules, which need no effects. */
const orderSignals = (d: DecodedTransaction, wallet: string, owners: Record<string, string> = {}) =>
  evaluateTransactionRisk({ decoded: d, effects: null, wallet, tokenAccountOwners: owners, effectsStatus: "COMPLETE" }).signals.filter((s) => /^(PERP|PM|TRADE)_/.test(s.code));
const apiPerps = (k: keyof typeof perps.api) => decodeTransaction(toTx(perps.api[k].response.serializedTxBase64), { loadedAddresses: perps.api[k].loadedAddresses });
const apiPrediction = () => decodeTransaction(toTx(prediction.unsignedOrder.response.transaction), { loadedAddresses: prediction.unsignedOrder.loadedAddresses });
const perpOrder = (d: DecodedTransaction) => d.trades?.find((t): t is PerpOrder => t.kind === "perp-order") as PerpOrder;
const predictionOrder = (d: DecodedTransaction) => d.trades?.find((t): t is PredictionOrder => t.kind === "prediction-order") as PredictionOrder;

describe("honest orders executed on mainnet, from the owner's side", () => {
  it.each(["create_order2:buy:yes", "create_order2:buy:no"])("%s: the deposit is the order's, not an unexplained outflow (was HIGH)", (kind) => {
    const c = executed(kind);
    expect(codes(c)).toEqual(["TRADE_DEPOSIT:LOW"]);
    expect(rate(c)).toMatchObject({ level: "LOW", status: "COMPLETE" });
    expect(gate(c)).toBe("no_known_risk");
  });

  it("a short funded with SOL through a pre-swap: wrapping and depositing the SOL is the order's", () => {
    const c = executed("setTokenLedger+instantIncreasePositionPreSwap+instantIncreasePosition");
    expect(codes(c)).toEqual(["TRADE_DEPOSIT:LOW"]);
    expect(rate(c).signals[0]).toMatchObject({ code: "TRADE_DEPOSIT:SOL", description: expect.stringContaining("10 SOL") });
  });

  it("a limit order that puts in most of the wallet's USDC: MEDIUM for that, never an unexpected outflow (was HIGH)", () => {
    expect(codes(executed("instantCreateLimitOrder"))).toEqual(["TRADE_MOST_OF_BALANCE:MEDIUM"]);
  });

  it("30 SOL into a long, most of the wallet's SOL: MEDIUM, not a drain (was CRITICAL)", () => {
    const c = executed("createIncreasePositionMarketRequest");
    expect(codes(c)).toEqual(["TRADE_MOST_OF_BALANCE:MEDIUM"]);
    const s = rate(c).signals[0];
    expect(s.code).toBe("TRADE_MOST_OF_BALANCE:SOL");
    // The order's request accounts' rent is reported with it, not as a separate deposit.
    expect(rate(c).evidence.filter((e) => s.evidenceIds.includes(e.id)).map((e) => e.label)).toContain("Rent for the order's own accounts");
  });

  it("a 6 SOL long at 20x or more: the leverage is the finding", () => {
    const c = executed("instantIncreasePosition");
    expect(codes(c)).toEqual(["PERP_HIGH_LEVERAGE:MEDIUM", "TRADE_DEPOSIT:LOW"]);
  });

  it("a close at any price is reported, as LOW", () => {
    expect(codes(executed("createDecreasePositionMarketRequest"))).toEqual(["PERP_NO_PRICE_LIMIT:LOW", "TX_RENT_DEPOSIT:LOW"]);
  });

  it.each(["instantDecreasePosition2", "instantUpdateLimitOrder", "closePositionRequest3", "claim_payout2", "close_position"])("%s: nothing to report", (kind) => {
    expect(codes(executed(kind))).toEqual([]);
  });
});

describe("the order does not explain away an outflow it does not account for exactly", () => {
  const buy = () => {
    const c = executed("create_order2:buy:yes");
    const transfer = c.decoded.tokenTransfers.find((t) => t.cpi && t.authority === c.wallet)!;
    const change = c.effects.tokenChanges.find((t) => t.tokenAccount === transfer.source)!;
    return { c, transfer, change };
  };
  const takeMore = (change: { preRaw: string; postRaw: string; deltaRaw: string }, extra: bigint) => {
    change.postRaw = (BigInt(change.postRaw) - extra).toString();
    change.deltaRaw = (BigInt(change.deltaRaw) - extra).toString();
  };

  it("the program takes more than the order states", () => {
    const { c, transfer, change } = buy();
    transfer.amountRaw = (BigInt(transfer.amountRaw) + 1n).toString();
    takeMore(change, 1n);
    // No deposit is accounted for, so the order's account rent is reported on its own again too.
    expect(codes(c)).toEqual(["TX_RENT_DEPOSIT:LOW", "TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH"]);
  });

  it("the deposit goes to an account the order instruction does not name", () => {
    const { c, transfer } = buy();
    transfer.destination = STRANGER;
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
  });

  it("the order belongs to another owner", () => {
    const { c } = buy();
    predictionOrder(c.decoded).owner = STRANGER;
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
  });

  it("a program placed the order (CPI)", () => {
    const { c } = buy();
    predictionOrder(c.decoded).cpi = true;
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
  });

  it("a second transfer leaves from the wallet in the same instruction", () => {
    const { c, transfer, change } = buy();
    c.decoded.tokenTransfers.push({ ...transfer, destination: STRANGER, amountRaw: "1000000" });
    takeMore(change, 1_000_000n);
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
    expect(codes(c).some((x) => x.startsWith("TRADE_"))).toBe(false);
  });

  it("the deposit matches, but more of the same token leaves with no transfer to show for it", () => {
    const { c, change } = buy();
    takeMore(change, 1_000_000n);
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
    expect(codes(c).some((x) => x.startsWith("TRADE_"))).toBe(false);
  });

  it("the deposit matches, and another program call moves more of the same token", () => {
    const { c, transfer, change } = buy();
    c.decoded.tokenTransfers.push({ ...transfer, instruction: 1, destination: STRANGER, amountRaw: "1000000" });
    takeMore(change, 1_000_000n);
    expect(codes(c)).toContain("TX_UNEXPECTED_TOKEN_OUTFLOW:HIGH");
    expect(codes(c).some((x) => x.startsWith("TRADE_"))).toBe(false);
  });

  it("a visible transfer of the same token rides along with the order", () => {
    const { c, transfer, change } = buy();
    c.decoded.tokenTransfers.push({ ...transfer, cpi: false, instruction: 0, destination: STRANGER, amountRaw: "1000000" });
    takeMore(change, 1_000_000n);
    expect(codes(c).some((x) => x.startsWith("TRADE_"))).toBe(false);
    expect(rate(c).level).toBe("HIGH");
  });

  it("an unlimited approval hidden in an honest order is still CRITICAL", () => {
    const { c, transfer } = buy();
    c.decoded.approvals.push({ instruction: 2, account: transfer.source, delegate: STRANGER, owner: c.wallet, amountRaw: "18446744073709551615", unlimited: true });
    expect(rate(c).level).toBe("CRITICAL");
    expect(gate(c)).toBe("block");
  });

  it("SOL wrapped for an order that takes less than was wrapped is rated as a SOL outflow again", () => {
    const c = executed("createIncreasePositionMarketRequest");
    const wrap = c.decoded.solTransfers.find((t) => !t.cpi && t.from === c.wallet)!;
    wrap.lamports = (BigInt(wrap.lamports) + 1n).toString();
    const s = codes(c);
    expect(s.some((x) => x.startsWith("TRADE_"))).toBe(false);
    expect(s).toContain("TX_SOL_DRAIN:CRITICAL");
  });
});

describe("rules on the order itself", () => {
  it.each([
    ["long100-usdc", ["PERP_HIGH_LEVERAGE:HIGH"]],
    ["long50-sol", ["PERP_HIGH_LEVERAGE:MEDIUM"]],
    ["increase", []],
    ["short5-btc", []],
    ["limit-eth", []],
  ] as const)("%s, built by Jupiter's Perps API", (k, expected) => {
    const d = apiPerps(k);
    expect(orderSignals(d, perps.wallet).map((s) => `${s.code.split(":")[0]}:${s.severity}`)).toEqual(expected);
  });

  it("the 100x long says how small a move liquidates it and cites the floor", () => {
    const d = apiPerps("long100-usdc");
    const r = evaluateTransactionRisk({ decoded: d, effects: null, wallet: perps.wallet, effectsStatus: "COMPLETE" });
    const s = r.signals.find((x) => x.code.startsWith("PERP_HIGH_LEVERAGE"))!;
    expect(s.description).toMatch(/92\.9x leverage or more: a price move of about 1\.0% against it/);
    expect(r.evidence.find((e) => e.id === s.evidenceIds[0])).toMatchObject({ source: "TRANSACTION_DECODER", observed: expect.stringContaining("at least 92.9x") });
    expect(gateFor(r.level, r.status, r.signals)).toBe("block");
  });

  it("leverage just under a threshold does not fire it", () => {
    const d = apiPerps("long100-usdc");
    perpOrder(d).leverageAtLeast = "19.9";
    expect(orderSignals(d, perps.wallet)).toEqual([]);
    perpOrder(d).leverageAtLeast = "49.9";
    expect(orderSignals(d, perps.wallet).map((s) => s.severity)).toEqual(["MEDIUM"]);
  });

  it("an order owned by another wallet is not rated as the signer's", () => {
    expect(orderSignals(apiPerps("long100-usdc"), STRANGER)).toEqual([]);
  });

  it("an increase with no price limit is MEDIUM; a decrease with none is LOW; a bounded one is nothing", () => {
    const d = apiPerps("short5-btc");
    perpOrder(d).priceLimitUnbounded = true;
    expect(orderSignals(d, perps.wallet).map((s) => `${s.code.split(":")[0]}:${s.severity}`)).toEqual(["PERP_NO_PRICE_LIMIT:MEDIUM"]);
    perpOrder(d).action = "DECREASE";
    expect(orderSignals(d, perps.wallet).map((s) => s.severity)).toEqual(["LOW"]);
    perpOrder(d).priceLimitUnbounded = false;
    expect(orderSignals(d, perps.wallet)).toEqual([]);
  });

  it("proceeds to an account that is not the owner's: HIGH, unless that account is known to be the wallet's", () => {
    const c = executed("instantDecreasePosition2");
    const o = perpOrder(c.decoded);
    expect(o.receivingAccountIsOwnerAta).toBe(true);
    o.receivingAccountIsOwnerAta = false;
    o.receivingAccount = STRANGER;
    expect(orderSignals(c.decoded, c.wallet).map((s) => `${s.code.split(":")[0]}:${s.severity}`)).toEqual(["PERP_PAYOUT_NOT_OWNER:HIGH"]);
    expect(orderSignals(c.decoded, c.wallet, { [STRANGER]: c.wallet })).toEqual([]);
  });

  it("prediction: the API's own order raises nothing", () => {
    expect(orderSignals(apiPrediction(), prediction.unsignedOrder.request.ownerPubkey)).toEqual([]);
  });

  it.each([
    [199, []],
    [200, ["PM_HIGH_INTEGRATOR_FEE:MEDIUM"]],
    [999, ["PM_HIGH_INTEGRATOR_FEE:MEDIUM"]],
    [1000, ["PM_HIGH_INTEGRATOR_FEE:HIGH"]],
  ] as const)("prediction integrator fee of %i bps", (bps, expected) => {
    const d = apiPrediction();
    Object.assign(predictionOrder(d), { integrator: STRANGER, integratorFeeBps: bps });
    expect(orderSignals(d, prediction.unsignedOrder.request.ownerPubkey).map((s) => `${s.code.split(":")[0]}:${s.severity}`)).toEqual(expected);
  });

  it("a prediction buy whose limit is $1 or more per contract has no useful limit; $0.999999 does", () => {
    const d = apiPrediction();
    const o = predictionOrder(d);
    o.priceLimitMicroUsd = "1000000";
    expect(orderSignals(d, o.owner!).map((s) => s.code.split(":")[0])).toEqual(["PM_NO_PRICE_LIMIT"]);
    o.priceLimitMicroUsd = "999999";
    expect(orderSignals(d, o.owner!)).toEqual([]);
  });

  it("a prediction buy that deposits at least its maximum payout cannot make money", () => {
    const d = apiPrediction();
    const o = predictionOrder(d);
    expect(o.maxPayoutMicroUsd).not.toBeNull();
    o.depositAmountRaw = o.maxPayoutMicroUsd!;
    expect(orderSignals(d, o.owner!).map((s) => `${s.code.split(":")[0]}:${s.severity}`)).toEqual(["PM_COST_EXCEEDS_PAYOUT:HIGH"]);
    o.depositAmountRaw = (BigInt(o.maxPayoutMicroUsd!) - 1n).toString();
    expect(orderSignals(d, o.owner!)).toEqual([]);
    // Settlement in a token Presign cannot value at $1: no comparison is claimed.
    o.depositAmountRaw = o.maxPayoutMicroUsd!;
    o.settlementMint = STRANGER;
    expect(orderSignals(d, o.owner!)).toEqual([]);
  });

  it("every trade signal carries evidence that exists, and no evidence holds a bigint", () => {
    const d = apiPerps("long100-usdc");
    const r = evaluateTransactionRisk({ decoded: d, effects: null, wallet: perps.wallet, effectsStatus: "COMPLETE" });
    for (const s of r.signals) for (const id of s.evidenceIds) expect(r.evidence.some((e) => e.id === id)).toBe(true);
    expect(() => JSON.stringify(r)).not.toThrow();
  });
});
