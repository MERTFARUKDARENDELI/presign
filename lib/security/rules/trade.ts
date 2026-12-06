import { formatLamports, formatRawAmount } from "@/lib/token/amount";
import { JLP_ASSETS_BY_MINT } from "@/lib/trade/jupiter-perps";
import { judgePriceLimit, percentOf, PRICE_LIMIT, referenceLabel } from "@/lib/trade/price-limit";
import { assetAmount } from "@/lib/trade/summary";
import { dflowAmount, dflowLabel, dflowSlippageBps } from "@/lib/trade/dflow";
import { unboundedPrice } from "@/lib/trade/phoenix";
import type { DFlowSwap, PerpOrder, PhoenixIntent, PredictionOrder, TradeIntent } from "@/lib/trade/types";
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


/** One line a signer recognizes: "SOL long (increase) on Jupiter Perps", "YES buy on Jupiter Prediction". */
export function tradeLabel(t: TradeIntent): string {
  if (t.kind === "perp-order") {
    const what = `${t.market ?? "unknown market"} ${t.side?.toLowerCase() ?? "position"}`;
    return `${what} (${t.action.toLowerCase().replaceAll("_", " ")}) on Jupiter Perps`;
  }
  if (t.kind === "phoenix") return phoenixLabel(t);
  if (t.kind === "dflow-swap") return dflowLabel(t);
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
  // Phoenix keeps trust "unknown": its deposits stay with the general outflow rules (tradeDeposits needs a known venue).
  if (t.kind === "phoenix") return null;
  // DFlow keeps trust "unknown" too, and its instruction does not name the input token.
  if (t.kind === "dflow-swap") return null;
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

// ---------------------------------------------------------------------------------------------------------------
// Phoenix Perps (lib/trade/phoenix.ts)
// ---------------------------------------------------------------------------------------------------------------

const PHOENIX_VIA: Record<PhoenixIntent["via"], string> = { phoenix: "Phoenix Perps", flight: "Phoenix Perps (through Flight)", ember: "Phoenix Ember" };

export function phoenixLabel(t: PhoenixIntent): string {
  const market = t.market ?? "unknown market";
  const side = t.legs.length === 1 ? ` ${t.legs[0].side.toLowerCase()}` : "";
  const what: Record<PhoenixIntent["action"], string> = {
    ORDER: `${market}${side} (${(t.orderType ?? "order").toLowerCase().replace("_", "-")} order)`,
    MULTI_ORDER: `${market} limit orders (${t.legs.length})`,
    TRIGGER_ORDER: `${market} stop-loss / take-profit`,
    CANCEL: `${t.market ? `${market} ` : ""}order cancel`,
    DEPOSIT: "collateral deposit",
    WITHDRAW: "collateral withdrawal",
    TRANSFER_COLLATERAL: "collateral transfer between trader accounts",
    DELEGATE: "trading permission",
    REGISTER: "trader account setup",
  };
  return `${what[t.action]} on ${PHOENIX_VIA[t.via]}`;
}

/** Grants that let another key trade for the owner; null when the instruction grants nothing to anyone else. */
function phoenixGrant(t: PhoenixIntent): string | null {
  if (t.instructionName === "set_permission_delegated") return "set_permission_delegated, whose arguments Presign does not read: who receives which permission is unknown";
  if (t.instructionName === "delegate_trader") return t.delegate !== null && t.delegate === t.owner ? null : `delegate_trader: new position authority ${t.delegate ?? "unresolved"}`;
  if (t.instructionName === "set_permission") return t.permissionBits === "0" || (t.delegate !== null && t.delegate === t.owner) ? null : `set_permission: permission bits ${t.permissionBits ?? "?"} for ${t.delegate ?? "an unresolved key"}`;
  return null;
}

function phoenixSignals(o: PhoenixIntent, at: string, ownedByWallet: (a: string) => boolean, durableNonce: boolean, ev: EvFn, signals: RiskSignal[]) {
  const label = phoenixLabel(o);

  // Trading authority handed to another key: like the pre-signed approvals in the Drift case, whoever holds it can
  // trade the account's collateral away later, without the owner signing again.
  if (o.action === "DELEGATE") {
    const grant = phoenixGrant(o);
    if (grant) {
      const id = ev({ source: "TRANSACTION_DECODER", label: `${at} trading authority`, observed: `${grant}; owner ${o.owner ?? "unresolved"}${durableNonce ? "; signed with a durable nonce" : ""}`, condition: "trading authority over the owner's Phoenix account goes to a key that is not the owner's own" });
      signals.push({ code: `PHOENIX_TRADING_DELEGATED:${o.instruction}`, title: "Hands trading on your Phoenix account to another key", description: `This transaction lets ${o.delegate ? short(o.delegate) : "another key"} place orders${o.instructionName === "set_permission" ? " or act with the granted permissions" : ""} on your Phoenix Perps account without your signature. Whoever holds that key can trade your collateral away.${durableNonce ? " It uses a durable nonce, so the grant can be submitted long after you sign it." : ""} Only continue if you set this up yourself and know that key.`, severity: durableNonce ? "CRITICAL" : "HIGH", evidenceIds: [id] });
    }
    return;
  }

  if (o.action === "WITHDRAW" && o.tokenAccountIsOwnerAta === false && o.tokenAccount && !ownedByWallet(o.tokenAccount)) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} destination`, observed: `${o.tokenAccount} (expected the owner's ${o.mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" ? "USDC" : "Phoenix USD"} token account)`, condition: "a withdrawal pays to an account that is not the owner's associated token account" });
    signals.push({ code: `PHOENIX_WITHDRAW_NOT_OWNER:${o.instruction}`, title: "Withdrawal goes to another account", description: `This ${label} pays ${o.amountRaw === null ? "the withdrawn amount" : formatRawAmount(o.amountRaw, 6)} to ${short(o.tokenAccount)}, not to your own token account.`, severity: "HIGH", evidenceIds: [id] });
  }
  // Could not tell (owner or destination unreadable): not the HIGH above, but never silence either.
  if (o.action === "WITHDRAW" && o.tokenAccountIsOwnerAta === null && !(o.tokenAccount && ownedByWallet(o.tokenAccount))) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} destination`, observed: `${o.tokenAccount ?? "unresolved"} (owner ${o.owner ?? "unresolved"})`, condition: "a withdrawal whose destination could not be compared with the owner's associated token account" });
    signals.push({ code: `PHOENIX_WITHDRAW_DESTINATION_UNVERIFIED:${o.instruction}`, title: "Withdrawal destination not checked", description: `Presign could not check that this ${label} pays ${o.amountRaw === null ? "the withdrawn amount" : formatRawAmount(o.amountRaw, 6)} to your own token account${o.tokenAccount ? ` (it names ${short(o.tokenAccount)})` : ""}. Check where it goes before you sign.`, severity: "MEDIUM", evidenceIds: [id] });
  }

  // Collateral moves between the owner's own trader accounts. Phoenix's own checks are not verified, so a destination
  // that cannot be derived from the owner's wallet is treated as someone else's.
  if (o.action === "TRANSFER_COLLATERAL" && o.destinationTraderAccount && o.destinationIsOwners !== true) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} destination trader account`, observed: `${o.destinationTraderAccount} (owner ${o.owner ?? "unknown"})`, condition: "the destination is not a Phoenix trader account derived from the owner's wallet (PDA index below 4, subaccount below 16)" });
    signals.push({ code: `PHOENIX_COLLATERAL_NOT_OWNER:${o.instruction}`, title: "Collateral moves to an account not shown to be yours", description: `This ${label} moves ${o.amountRaw === null ? "collateral" : `${formatRawAmount(o.amountRaw, 6)} of collateral`} to the trader account ${short(o.destinationTraderAccount)}, which Presign could not derive from your wallet. If it belongs to someone else, that collateral is theirs.`, severity: "HIGH", evidenceIds: [id] });
  }

  // Price limits. Only the "any price" values are certain; a finite limit has no Phoenix market price to compare with,
  // so it is reported as unverified, never as passing.
  const prices = o.legs.map((l) => `${l.side} ${l.sizeBaseLots} lots at ${l.priceTicks === null ? "no limit" : `${l.priceTicks} ticks${l.priceMicroUsd ? ` (${usd(l.priceMicroUsd)})` : ""}`}`);
  // One PHOENIX_NO_PRICE_LIMIT per instruction: an order at any price that also carries a trigger at any price gets
  // the trigger's evidence on the same signal, so neither is dropped.
  let noLimit: RiskSignal | null = null;
  if ((o.action === "ORDER" || o.action === "MULTI_ORDER") && o.legs.length > 0 && o.priceLimitUnbounded === true) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} price limit`, observed: prices.join("; "), condition: "no price, a buy limit of u64::MAX or a sell limit of 0: no price is rejected" });
    noLimit = { code: `PHOENIX_NO_PRICE_LIMIT:${o.instruction}`, title: o.reduceOnly ? "Reduces at any price" : "Fills at any price", description: `The ${label} sets no worst acceptable price: it fills against whatever the order book offers.`, severity: o.reduceOnly ? "LOW" : "MEDIUM", evidenceIds: [id] };
    signals.push(noLimit);
  }
  const exec = o.triggers.map((t) => `${t.side} ${t.orderKind} when the price goes ${t.direction.toLowerCase()} ${t.triggerTicks} ticks, executing at ${t.executionTicks} ticks${t.executionMicroUsd ? ` (${usd(t.executionMicroUsd)})` : ""}`);
  const anyPriceTrigger = o.triggers.some((t) => unboundedPrice(t.side, t.executionTicks));
  if (anyPriceTrigger) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} trigger execution price`, observed: exec.join("; "), condition: "a buy at u64::MAX or a sell at 0 when triggered: no price is rejected" });
    if (noLimit) {
      noLimit.evidenceIds.push(id);
      noLimit.description += " Its trigger also executes at any price when it fires.";
    } else {
      signals.push({ code: `PHOENIX_NO_PRICE_LIMIT:${o.instruction}`, title: "Trigger executes at any price", description: `When it fires, the ${label} closes at whatever the order book offers.`, severity: "LOW", evidenceIds: [id] });
    }
  }
  const finite = o.legs.some((l) => l.priceTicks !== null && !unboundedPrice(l.side, l.priceTicks)) || o.triggers.some((t) => !unboundedPrice(t.side, t.executionTicks));
  if (finite && (o.action === "ORDER" || o.action === "MULTI_ORDER" || o.action === "TRIGGER_ORDER")) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} price limit`, observed: [...prices, ...exec].join("; "), condition: "no current market price for Phoenix markets to compare the limit with" });
    signals.push({ code: `PHOENIX_PRICE_LIMIT_UNVERIFIED:${o.instruction}`, title: "Price limit not checked against the market", description: `The ${label} sets a price limit, but Presign has no current Phoenix market price to compare it with: a limit far worse than the market would not be caught. Check the price yourself.`, severity: "LOW", evidenceIds: [id] });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// DFlow order router (lib/trade/dflow.ts)
// ---------------------------------------------------------------------------------------------------------------

/** Slippage a DFlow swap allows (its quoted output less this share is the least it accepts), basis points. */
export const DFLOW_SLIPPAGE_MEDIUM_BPS = 1_000;

/**
 * Who owns the token account a DFlow swap pays into: the owner simulation or the executed transaction reports for that
 * account when there is one, else the authority the instruction names (an unconfirmed claim: the program is not
 * verified, so the account it pays may belong to someone else; commit security review, 2026-12-05).
 */
function dflowDestinationOwner(t: DFlowSwap, ownerOf: (a: string) => string | null): { owner: string | null; confirmed: boolean } {
  if (t.destination === "token-account" && t.destinationAccount) {
    const real = ownerOf(t.destinationAccount);
    if (real) return { owner: real, confirmed: true };
  }
  return { owner: t.destinationAuthority, confirmed: false };
}

function dflowSignals(t: DFlowSwap, at: string, wallet: string, ownerOf: (a: string) => string | null, ev: EvFn, signals: RiskSignal[]) {
  const label = dflowLabel(t);
  const legs = t.legMinimums ? " The route also sets minimum prices for its individual legs, which Presign does not check." : "";
  const slip = dflowSlippageBps(t);
  if (slip.bps >= DFLOW_SLIPPAGE_MEDIUM_BPS) {
    const anyOutput = slip.bps >= 10_000;
    const quoted = slip.kalshi && t.prediction?.market === "kalshi" ? `${t.prediction.quotedOutRaw} raw units quoted by the Kalshi order` : `the quoted ${dflowAmount(t.destinationMint, t.quotedOutRaw)}`;
    const least = slip.kalshi ? "" : `: at least ${dflowAmount(t.destinationMint, t.minOutRaw)}`;
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} slippage`, observed: `${slip.bps / 100}% of ${quoted}${least}${t.legMinimums ? "; per-leg minimums set" : ""}`, condition: anyOutput ? "slippage of 100% or more: no minimum output" : `slippage ≥ ${DFLOW_SLIPPAGE_MEDIUM_BPS / 100}%` });
    signals.push({
      code: `DFLOW_HIGH_SLIPPAGE:${t.instruction}`,
      title: anyOutput ? "Swap accepts any output, even nothing" : "Swap accepts a much worse price than quoted",
      description: anyOutput
        ? `This ${label} sets no minimum output${slip.kalshi ? " on its Kalshi order" : ""}: it can fill at any price.${legs}`
        : slip.kalshi
          ? `The Kalshi order in this ${label} accepts up to ${slip.bps / 100}% less than its quote.${legs}`
          : `This ${label} accepts up to ${slip.bps / 100}% less than quoted: as little as ${dflowAmount(t.destinationMint, t.minOutRaw)}.${legs}`,
      severity: anyOutput && !t.legMinimums ? "HIGH" : "MEDIUM",
      evidenceIds: [id],
    });
  }
  if (t.platformFeeBps >= TRADE_THRESHOLDS.integratorFeeMediumBps) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `${at} platform fee`, observed: `${t.platformFeeBps / 100}% of the output`, condition: `platform fee ≥ ${TRADE_THRESHOLDS.integratorFeeMediumBps / 100}%` });
    signals.push({ code: `DFLOW_HIGH_PLATFORM_FEE:${t.instruction}`, title: "The app takes a large cut of this swap", description: `${t.platformFeeBps / 100}% of what this ${label} returns goes to the app that built it, as a platform fee.`, severity: t.platformFeeBps >= TRADE_THRESHOLDS.integratorFeeHighBps ? "HIGH" : "MEDIUM", evidenceIds: [id] });
  }
  if (t.destination === "user") return;
  // Rated only for the wallet's own swaps (tradeSignals), so the signer is the wallet: output anywhere else is "other".
  const { owner: to, confirmed } = dflowDestinationOwner(t, ownerOf);
  if (to === null || to !== wallet) {
    const ownedBy = confirmed ? ` owned by ${to} (the owner the simulation or the executed transaction reports for it)` : ` owned by ${to ?? "an unresolved address"} (as the instruction names it; not confirmed by a simulation)`;
    const id = ev({ source: confirmed ? "SIMULATION" : "TRANSACTION_DECODER", label: `${at} output destination`, observed: `${t.destination === "native" ? "SOL to" : "token account"} ${t.destinationAccount ?? "unresolved"}${t.destination === "token-account" ? ownedBy : ""}`, condition: "the swap's output goes to an address other than the signing wallet" });
    signals.push({ code: `DFLOW_OUTPUT_TO_OTHER:${t.instruction}`, title: "Swap output goes to another address", description: `What this ${label} returns is paid to ${to ? short(to) : "an address Presign could not resolve"}, not to your wallet. Sign only if that address is yours (in three of the four World trades Presign has checked, the output goes to an account other than the fee payer; in the two buys among them, that account signs the transaction too).`, severity: "MEDIUM", evidenceIds: [id] });
  }
}

