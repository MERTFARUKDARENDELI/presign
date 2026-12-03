import { formatLamports, formatRawAmount } from "@/lib/token/amount";
import { JLP_ASSETS_BY_MINT } from "@/lib/trade/jupiter-perps";
import { judgePriceLimit, percentOf, PRICE_LIMIT, referenceLabel } from "@/lib/trade/price-limit";
import type { PerpOrder, PredictionOrder, TradeIntent } from "@/lib/trade/types";
import type { DecodedTransaction, SolTransfer, TokenTransfer } from "@/lib/transaction/types";
import type { RiskSignal } from "../risk";
import type { Evidence } from "../types";

/**
 * Trade Guard rules: what a perps or prediction-market order asks for, read from its decoded bytes (lib/trade), and
 * which of the wallet's outflows the order itself accounts for. Thresholds are Presign's choices, not venue limits.
 */

export const TRADE_THRESHOLDS = {
  /** Leverage floor at or above which an order needs a human look (a ~5% move against it liquidates). */
  leverageMedium: 20,
  /** Leverage floor at or above which an order is rated HIGH (a ~2% move against it liquidates). */
  leverageHigh: 50,
  /** A deposit taking at least this share of the wallet's balance of that asset. */
  mostOfBalancePct: 90n,
  /** Prediction-market integrator (front-end) fee, basis points. */
  integratorFeeMediumBps: 200,
  integratorFeeHighBps: 1000,
  /** A winning prediction contract pays out $1 (micro-USD). */
  contractPayoutMicroUsd: 1_000_000n,
} as const;

/** Settlement tokens counted at $1 with 6 decimals, so a deposit compares with a payout in micro-USD. */
const STABLE_6DP = new Set(Object.values(JLP_ASSETS_BY_MINT).filter((a) => a.stable && a.decimals === 6).map((a) => a.mint));

type EvFn = (e: Omit<Evidence, "id">) => string;

const short = (a: string | null | undefined) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "unknown");
const usd = (micro: string | bigint) => `$${formatRawAmount(micro, 6)}`;

function assetAmount(mint: string | null, raw: string): string {
  const a = mint ? JLP_ASSETS_BY_MINT[mint] : undefined;
  if (a) return `${formatRawAmount(raw, a.decimals)} ${a.asset}`;
  return `${raw} raw units of ${mint ?? "an unresolved mint"}`;
}

/** One line a signer recognizes: "SOL long (increase) on Jupiter Perps", "YES buy on Jupiter Prediction". */
export function tradeLabel(t: TradeIntent): string {
  if (t.kind === "perp-order") {
    const what = `${t.market ?? "unknown market"} ${t.side?.toLowerCase() ?? "position"}`;
    return `${what} (${t.action.toLowerCase().replaceAll("_", " ")}) on Jupiter Perps`;
  }
  return `${t.side} ${t.action.toLowerCase()} on Jupiter Prediction (market ${t.marketId})`;
}

// ---------------------------------------------------------------------------------------------------------------
// Deposits: outflows an order accounts for
// ---------------------------------------------------------------------------------------------------------------

/** Accounts a venue instruction names as where the owner's input goes. */
const DEPOSIT_ACCOUNTS = new Set(["positionRequestAta", "collateralCustodyTokenAccount", "receivingCustodyTokenAccount", "orderAta"]);

export interface TradeDeposit {
  order: TradeIntent;
  /** The token transfer the venue program makes from the wallet's account (a CPI of `transfer.instruction`). */
  transfer: TokenTransfer;
  mint: string | null;
}

function depositOf(t: TradeIntent): { instruction: number; amountRaw: string; mint: string | null } | null {
  if (t.kind === "perp-order") return t.input && t.inputInstruction !== null ? { instruction: t.inputInstruction, amountRaw: t.input.amountRaw, mint: t.input.mint } : null;
  return t.action === "BUY" && t.depositAmountRaw !== "0" ? { instruction: t.instruction, amountRaw: t.depositAmountRaw, mint: t.settlementMint } : null;
}

/**
 * Token transfers out of the wallet that a decoded order accounts for, exactly: the order belongs to the wallet and
 * is placed by a top-level instruction of the identified venue program; that instruction (or the pre-swap that funds
 * it) makes exactly one transfer with the wallet's authority of exactly the order's input amount, into the account
 * the instruction names for it. Anything else is left to the general outflow rules.
 */
