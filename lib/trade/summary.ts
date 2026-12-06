import { formatRawAmount } from "@/lib/token/amount";
import { dflowAmount } from "./dflow";
import { JLP_ASSETS_BY_MINT } from "./jupiter-perps";
import { judgePriceLimit, percentOf } from "./price-limit";
import type { DFlowSwap, PerpOrder, PhoenixIntent, PredictionOrder, PriceReference, TradeIntent } from "./types";

/**
 * Trade Guard's order summary for the review card and the transaction report: what each decoded order asks for, in
 * the words a trader checks before signing. Facts only, read from the instruction bytes (and, for a perps limit, the
 * market price the analysis compared it with). It rates nothing: the risk rules and the policy do, and their signals
 * stay the verdict. A fact that cannot be read says so instead of being left out or guessed.
 */

export interface TradeFact {
  label: string;
  value: string;
  /**
   * The fact itself is a problem a signer should not miss (an order that fills at any price, proceeds paid to an
   * account that is not the owner's). Shown with a text marker, never by color alone.
   */
  attention?: true;
}

export interface TradeSummaryItem {
  /** Stable React key: venue, instruction and position among that instruction's orders. */
  key: string;
  venue: "Jupiter Perps" | "Jupiter Prediction" | "Phoenix Perps" | "DFlow";
  /** "Open or add to: SOL long", "Buy YES contracts (market order)". */
  title: string;
  /** Top-level instruction (for a CPI, the one that made the call). */
  instruction: number;
  /** Placed by a program through a call, not by the transaction itself. */
  viaProgram: boolean;
  facts: TradeFact[];
}