/**
 * Rules on the orders themselves (decoder facts; the DFlow destination also uses the reported owner of its token
 * account). Only orders the wallet owns are rated. `ownedByWallet`: whether a token account is the wallet's; `ownerOf`: the owner the
 * simulation or the executed transaction reports for a token account, null when neither does.
 */
export function tradeSignals(decoded: DecodedTransaction, wallet: string, ownedByWallet: (a: string) => boolean, ownerOf: (a: string) => string | null, ev: EvFn, signals: RiskSignal[], orderTimeMs: number | null): void {
  for (const t of decoded.trades ?? []) {
    // A Phoenix grant whose signer could not be read is rated anyway: missing data never clears a delegation.
    const unattributedGrant = t.kind === "phoenix" && t.action === "DELEGATE" && t.owner === null;
    if (t.owner !== wallet && !unattributedGrant) continue;
    const venue = t.kind === "perp-order" ? "Jupiter Perps" : t.kind === "phoenix" ? PHOENIX_VIA[t.via] : t.kind === "dflow-swap" ? "DFlow" : "Jupiter Prediction";
    const at = `Instruction #${t.instruction}${t.cpi ? " (CPI)" : ""} ${venue} ${t.instructionName}`;
    if (t.kind === "perp-order") perpSignals(t, at, ownedByWallet, ev, signals, orderTimeMs);
    else if (t.kind === "phoenix") phoenixSignals(t, at, ownedByWallet, decoded.usesDurableNonce === true, ev, signals);
    else if (t.kind === "dflow-swap") dflowSignals(t, at, wallet, ownerOf, ev, signals);
    else predictionSignals(t, at, ev, signals);
  }
}
