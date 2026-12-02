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

export type TradeIntent = PredictionOrder;
