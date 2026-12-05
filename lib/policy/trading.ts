import { JUPITER_PERPS_PROGRAM_ID, JUPITER_PREDICTION_PROGRAM_ID, programInfo } from "@/lib/solana/constants";
import { formatRawAmount } from "@/lib/token/amount";
import { DFLOW_PROGRAM_ID, dflowLabel, dflowSlippageBps, WORLD_PREDICTION_PROGRAM_ID } from "@/lib/trade/dflow";
import { inputUsdBound, JLP_ASSETS_BY_MINT } from "@/lib/trade/jupiter-perps";
import { judgePriceLimit, percentOf, PRICE_LIMIT, referenceLabel } from "@/lib/trade/price-limit";
import { PHOENIX_BETA_PROGRAM_ID, PHOENIX_EMBER_PROGRAM_ID, PHOENIX_FLIGHT_PROGRAM_ID, PHOENIX_PROGRAM_ID } from "@/lib/trade/phoenix";
import type { DFlowSwap, PerpOrder, PhoenixIntent, PredictionOrder, TradeIntent } from "@/lib/trade/types";
import type { DecodedTransaction } from "@/lib/transaction/types";
import { Check, toRawUnits } from "./check";
import type { TeamPolicy } from "./schema";
import type { PolicyCheck } from "./types";

/**
 * Trading limits for a wallet that trades on its own, such as an AI trading agent: which venues and markets, how much
 * leverage, how large an order, how much money one order puts in, a required price limit and a cap on front-end fees.
 *
 * Every order the transaction places is checked, whoever owns it, from its instruction bytes (lib/trade/). An order
 * whose bytes do not give the number a rule needs makes that rule unverifiable, never compliant, and every trading rule
 * is unverifiable while an order could be hidden from the decoder (`tradeCoverage`). Venues Presign does not decode are
 * not orders to these rules; they are seen as unknown programs by the risk rules.
 */

type Trading = NonNullable<TeamPolicy["trading"]>;

export const VENUE_NAME: Record<TradeIntent["venue"], string> = { "jupiter-perps": "Jupiter Perps", "jupiter-prediction": "Jupiter Prediction", "phoenix-perps": "Phoenix Perps", dflow: "DFlow" };

const VENUE_PROGRAMS: Record<string, { name: string; prefix: string }> = {
  [JUPITER_PERPS_PROGRAM_ID]: { name: "Jupiter Perps", prefix: "jupiterPerps:" },
  [JUPITER_PREDICTION_PROGRAM_ID]: { name: "Jupiter Prediction", prefix: "jupiterPrediction:" },
  [PHOENIX_PROGRAM_ID]: { name: "Phoenix Perps", prefix: "phoenix:" },
  [PHOENIX_BETA_PROGRAM_ID]: { name: "Phoenix Perps (beta)", prefix: "phoenix:" },
  [PHOENIX_FLIGHT_PROGRAM_ID]: { name: "Phoenix Flight", prefix: "phoenixFlight:" },
  [PHOENIX_EMBER_PROGRAM_ID]: { name: "Phoenix Ember", prefix: "phoenixEmber:" },
  // A DFlow call that is not read (an unknown action, a fee or transfer helper, IDL-named only) could carry an order.
  [DFLOW_PROGRAM_ID]: { name: "DFlow", prefix: "dflow:" },
  // World's own program is never decoded, so every call to it is a gap (commit security review, 2026-12-05).
  [WORLD_PREDICTION_PROGRAM_ID]: { name: "World prediction market", prefix: "world:" },
};

/** Phoenix actions that place or arm an order. */
const PHOENIX_ORDERS = new Set<PhoenixIntent["action"]>(["ORDER", "MULTI_ORDER", "TRIGGER_ORDER"]);