export function tradeDeposits(decoded: DecodedTransaction, wallet: string): TradeDeposit[] {
  const out: TradeDeposit[] = [];
  const used = new Set<TokenTransfer>();
  for (const t of decoded.trades ?? []) {
    if (t.cpi || t.owner !== wallet) continue;
    const dep = depositOf(t);
    if (!dep) continue;
    const ix = decoded.instructions.find((i) => i.index === dep.instruction);
    if (!ix || ix.programTrust === "unknown" || !ix.parsed) continue;
    const targets = new Set(ix.accounts.filter((a) => DEPOSIT_ACCOUNTS.has(a.name) && a.address).map((a) => a.address));
    const matches = decoded.tokenTransfers.filter((x) => x.cpi && x.instruction === dep.instruction && x.authority === wallet && !used.has(x));
    if (matches.length !== 1 || matches[0].amountRaw !== dep.amountRaw || !targets.has(matches[0].destination)) continue;
    used.add(matches[0]);
    out.push({ order: t, transfer: matches[0], mint: dep.mint });
  }
  return out;
}

/**
 * Top-level SOL transfers from the wallet that only wrap SOL for an order: each pays into a token account that a
 * wrapped-SOL deposit then drains, and per account the SOL paid in equals what the deposit takes.
 */
export function tradeWrappedSol(deposits: TradeDeposit[], topLevelFromWallet: SolTransfer[]): { transfers: SolTransfer[]; lamports: bigint } {
  const wsol = deposits.filter((d) => d.mint === "So11111111111111111111111111111111111111112");
  const transfers: SolTransfer[] = [];
  let lamports = 0n;
  for (const source of new Set(wsol.map((d) => d.transfer.source))) {
    const paidIn = topLevelFromWallet.filter((t) => t.to === source);
    const sum = paidIn.reduce((s, t) => s + BigInt(t.lamports), 0n);
    const taken = wsol.filter((d) => d.transfer.source === source).reduce((s, d) => s + BigInt(d.transfer.amountRaw), 0n);
    if (paidIn.length === 0 || sum !== taken) continue;
    transfers.push(...paidIn);
    lamports += sum;
  }
  return { transfers, lamports };
}

/** Accounts a wallet-owned, top-level order instruction names (position, request, order and their token accounts). */
export function tradeAccounts(decoded: DecodedTransaction, wallet: string): Set<string> {
  const out = new Set<string>();
  for (const t of decoded.trades ?? []) {
    if (t.cpi || t.owner !== wallet) continue;
    const ix = decoded.instructions.find((i) => i.index === t.instruction);
    for (const a of ix?.accounts ?? []) {
      if (a.address && /^(position|positionRequest|positionRequestAta|order|orderAta)$/.test(a.name)) out.add(a.address);
    }
  }
  return out;
}

/**
 * The signal for what deposits take from the wallet: LOW as an expected effect of the order, MEDIUM when it is most
 * of the wallet's balance of that asset. `preRaw` is the wallet's balance before (lamports for SOL), when known.
 */
export function depositSignal(
  asset: { mint: string | null; label: string; amountRaw: bigint; preRaw: bigint | null; isSol: boolean },
  deposits: TradeDeposit[],
  ev: EvFn,
  source: "ONCHAIN_RPC" | "SIMULATION",
  extraEvidence: string[] = [],
): RiskSignal {
  const orders = [...new Set(deposits.map((d) => d.order))];
  const amount = asset.isSol ? `${formatLamports(asset.amountRaw.toString())} SOL` : assetAmount(asset.mint, asset.amountRaw.toString());
  const id = ev({ source, label: `${asset.label} deposited into ${orders.length === 1 ? "an order" : `${orders.length} orders`}`, observed: `${amount} → ${[...new Set(deposits.map((d) => d.transfer.destination))].join(", ")} (${orders.map(tradeLabel).join("; ")})`, condition: "leaves the wallet through the order's own instruction, in exactly the order's input amount, into the account the instruction names" });
  const share = asset.preRaw && asset.preRaw > 0n ? (asset.amountRaw * 100n) / asset.preRaw : null;
  if (share !== null && share >= TRADE_THRESHOLDS.mostOfBalancePct) {
    const id2 = ev({ source, label: `Share of your ${asset.isSol ? "SOL" : "token"} balance`, observed: `${share.toString()}%`, condition: `≥ ${TRADE_THRESHOLDS.mostOfBalancePct}%` });
    return { code: `TRADE_MOST_OF_BALANCE:${asset.mint ?? "SOL"}`, title: asset.isSol ? "Most of your SOL goes into this trade" : "Most of your balance of this token goes into this trade", description: `${amount} (${share.toString()}% of your balance) goes into ${orders.map(tradeLabel).join("; ")}. It stays yours inside the position or order, but it is exposed to the trade${asset.isSol ? ", and little SOL is left for fees" : ""}.`, severity: "MEDIUM", evidenceIds: [id, id2, ...extraEvidence] };
  }
  return { code: `TRADE_DEPOSIT:${asset.mint ?? "SOL"}`, title: asset.isSol ? "SOL goes into your order" : "Tokens go into your order", description: `${amount} leaves your wallet into ${orders.map(tradeLabel).join("; ")}: the amount the order states, moved by the venue's own instruction. Check it against what you meant to trade.`, severity: "LOW", evidenceIds: [id, ...extraEvidence] };
}

