/**
 * Trade Guard: what a trading instruction asks for, read from its bytes alone.
 *
 * Amounts are raw decimal strings, never floats. "Micro-USD" is 1e-6 USD, the unit trading venues use for prices.
 * Nothing here is a market price, a fill or an outcome: those come from simulation or from the venue, and a rule
 * that needs one says so instead of assuming it.
 */

/** A buy or sell order for YES/NO contracts on Jupiter's prediction market program. */
export interface PredictionOrder {
  kind: "prediction-order";
  venue: "jupiter-prediction";
  /** Top-level instruction index; for a CPI, the top-level instruction that invoked it. */
  instruction: number;
  /** True when a program placed the order via CPI. */
  cpi?: boolean;
  /**
   * "createOrder2" is what Jupiter's Prediction API builds today. It is not in the program's published IDL; its
   * layout was verified against orders the API returned and orders executed on mainnet.
   * "createOrder" is the older instruction that the published IDL describes.
   */
  instructionName: "createOrder" | "createOrder2";
  /** null when the account comes from a lookup table that could not be resolved. */
  owner: string | null;
  payer: string | null;
  /** Market id exactly as the instruction carries it. Jupiter's API puts a 32-character hash here, not "POLY-…". */
  marketId: string;
  externalOrderId: string;
  side: "YES" | "NO";
  action: "BUY" | "SELL";
  orderType: "MARKET" | "LIMIT";
  /** Raw contract quantity from the instruction. */
  contractsRaw: string;
  /**
   * "micro": 1,000,000 = one contract (createOrder2, checked against the API's contractsMicro).
   * "unverified": the older createOrder; its unit was not checked, so no payout is derived from it.
   */
  contractUnit: "micro" | "unverified";
  /**
   * The instruction's max_fill_price_usd field, in micro-USD per contract. For a BUY this is the highest price the
   * order may fill at. For a SELL the program carries the same field; its meaning there is not documented.
   */
  priceLimitMicroUsd: string;
  /** Settlement tokens moved into the order (raw units of `settlementMint`). Zero for a sell. */
  depositAmountRaw: string;
  settlementMint: string | null;
  /** BUY with micro units: contracts × $1, the most a winning position can pay out (micro-USD). Otherwise null. */
  maxPayoutMicroUsd: string | null;
  /** A front end that takes a cut of the order. null when the order names none. */
  integrator: string | null;
  integratorFeeBps: number | null;
  /** Account the program reads to see whether the market is already resolved (createOrder2 only). */
  marketResult: string | null;
}

/** What a Jupiter Perpetuals instruction asks the program to do with a position. */
export type PerpAction =
  | "INCREASE"
  | "DECREASE"
  | "LIMIT_ORDER"
  | "TAKE_PROFIT_STOP_LOSS"
  | "UPDATE_LIMIT_ORDER"
  | "UPDATE_TPSL"
  | "UPDATE_DECREASE_REQUEST";

/** An order on Jupiter Perpetuals (the JLP pool): open, grow, shrink or close a leveraged position, or set a trigger. */
export interface PerpOrder {
  kind: "perp-order";
  venue: "jupiter-perps";
  /** Top-level instruction index; for a CPI, the top-level instruction that invoked it. */
  instruction: number;
  cpi?: boolean;
  /** The program's instruction name, e.g. "instantIncreasePosition". */
  instructionName: string;
  action: PerpAction;
  owner: string | null;
  /** The traded asset ("SOL", "ETH", "BTC"), from the position's custody account; null when not one of the pool's. */
  market: string | null;
  marketCustody: string | null;
  side: "LONG" | "SHORT" | null;
  /**
   * "instruction": the instruction states the side. "position-account": derived from the position address, which the
   * program computes from owner, pool, custody, collateral custody and the side byte. null: neither was available.
   */
  sideSource: "instruction" | "position-account" | null;
  /** Asset that backs the position (the collateral custody's), e.g. "SOL" for a SOL long, "USDC" for a short. */
  collateralAsset: string | null;
  /** Change in position size, micro-USD. 0 with `entirePosition` means the whole position. */
  sizeUsdMicro: string | null;
  /** Collateral taken out (decreases), micro-USD. */
  collateralUsdDeltaMicro: string | null;
  entirePosition: boolean | null;
  /** What the user puts in for an increase or limit order: raw units of `mint`. */
  input: { mint: string | null; amountRaw: string; source: "collateralTokenDelta" | "preSwapAmountIn" } | null;
  /** Top-level instruction that takes `input` from the owner: the order's own, or the pre-swap that funds it. */
  inputInstruction: number | null;
  /** The worst price the order accepts, micro-USD (max when buying, min when selling). */
  priceLimitMicroUsd: string | null;
  /** True when that limit cannot stop any fill: u64::MAX when buying, 0 when selling. null when unknown. */
  priceLimitUnbounded: boolean | null;
  /**
   * The market price the limit is judged against (lib/trade/price-limit.ts): the most recent one the transaction
   * carries signed by Pyth (lib/trade/pyth-lazer.ts), else, for a transaction about to be signed, the price in
   * Jupiter's own oracle account read at analysis (lib/trade/doves-price.ts); null when there is neither. Whether it is
   * current depends on when the order executes, so it is judged with that time, never here.
   */
  priceReference: PriceReference | null;
  triggerPriceMicroUsd: string | null;
  triggerAboveThreshold: boolean | null;
  /** Where a decrease, close or TP/SL pays out. */
  receivingAccount: string | null;
  desiredMint: string | null;
  /** Whether `receivingAccount` is the owner's associated token account for `desiredMint`. null when unknown. */
  receivingAccountIsOwnerAta: boolean | null;
  /**
   * A floor on the leverage this order opens with, one decimal (e.g. "92.9"). It is size ÷ an upper bound on the
   * input's dollar value, so the real leverage is never lower. null when the bytes give no such bound.
   */
  leverageAtLeast: string | null;
  /** How the input was valued for `leverageAtLeast`. */
  leverageBasis: string | null;
}

/**
 * A market price to judge a perps limit against. "pyth-lazer": carried in the transaction, signed by Pyth's trusted key
 * (lib/trade/pyth-lazer.ts). "jupiter-doves": the price in the Doves oracle account the market's JLP custody names,
 * the one Jupiter Perps fills orders at, read from the chain at analysis (lib/trade/doves-price.ts).
 */
export interface PriceReference {
  source: "pyth-lazer" | "jupiter-doves";
  /** Top-level Ed25519 instruction whose check covers the signed price (pyth-lazer). */
  instruction: number | null;
  /** The oracle account read (jupiter-doves). */
  account: string | null;
  /** Pyth Lazer feed id (pyth-lazer). */
  feedId: number | null;
  market: string;
  priceMicroUsd: string;
  /** When the oracle published the price, ms since the epoch (signed payload; the account's own timestamp). */
  publishedAtMs: number;
  /** The key that signed it (pyth-lazer). */
  signer: string | null;
}

export type TradeIntent = PredictionOrder | PerpOrder;