/** Perps actions that can add exposure: opening or growing a position, placing or changing a limit order. */
const ADDS_EXPOSURE = new Set<PerpOrder["action"]>(["INCREASE", "LIMIT_ORDER", "UPDATE_LIMIT_ORDER"]);
/** Perps actions that fill at the market and so carry a slippage limit. */
const FILLS_AT_MARKET = new Set<PerpOrder["action"]>(["INCREASE", "DECREASE"]);
const STABLE_6DP = new Set(Object.values(JLP_ASSETS_BY_MINT).filter((a) => a.stable && a.decimals === 6).map((a) => a.mint));
const ONE_DOLLAR_MICRO = 1_000_000n;

const usd = (micro: string | bigint) => `$${formatRawAmount(micro, 6)}`;

/**
 * Findings carry only numbers, addresses and fixed words: a prediction market id or a name read from an on-chain IDL is
 * text anyone can write, and policy findings reach AI agents as they are (mcp/protocol.ts).
 */
function at(t: TradeIntent): string {
  const what =
    t.kind === "perp-order"
      ? `${t.market ?? "unknown market"} ${t.side?.toLowerCase() ?? "position"} (${t.action.toLowerCase().replaceAll("_", " ")})`
      : t.kind === "phoenix"
        ? `${t.market ?? "unknown market"} ${t.action.toLowerCase().replaceAll("_", " ")}`
        : t.kind === "dflow-swap"
          ? dflowLabel(t).replace(/ through DFlow$/, "")
          : `${t.side} ${t.action.toLowerCase()}`;
  return `Instruction #${t.instruction}${t.cpi ? " (CPI)" : ""}, ${what} on ${VENUE_NAME[t.venue]}`;
}

/**
 * Why an order that adds no exposure can still raise an existing position's leverage, or null when it cannot. Taking
 * collateral out of a position without closing it raises that position's leverage, and the position's size and
 * collateral are not in the transaction, so its new leverage cannot be bounded (push security review, 2026-12-03).
 * A decrease that takes no collateral out only shrinks the position (fees aside, as everywhere in these limits).
 */
function raisesLeverageOf(t: PerpOrder): string | null {
  if (t.entirePosition === true) return null; // closes the whole position
  if (t.action === "DECREASE" || t.action === "TAKE_PROFIT_STOP_LOSS") {
    if (t.collateralUsdDeltaMicro === null) return "the collateral it takes out of the position could not be read; taking collateral out raises the position's leverage, which this transaction does not show.";
    if (BigInt(t.collateralUsdDeltaMicro) > 0n) return `takes ${usd(t.collateralUsdDeltaMicro)} of collateral out of a position it does not close, which raises that position's leverage; the position's size and collateral are not in this transaction, so the new leverage cannot be bounded.`;
    return null;
  }
  if (t.action === "UPDATE_DECREASE_REQUEST" || t.action === "UPDATE_TPSL") return "changes a decrease or TP/SL placed earlier; whether that one takes collateral out of the position is not in this transaction, so its effect on the leverage cannot be bounded.";
  return null;
}

/** size ÷ input with two decimals, rounded down. */
function ratio(size: bigint, input: bigint): string {
  const hundredths = (size * 100n) / input;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}`;
}

/**
 * Why an order could be missing from `decoded.trades`: a venue instruction Presign could not decode, or a call into
 * another program whose own calls are unknown because nothing was simulated. Empty when every order would be seen.
 */
export function tradeCoverage(decoded: DecodedTransaction): string[] {
  const gaps: string[] = [];
  for (const ix of [...decoded.instructions, ...decoded.innerInstructions]) {
    const venue = VENUE_PROGRAMS[ix.programId];
    if (!venue || (ix.parsed && ix.type.startsWith(venue.prefix))) continue;
    const where = ix.parentIndex === undefined ? `Instruction #${ix.index}` : `A call inside instruction #${ix.parentIndex}`;
    gaps.push(`${where} calls ${venue.name}, but Presign could not decode it; it could place an order.`);
  }
  if (decoded.innerInstructionsSource === "NONE") {
    for (const ix of decoded.instructions) {
      if (ix.programTrust === "core" || VENUE_PROGRAMS[ix.programId]) continue;
      gaps.push(`Instruction #${ix.index} calls ${programInfo(ix.programId).name} (${ix.programId}); without a simulation its own calls are unknown, so an order placed through it would not be seen.`);
    }
  }
  return [...new Set(gaps)];
}