// ---------------------------------------------------------------------------------------------------------------
// What the order asks for
// ---------------------------------------------------------------------------------------------------------------

function perpSignals(o: PerpOrder, at: string, ownedByWallet: (a: string) => boolean, ev: EvFn, signals: RiskSignal[], orderTimeMs: number | null) {
  const label = tradeLabel(o);
  if (o.leverageAtLeast !== null) {
    const lev = Number(o.leverageAtLeast);
    if (lev >= TRADE_THRESHOLDS.leverageMedium) {
      const high = lev >= TRADE_THRESHOLDS.leverageHigh;
      const id = ev({ source: "TRANSACTION_DECODER", label: `${at} leverage floor`, observed: `at least ${o.leverageAtLeast}x (size ${o.sizeUsdMicro === null ? "?" : usd(o.sizeUsdMicro)}; ${o.leverageBasis})`, condition: `≥ ${high ? TRADE_THRESHOLDS.leverageHigh : TRADE_THRESHOLDS.leverageMedium}x` });
      const move = Math.max(0.1, Math.floor(1000 / lev) / 10).toFixed(1);
      signals.push({ code: `PERP_HIGH_LEVERAGE:${o.instruction}`, title: high ? "Very high leverage" : "High leverage", description: `This ${label} opens at ${o.leverageAtLeast}x leverage or more: a price move of about ${move}% against it, less after fees, can liquidate the position and lose the collateral.`, severity: high ? "HIGH" : "MEDIUM", evidenceIds: [id] });
    }
  }
  // Without a current market price a finite limit is not judged here (the policy's requirePriceLimit makes it
  // unverifiable); only the two "any price" values are certain.
  const limit = judgePriceLimit(o, orderTimeMs);
  const opening = o.action === "INCREASE";
  if (limit.kind === "unbounded") {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} price limit (priceSlippage)`, observed: o.priceLimitMicroUsd, condition: "u64::MAX when buying or 0 when selling: no price is rejected" });
    signals.push({ code: `PERP_NO_PRICE_LIMIT:${o.instruction}`, title: opening ? "Opens at any price" : "Closes at any price", description: `The ${label} sets no worst acceptable price: it fills at whatever price the keeper executes it at.${opening ? " Orders built by Jupiter's API set a limit from your slippage setting; this one does not." : ""}`, severity: opening ? "MEDIUM" : "LOW", evidenceIds: [id] });
  } else if (limit.kind === "beyond") {
    const ref = limit.reference;
    const when = new Date(ref.publishedAtMs).toISOString();
    const where = ref.source === "pyth-lazer" ? `signed by Pyth (instruction #${ref.instruction}, published ${when})` : `in Jupiter's Doves oracle account ${ref.account} (updated ${when}, read at analysis)`;
    const id = ev({ source: ref.source === "pyth-lazer" ? "TRANSACTION_DECODER" : "ONCHAIN_RPC", label: `${at} price limit vs. the market price`, observed: `limit ${usd(o.priceLimitMicroUsd!)}; ${ref.market} ${usd(ref.priceMicroUsd)} ${where}: ${percentOf(limit.worseBps)} worse`, condition: `more than ${percentOf(BigInt(PRICE_LIMIT.bandBps))} worse than a market price published within ${PRICE_LIMIT.maxAgeMs / 1000} s of the order` });
    signals.push({ code: `PERP_NO_PRICE_LIMIT:${o.instruction}`, title: opening ? "Opens at almost any price" : "Closes at almost any price", description: `The ${label} accepts a fill up to ${percentOf(limit.worseBps)} worse than ${referenceLabel(ref, true)}: its limit of ${usd(o.priceLimitMicroUsd!)} protects it from almost nothing.`, severity: opening ? "MEDIUM" : "LOW", evidenceIds: [id] });
  }
  if (o.receivingAccountIsOwnerAta === false && o.receivingAccount && !ownedByWallet(o.receivingAccount)) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} receiving account`, observed: `${o.receivingAccount} (expected the owner's ${o.desiredMint ? assetAmount(o.desiredMint, "0").replace(/^0 /, "") : "token"} account)`, condition: "proceeds go to an account that is not the order owner's associated token account" });
    signals.push({ code: `PERP_PAYOUT_NOT_OWNER:${o.instruction}`, title: "Position proceeds go to another account", description: `When this ${label} executes, what it pays out goes to ${short(o.receivingAccount)}, not to your own token account.`, severity: "HIGH", evidenceIds: [id] });
  }
}