const usd = (micro: string | bigint) => `$${formatRawAmount(micro, 6)}`;
const short = (a: string | null) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "unknown");
const utc = (ms: number) => { const iso = new Date(ms).toISOString(); return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`; };

/** "1.5 SOL" for an asset the JLP pool lists; raw units and the mint otherwise (never a guessed number of decimals). */
export function assetAmount(mint: string | null, raw: string): string {
  const a = mint ? JLP_ASSETS_BY_MINT[mint] : undefined;
  if (a) return `${formatRawAmount(raw, a.decimals)} ${a.asset}`;
  return `${raw} raw units of ${mint ?? "an unresolved mint"}`;
}

function perpTitle(o: PerpOrder): string {
  const what = `${o.market ?? "unknown market"} ${o.side?.toLowerCase() ?? "position"}`;
  switch (o.action) {
    case "INCREASE": return `Open or add to: ${what}`;
    case "DECREASE": return o.entirePosition ? `Close: ${what}` : `Reduce: ${what}`;
    case "LIMIT_ORDER": return `Limit order to open: ${what}`;
    case "TAKE_PROFIT_STOP_LOSS": return `Take-profit / stop-loss: ${what}`;
    case "UPDATE_LIMIT_ORDER": return `Change a limit order: ${what}`;
    case "UPDATE_TPSL": return `Change a take-profit / stop-loss: ${what}`;
    case "UPDATE_DECREASE_REQUEST": return `Change a pending close: ${what}`;
  }
}

function referenceSource(ref: PriceReference): string {
  return ref.source === "pyth-lazer"
    ? `signed by Pyth in this transaction (instruction #${ref.instruction}), published ${utc(ref.publishedAtMs)}`
    : `Jupiter's oracle account ${short(ref.account)}, updated ${utc(ref.publishedAtMs)}, read at analysis`;
}

function perpFacts(o: PerpOrder, orderTimeMs: number | null): TradeFact[] {
  const facts: TradeFact[] = [];
  if (o.sizeUsdMicro !== null) facts.push({ label: "Size", value: o.entirePosition && BigInt(o.sizeUsdMicro) === 0n ? "The whole position" : usd(o.sizeUsdMicro) });
  if (o.input) facts.push({ label: "You put in", value: assetAmount(o.input.mint, o.input.amountRaw) });
  if (o.collateralUsdDeltaMicro !== null && BigInt(o.collateralUsdDeltaMicro) > 0n) facts.push({ label: "Collateral taken out", value: usd(o.collateralUsdDeltaMicro) });
  if (o.leverageAtLeast !== null) facts.push({ label: "Leverage", value: `at least ${o.leverageAtLeast}x${o.leverageBasis ? ` (${o.leverageBasis})` : ""}` });
  if (o.action === "INCREASE" || o.action === "DECREASE") {
    if (o.priceLimitUnbounded === true) facts.push({ label: "Worst price accepted", value: "Any price: the order sets no limit", attention: true });
    else if (o.priceLimitMicroUsd === null) facts.push({ label: "Worst price accepted", value: "Could not be read from the order" });
    else facts.push({ label: "Worst price accepted", value: usd(o.priceLimitMicroUsd) });
    // The same judgement as the risk rule and the policy (judgePriceLimit, with the analysis's order time): a gap is
    // shown only against a price current for the order. A price too old, or one whose order time is unknown, is shown
    // as not compared, so an old signed price cannot make a limit look reasonable (security review, 2026-12-03).
    const ref = o.priceReference;
    const j = judgePriceLimit(o, orderTimeMs);
    if (ref && (j.kind === "within" || j.kind === "beyond")) {
      const gap = j.worseBps;
      facts.push({ label: "Market price", value: `${usd(ref.priceMicroUsd)} (${referenceSource(ref)}); ${gap > 0n ? `the limit lets it fill up to ${percentOf(gap)} worse` : gap < 0n ? `the limit is ${percentOf(-gap)} better than this price, so the order may not fill` : "the limit equals this price"}` });
    } else if (ref && j.kind === "no-reference") {
      facts.push({ label: "Market price", value: `${usd(ref.priceMicroUsd)} (${referenceSource(ref)}), not compared with the limit: ${j.why}`, attention: true });
    } else if (j.kind === "no-reference") {
      facts.push({ label: "Market price", value: "None to compare with: the transaction carries no price signed by Pyth, and no current price was read from Jupiter's oracle account" });
    }
  }
  if (o.triggerPriceMicroUsd !== null) {
    const dir = o.triggerAboveThreshold === null ? "at" : o.triggerAboveThreshold ? "at or above" : "at or below";
    facts.push({ label: "Trigger", value: `when the price is ${dir} ${usd(o.triggerPriceMicroUsd)}` });
  }
  if (o.receivingAccount) {
    const whose = o.receivingAccountIsOwnerAta === true ? "the owner's own token account" : o.receivingAccountIsOwnerAta === false ? "NOT the owner's own token account" : "not checked against the owner";
    facts.push({ label: "Pays out to", value: `${short(o.receivingAccount)} (${whose})`, ...(o.receivingAccountIsOwnerAta === false ? { attention: true as const } : {}) });
  }
  facts.push({ label: "Owner", value: short(o.owner) });
  return facts;
}

function predictionFacts(o: PredictionOrder): TradeFact[] {
  const facts: TradeFact[] = [];
  facts.push({ label: "Market", value: `${o.marketId} (as the order states it; not checked against Jupiter's market list)` });
  facts.push({ label: "Contracts", value: o.contractUnit === "micro" ? formatRawAmount(o.contractsRaw, 6) : `${o.contractsRaw} (unit not verified for this instruction)` });
  if (o.action === "BUY") {
    const limit = BigInt(o.priceLimitMicroUsd);
    facts.push({ label: "Highest price per contract", value: `${usd(limit)}${limit >= 1_000_000n ? ": at least the $1 a winning contract pays" : ""}`, ...(limit >= 1_000_000n ? { attention: true as const } : {}) });
  } else {
    facts.push({ label: "Price field", value: `${usd(o.priceLimitMicroUsd)} (its meaning for a sell is not documented)` });
  }
  if (BigInt(o.depositAmountRaw) > 0n) facts.push({ label: "You put in", value: assetAmount(o.settlementMint, o.depositAmountRaw) });
  if (o.maxPayoutMicroUsd !== null) facts.push({ label: "Most it can pay out", value: usd(o.maxPayoutMicroUsd) });
  if (o.integratorFeeBps !== null) facts.push({ label: "Front-end fee", value: `${(o.integratorFeeBps / 100).toString()}% to ${short(o.integrator)}` });
  facts.push({ label: "Owner", value: short(o.owner) });
  return facts;
}

function phoenixTitle(o: PhoenixIntent): string {
  const market = o.market ?? "unknown market";
  const leg = o.legs.length === 1 ? o.legs[0] : null;
  switch (o.action) {
    case "ORDER": return `${leg?.side === "BUY" ? "Buy" : "Sell"} ${market} (${o.orderType === "MARKET" ? "market" : o.orderType === "POST_ONLY" ? "post-only" : "limit"} order${o.reduceOnly ? ", reduce-only" : ""})`;
    case "MULTI_ORDER": return `${o.legs.length} limit orders on ${market}`;
    case "TRIGGER_ORDER": return `Stop-loss / take-profit on ${market}`;
    case "CANCEL": return `Cancel orders${o.market ? ` on ${market}` : ""}`;
    case "DEPOSIT": return o.via === "ember" ? "Swap USDC into Phoenix's USD token" : "Deposit collateral";
    case "WITHDRAW": return o.via === "ember" ? "Swap Phoenix's USD token back to USDC" : "Withdraw collateral";
    case "TRANSFER_COLLATERAL": return "Move collateral between trader accounts";
    case "DELEGATE": return "Grant trading permission";
    case "REGISTER": return "Set up a trader account";
  }
}

function dflowTitle(o: DFlowSwap): string {
  if (o.prediction?.market === "world") return o.destinationMint === "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH" ? "Trade on a World prediction market (paid out in CASH)" : "Trade on a World prediction market";
  if (o.prediction?.market === "kalshi") return "Order on a Kalshi prediction market";
  return "Token swap";
}

function dflowFacts(o: DFlowSwap): TradeFact[] {
  const facts: TradeFact[] = [];
  if (o.prediction?.market === "world") {
    facts.push({ label: "Market", value: "Not named in the instruction: World's own program call is not decoded" });
    facts.push({ label: "Amount in", value: `${o.prediction.amountInRaw} raw units of the input token (the instruction does not name the token; the simulation shows what leaves your wallet)` });
  }
  if (o.prediction?.market === "kalshi") facts.push({ label: "Kalshi order", value: `outcome byte ${o.prediction.orderOutcome} (its meaning is not documented), quoted ${o.prediction.quotedOutRaw}, slippage ${o.prediction.slippageBps / 100}%` });
  facts.push({ label: "Quoted output", value: dflowAmount(o.destinationMint, o.quotedOutRaw) });
  const any = o.slippageBps >= 10_000;
  facts.push({ label: "Least output accepted", value: any ? "Nothing: the swap sets no minimum" : `${dflowAmount(o.destinationMint, o.minOutRaw)} (${o.slippageBps / 100}% slippage)`, ...(any || o.slippageBps >= 1_000 ? { attention: true as const } : {}) });
  if (o.legMinimums) facts.push({ label: "Per-leg minimums", value: "Set by the route; not checked by Presign" });
  if (o.platformFeeBps > 0) facts.push({ label: "Platform fee", value: `${o.platformFeeBps / 100}% of the output` });
  if (o.feeTransfersRaw.length > 0) facts.push({ label: "Fee taken from the input", value: `${o.feeTransfersRaw.join(" + ")} raw units` });
  if (o.destination !== "user") {
    const own = o.destinationAuthority !== null && o.destinationAuthority === o.owner;
    facts.push({ label: "Output goes to", value: `${short(o.destinationAuthority)}${own ? " (the signer itself)" : " (not the signer)"}`, ...(own ? {} : { attention: true as const }) });
  }
  facts.push({ label: "Route", value: o.actions.join(" → ") || "none" });
  facts.push({ label: "Owner", value: short(o.owner) });
  return facts;
}

/** One unit of the asset is 10^baseLotsDecimals lots; shown in lots when the market is not known. */
function phoenixFacts(o: PhoenixIntent): TradeFact[] {
  const facts: TradeFact[] = [];
  if (o.market || o.orderbook) facts.push({ label: "Market", value: o.market ?? `${short(o.orderbook)} (not confirmed: not a known Phoenix market with its own spline account)`, ...(o.market ? {} : { attention: true as const }) });
  if (o.destinationTraderAccount) facts.push({ label: "To trader account", value: o.destinationIsOwners ? `${short(o.destinationTraderAccount)} (yours)` : `${short(o.destinationTraderAccount)} (not shown to be yours)`, ...(o.destinationIsOwners ? {} : { attention: true as const }) });
  for (const [i, l] of o.legs.entries()) {
    const p = o.legs.length > 1 ? `Order ${i + 1}: ` : "";
    const price = l.priceTicks === null ? "Any price: the order sets no limit" : l.priceMicroUsd ? `${usd(l.priceMicroUsd)} (${l.priceTicks} ticks)` : `${l.priceTicks} ticks`;
    const unbounded = l.priceTicks === null || (l.side === "BUY" ? BigInt(l.priceTicks) === 18_446_744_073_709_551_615n : BigInt(l.priceTicks) === 0n);
    facts.push({ label: `${p}${l.side === "BUY" ? "Buy" : "Sell"} size`, value: `${l.sizeBaseLots} base lots` });
    facts.push({ label: `${p}Worst price accepted`, value: unbounded && l.priceTicks !== null ? `${price}: stops nothing` : price, ...(unbounded ? { attention: true as const } : {}) });
  }
  if (o.quoteLotsBudget !== null) facts.push({ label: "Spend at most", value: usd(o.quoteLotsBudget) });
  if (o.legs.length > 0 && o.action !== "TRIGGER_ORDER") facts.push({ label: "Market price", value: "None to compare with: Presign reads no Phoenix market price, so the limit is not checked", attention: true });
  for (const [i, t] of o.triggers.entries()) facts.push({ label: o.triggers.length > 1 ? `Trigger ${i + 1}` : "Trigger", value: `${t.side === "BUY" ? "buy" : "sell"} (${t.orderKind === "IOC" ? "market" : "limit"}) when the price goes ${t.direction.toLowerCase()} ${t.triggerMicroUsd ? usd(t.triggerMicroUsd) : `${t.triggerTicks} ticks`}, at ${t.executionMicroUsd ? usd(t.executionMicroUsd) : `${t.executionTicks} ticks`}` });
  if (o.amountRaw !== null) facts.push({ label: o.action === "WITHDRAW" ? "Amount out" : "Amount", value: `${formatRawAmount(o.amountRaw, 6)} ${o.mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" ? "USDC" : "Phoenix USD"}` });
  if (o.tokenAccount) {
    const whose = o.tokenAccountIsOwnerAta === true ? "the owner's own token account" : o.tokenAccountIsOwnerAta === false ? "NOT the owner's own token account" : "not checked against the owner";
    facts.push({ label: o.action === "WITHDRAW" ? "Pays out to" : "Taken from", value: `${short(o.tokenAccount)} (${whose})`, ...(o.action === "WITHDRAW" && o.tokenAccountIsOwnerAta === false ? { attention: true as const } : {}) });
  }
  if (o.action === "DELEGATE") facts.push({ label: "Receives trading authority", value: o.delegate ? `${short(o.delegate)}${o.delegate === o.owner ? " (the owner itself)" : ""}` : "Could not be read", ...(o.delegate !== o.owner ? { attention: true as const } : {}) });
  if (o.permissionBits !== null) facts.push({ label: "Permission bits", value: o.permissionBits });
  facts.push({ label: "Owner", value: short(o.owner) });
  return facts;
}

/**
 * One item per decoded order, in instruction order. Empty when the transaction places none that Presign decodes.
 * `orderTimeMs`: the analysis's order time (TransactionAnalysis.orderTimeMs); null or omitted when unknown, and then no
 * market price counts as current.
 */
export function summarizeTrades(trades: readonly TradeIntent[] | undefined, orderTimeMs: number | null = null): TradeSummaryItem[] {
  const seen = new Map<string, number>();
  return [...(trades ?? [])]
    .sort((a, b) => a.instruction - b.instruction)
    .map((t) => {
      const base = `${t.kind}-${t.instruction}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      if (t.kind === "perp-order") return { key: `${base}-${n}`, venue: "Jupiter Perps", title: perpTitle(t), instruction: t.instruction, viaProgram: t.cpi === true, facts: perpFacts(t, orderTimeMs) };
      if (t.kind === "phoenix") return { key: `${base}-${n}`, venue: "Phoenix Perps", title: phoenixTitle(t), instruction: t.instruction, viaProgram: t.cpi === true, facts: phoenixFacts(t) };
      if (t.kind === "dflow-swap") return { key: `${base}-${n}`, venue: "DFlow", title: dflowTitle(t), instruction: t.instruction, viaProgram: t.cpi === true, facts: dflowFacts(t) };
      return { key: `${base}-${n}`, venue: "Jupiter Prediction", title: `${t.action === "BUY" ? "Buy" : "Sell"} ${t.side} contracts (${t.orderType.toLowerCase()} order)`, instruction: t.instruction, viaProgram: t.cpi === true, facts: predictionFacts(t) };
    });
}