/**
 * One check per configured trading limit. `gaps` make every one of them unverifiable. `orderTimeMs`: when the orders
 * execute (see judgePriceLimit); null when unknown.
 */
export function evaluateTrading(trading: Trading, trades: TradeIntent[], gaps: string[], orderTimeMs: number | null): PolicyCheck[] {
  const checks: PolicyCheck[] = [];
  const perps = trades.filter((t): t is PerpOrder => t.kind === "perp-order");
  const predictions = trades.filter((t): t is PredictionOrder => t.kind === "prediction-order");
  // Phoenix orders are read (lib/trade/phoenix.ts) but not measured against these limits: their size is in lots of an
  // asset Presign prices nowhere, and their leverage depends on the account's collateral. Each limit an order could
  // break is unverifiable for it, never met.
  const phoenix = trades.filter((t): t is PhoenixIntent => t.kind === "phoenix" && PHOENIX_ORDERS.has(t.action));
  const phoenixUnknown = (c: Check, why: string) => {
    for (const t of phoenix) {
      c.applicable = true;
      c.unknown(`${at(t)}: ${why}`);
    }
  };
  // DFlow swaps (World and Kalshi bets, token swaps) are read up to the least output, never a price per share, a market
  // price or the input token's dollar value. Each limit they could break is unverifiable for them, never met.
  const dflow = trades.filter((t): t is DFlowSwap => t.kind === "dflow-swap");
  const dflowUnknown = (c: Check, why: string) => {
    for (const t of dflow) {
      c.applicable = true;
      c.unknown(`${at(t)}: ${why}`);
    }
  };
  const start = (rule: ConstructorParameters<typeof Check>[0]) => {
    const c = new Check(rule);
    for (const g of gaps) c.unknown(g);
    return c;
  };

  if (trading.venues) {
    const allowed = new Set<string>(trading.venues);
    const c = start("tradingVenues");
    for (const t of trades) {
      c.applicable = true;
      if (!allowed.has(t.venue)) c.violate(`${at(t)}: ${VENUE_NAME[t.venue]} is not an allowed venue.`);
    }
    checks.push(c.done());
  }

  if (trading.perpMarkets) {
    const allowed = new Set<string>(trading.perpMarkets);
    const c = start("tradingPerpMarkets");
    for (const t of perps) {
      if (!ADDS_EXPOSURE.has(t.action)) continue;
      c.applicable = true;
      if (t.market === null) c.unknown(`${at(t)}: the market could not be identified from the order's accounts.`);
      else if (!allowed.has(t.market)) c.violate(`${at(t)}: ${t.market} is not an allowed market.`);
    }
    phoenixUnknown(c, "Phoenix markets are not matched against the allowed perps markets.");
    checks.push(c.done());
  }

  if (trading.maxLeverage !== undefined) {
    const max = trading.maxLeverage;
    const maxTenths = BigInt(Math.round(max * 10));
    const c = start("tradingMaxLeverage");
    for (const t of perps) {
      if (!ADDS_EXPOSURE.has(t.action)) {
        const why = raisesLeverageOf(t);
        if (why) {
          c.applicable = true;
          c.unknown(`${at(t)}: ${why}`);
        }
        continue;
      }
      c.applicable = true;
      if (t.action === "UPDATE_LIMIT_ORDER") {
        c.unknown(`${at(t)}: changes a limit order placed earlier; its collateral is not in this transaction, so its leverage cannot be bounded.`);
        continue;
      }
      const bound = inputUsdBound(t);
      if (t.sizeUsdMicro === null || !bound || bound.usdMicro <= 0n) {
        c.unknown(`${at(t)}: its bytes give no bound on its leverage (the input is missing, another asset, or has no price limit to value it at).`);
        continue;
      }
      const size = BigInt(t.sizeUsdMicro);
      if (size * 10n > maxTenths * bound.usdMicro) c.violate(`${at(t)}: opens at ${ratio(size, bound.usdMicro)}x or more (${usd(size)} on ${usd(bound.usdMicro)}, ${bound.basis}); the policy allows at most ${max}x.`);
      else if (!bound.exact) c.unknown(`${at(t)}: at least ${ratio(size, bound.usdMicro)}x with the ${bound.basis}; a fill at a lower price means higher leverage, so ${max}x cannot be confirmed.`);
    }
    phoenixUnknown(c, "a Phoenix order's leverage depends on the trader account's collateral, which is not in this transaction.");
    checks.push(c.done());
  }

  if (trading.maxPerpSizeUsd !== undefined) {
    const limit = toRawUnits(trading.maxPerpSizeUsd, 6);
    const c = start("tradingMaxPerpSizeUsd");
    for (const t of perps) {
      if (!ADDS_EXPOSURE.has(t.action)) continue;
      c.applicable = true;
      if (t.sizeUsdMicro === null) c.unknown(`${at(t)}: the size it adds could not be read.`);
      else if (BigInt(t.sizeUsdMicro) > limit) c.violate(`${at(t)}: adds ${usd(t.sizeUsdMicro)} of position size; the policy allows at most ${usd(limit)} per order.`);
    }
    phoenixUnknown(c, "a Phoenix order's size is in lots of the asset, which Presign does not price.");
    checks.push(c.done());
  }

  if (trading.maxStakeUsd !== undefined) {
    const limit = toRawUnits(trading.maxStakeUsd, 6);
    const c = start("tradingMaxStakeUsd");
    for (const t of perps) {
      if (t.action !== "INCREASE" && t.action !== "LIMIT_ORDER") continue;
      c.applicable = true;
      // No amount in the bytes is not "nothing goes in": an instantIncreasePosition without one takes what reached its
      // funding account earlier in the transaction (a pre-swap that could not be linked, for one). Only an explicit
      // amount counts, zero included.
      if (!t.input) {
        c.unknown(`${at(t)}: names no collateral amount (the program then takes what reached its funding account earlier in the transaction) and no pre-swap could be linked to it, so what it puts in could not be read.`);
        continue;
      }
      if (BigInt(t.input.amountRaw) === 0n) continue; // zero of any token
      const bound = inputUsdBound(t);
      if (!bound) c.unknown(`${at(t)}: what it puts in could not be valued in dollars from its bytes.`);
      else if (bound.usdMicro > limit) {
        if (bound.exact) c.violate(`${at(t)}: puts in ${usd(bound.usdMicro)} (${bound.basis}); the policy allows at most ${usd(limit)} per order.`);
        else c.unknown(`${at(t)}: puts in up to ${usd(bound.usdMicro)} (${bound.basis}); whether that is above ${usd(limit)} depends on the fill price.`);
      }
    }
    for (const t of predictions) {
      if (t.action !== "BUY") continue;
      c.applicable = true;
      if (!t.settlementMint || !STABLE_6DP.has(t.settlementMint)) c.unknown(`${at(t)}: it is paid in a token Presign does not count in dollars.`);
      else if (BigInt(t.depositAmountRaw) > limit) c.violate(`${at(t)}: pays ${usd(t.depositAmountRaw)}; the policy allows at most ${usd(limit)} per order.`);
    }
    phoenixUnknown(c, "a Phoenix order draws on the trader account's collateral, not on an amount it states.");
    dflowUnknown(c, "it is paid in a token Presign does not count in dollars, and the instruction does not name that token.");
    checks.push(c.done());
  }

  if (trading.requirePriceLimit) {
    const c = start("tradingRequirePriceLimit");
    for (const t of perps) {
      if (!FILLS_AT_MARKET.has(t.action)) continue;
      c.applicable = true;
      // A limit counts only when compared with a current market price (signed by Pyth in the transaction, or Jupiter's
      // oracle account read at analysis): any other number can sit just short of the "any price" value (push security
      // review, 2026-12-03).
      const j = judgePriceLimit(t, orderTimeMs);
      if (j.kind === "unbounded") c.violate(`${at(t)}: accepts any price (its slippage limit is ${(t.action === "INCREASE") === (t.side === "LONG") ? "the largest possible value" : "zero"}).`);
      else if (j.kind === "unreadable") c.unknown(`${at(t)}: no price limit could be read from its bytes.`);
      else if (j.kind === "no-reference") c.unknown(`${at(t)}: its price limit of ${usd(t.priceLimitMicroUsd!)} cannot be judged: ${j.why}.`);
      else if (j.kind === "beyond") c.violate(`${at(t)}: its price limit of ${usd(t.priceLimitMicroUsd!)} accepts a fill ${percentOf(j.worseBps)} worse than ${referenceLabel(j.reference, true)}; a limit more than ${percentOf(BigInt(PRICE_LIMIT.bandBps))} from it protects nothing.`);
    }
    for (const t of predictions) {
      c.applicable = true;
      if (t.action === "SELL") c.unknown(`${at(t)}: the program carries a price field on sells, but what it means there is not documented, so a minimum price cannot be confirmed.`);
      else if (BigInt(t.priceLimitMicroUsd) >= ONE_DOLLAR_MICRO) c.violate(`${at(t)}: may pay up to ${usd(t.priceLimitMicroUsd)} per contract, and a contract pays at most $1, so the limit stops nothing.`);
    }
    for (const t of phoenix) {
      c.applicable = true;
      if (t.priceLimitUnbounded === true) c.violate(`${at(t)}: accepts any price (no limit, a buy limit of the largest possible value or a sell limit of zero).`);
      else c.unknown(`${at(t)}: Presign has no current Phoenix market price to judge its limit against.`);
    }
    // The least output is the builder's own quote less the slippage: no market price to judge it against, so a bound
    // is never confirmed. No bound at all (100% slippage, no per-leg minimums) breaks the rule outright.
    for (const t of dflow) {
      c.applicable = true;
      const slip = dflowSlippageBps(t);
      if (slip.bps >= 10_000 && !t.legMinimums) c.violate(`${at(t)}: accepts any output${slip.kalshi ? " on its Kalshi order" : ""} (slippage of ${slip.bps / 100}%, no per-leg minimums).`);
      else c.unknown(`${at(t)}: its least output comes from the app's own quote, and Presign has no market price to judge it against${t.prediction ? " (nor a price per share or what a winning share pays)" : ""}.`);
    }
    checks.push(c.done());
  }

  if (trading.maxIntegratorFeeBps !== undefined) {
    const max = trading.maxIntegratorFeeBps;
    const c = start("tradingMaxIntegratorFeeBps");
    for (const t of predictions) {
      c.applicable = true;
      if (t.integrator === null && t.integratorFeeBps === null) continue; // no front end takes a cut
      if (t.integratorFeeBps === null) c.unknown(`${at(t)}: names a front end (${t.integrator}) whose fee could not be read.`);
      else if (t.integratorFeeBps > max) c.violate(`${at(t)}: gives ${t.integratorFeeBps / 100}% to front end ${t.integrator ?? "unknown"}; the policy allows at most ${max / 100}%.`);
    }
    for (const t of phoenix) {
      if (t.via !== "flight") continue;
      c.applicable = true;
      c.unknown(`${at(t)}: placed through Phoenix's Flight proxy, whose front-end (builder) fee is set outside this transaction.`);
    }
    for (const t of dflow) {
      if (t.platformFeeBps === 0 && t.feeTransfersRaw.length === 0) continue;
      c.applicable = true;
      if (t.platformFeeBps > max) c.violate(`${at(t)}: gives ${t.platformFeeBps / 100}% of the output to the app that built it; the policy allows at most ${max / 100}%.`);
      // Fixed fee transfers are raw amounts of a token the instruction does not name: not a share Presign can compare.
      if (t.feeTransfersRaw.length > 0) c.unknown(`${at(t)}: also pays ${t.feeTransfersRaw.length === 1 ? "a fixed fee" : `${t.feeTransfersRaw.length} fixed fees`} (${t.feeTransfersRaw.join(", ")} raw units) out of its input, which cannot be compared with a percentage.`);
    }
    checks.push(c.done());
  }

  return checks;
}