function predictionSignals(o: PredictionOrder, at: string, ev: EvFn, signals: RiskSignal[]) {
  const label = tradeLabel(o);
  if (o.integratorFeeBps !== null && o.integratorFeeBps >= TRADE_THRESHOLDS.integratorFeeMediumBps) {
    const high = o.integratorFeeBps >= TRADE_THRESHOLDS.integratorFeeHighBps;
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} integrator fee`, observed: `${o.integratorFeeBps} bps to ${o.integrator ?? "unknown"}`, condition: `≥ ${high ? TRADE_THRESHOLDS.integratorFeeHighBps : TRADE_THRESHOLDS.integratorFeeMediumBps} bps` });
    signals.push({ code: `PM_HIGH_INTEGRATOR_FEE:${o.instruction}`, title: high ? "Very high front-end fee" : "High front-end fee", description: `The app that built this ${label} takes ${(o.integratorFeeBps / 100).toString()}% of it (${short(o.integrator)}).`, severity: high ? "HIGH" : "MEDIUM", evidenceIds: [id] });
  }
  if (o.action !== "BUY" || o.contractUnit !== "micro") return;
  const limit = BigInt(o.priceLimitMicroUsd);
  if (limit >= TRADE_THRESHOLDS.contractPayoutMicroUsd) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} max fill price`, observed: `${usd(limit)} per contract`, condition: `≥ ${usd(TRADE_THRESHOLDS.contractPayoutMicroUsd)}, the most a contract pays out` });
    signals.push({ code: `PM_NO_PRICE_LIMIT:${o.instruction}`, title: "No useful price limit", description: `This ${label} may pay up to ${usd(limit)} per contract, and a winning contract pays $1: the limit stops nothing.`, severity: "MEDIUM", evidenceIds: [id] });
  }
  if (o.maxPayoutMicroUsd !== null && o.settlementMint && STABLE_6DP.has(o.settlementMint) && BigInt(o.depositAmountRaw) >= BigInt(o.maxPayoutMicroUsd)) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} deposit vs. most it can pay out`, observed: `${assetAmount(o.settlementMint, o.depositAmountRaw)} in; at most ${usd(o.maxPayoutMicroUsd)} out (${formatRawAmount(o.contractsRaw, 6)} contracts × $1)`, condition: "deposit ≥ maximum payout" });
    signals.push({ code: `PM_COST_EXCEEDS_PAYOUT:${o.instruction}`, title: "This bet cannot make money", description: `You pay ${assetAmount(o.settlementMint, o.depositAmountRaw)} for contracts that pay out at most ${usd(o.maxPayoutMicroUsd)} even if they win.`, severity: "HIGH", evidenceIds: [id] });
  }
}

/** Rules on the orders themselves (decoder facts; no simulation needed). Only orders the wallet owns are rated. */
export function tradeSignals(decoded: DecodedTransaction, wallet: string, ownedByWallet: (a: string) => boolean, ev: EvFn, signals: RiskSignal[], orderTimeMs: number | null): void {
  for (const t of decoded.trades ?? []) {
    if (t.owner !== wallet) continue;
    const at = `Instruction #${t.instruction}${t.cpi ? " (CPI)" : ""} ${t.kind === "perp-order" ? `Jupiter Perps ${t.instructionName}` : `Jupiter Prediction ${t.instructionName}`}`;
    if (t.kind === "perp-order") perpSignals(t, at, ownedByWallet, ev, signals, orderTimeMs);
    else predictionSignals(t, at, ev, signals);
  }
}
