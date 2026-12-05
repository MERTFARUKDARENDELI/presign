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

/** What a Phoenix Perps instruction asks the exchange to do for a trader. */
export type PhoenixAction =
  | "ORDER"
  | "MULTI_ORDER"
  | "TRIGGER_ORDER"
  | "CANCEL"
  | "DEPOSIT"
  | "WITHDRAW"
  | "TRANSFER_COLLATERAL"
  | "DELEGATE"
  | "REGISTER";

/** One price level of a Phoenix order: a single order, or one leg of a multi-limit order. */
export interface PhoenixOrderLeg {
  side: "BUY" | "SELL";
  /** Limit price in ticks; null for an immediate-or-cancel order that names none (it fills at any price). */
  priceTicks: string | null;
  /** The same limit in micro-USD per unit of the asset; null when the market is not in PHOENIX_MARKETS or no limit. */
  priceMicroUsd: string | null;
  /** Size in base lots (0 for an immediate-or-cancel order sized in quote lots only). */
  sizeBaseLots: string;
}

/** A trigger (stop-loss / take-profit) a Phoenix instruction places. Prices in ticks and, when known, micro-USD. */
export interface PhoenixTrigger {
  /** Fires when the market price goes above or below `triggerTicks`. */
  direction: "ABOVE" | "BELOW";
  side: "BUY" | "SELL";
  orderKind: "IOC" | "LIMIT";
  triggerTicks: string;
  executionTicks: string;
  triggerMicroUsd: string | null;
  executionMicroUsd: string | null;
}

/**
 * A Phoenix Perps instruction a trader signs (lib/trade/phoenix.ts): an order, a cancel, a trigger, a collateral move, a
 * grant of trading authority. Read from the instruction bytes and the accounts it names; prices and sizes stay in the
 * exchange's own units, converted only for a market in PHOENIX_MARKETS.
 */
export interface PhoenixIntent {
  kind: "phoenix";
  venue: "phoenix-perps";
  /** Top-level instruction index; for a CPI, the top-level instruction that invoked it. */
  instruction: number;
  cpi?: boolean;
  /** The program called: Phoenix (production or beta), or Ember, which swaps USDC and Phoenix's USD token. */
  program: string;
  /**
   * "flight": wrapped in Phoenix's Flight proxy (proxy_instruction), which forwards the Phoenix instruction it carries.
   * "ember": Ember's own deposit (USDC in) or withdraw (USDC out).
   */
  via: "phoenix" | "flight" | "ember";
  /** Phoenix's instruction name, e.g. "place_market_order". */
  instructionName: string;
  action: PhoenixAction;
  /** The signer the instruction acts for (trader, trader wallet or permission authority). null when unresolved. */
  owner: string | null;
  traderAccount: string | null;
  /**
   * True when `traderAccount` is the program address ["trader", owner, [pda index, subaccount]] for a small index;
   * null when not found that way (a delegated authority's, or a larger index). Never false: absence proves nothing.
   */
  traderAccountIsOwners: true | null;
  /** The market's symbol ("ETH"); null when the orderbook is not in PHOENIX_MARKETS or the action names none. */
  market: string | null;
  orderbook: string | null;
  orderType: "MARKET" | "LIMIT" | "POST_ONLY" | null;
  /** The orders placed: one leg, or several for a multi-limit order. Empty for anything that places none. */
  legs: PhoenixOrderLeg[];
  /** An immediate-or-cancel order's quote budget (quote lots = micro-USD); null when it names none. */
  quoteLotsBudget: string | null;
  /**
   * True when a market order cannot be stopped by its price: it names no limit, or a buy limit of u64::MAX / a sell
   * limit of 0. False when it carries a finite limit; null when it places no market order.
   */
  priceLimitUnbounded: boolean | null;
  reduceOnly: boolean | null;
  triggers: PhoenixTrigger[];
  /** Collateral moved, raw units of `mint` (6 decimals). null when none, when unstated or when it could not be read. */
  amountRaw: string | null;
  /** Phoenix's USD token for Phoenix itself, USDC for Ember. */
  mint: string | null;
  /** The token account a deposit takes from or a withdrawal pays to. */
  tokenAccount: string | null;
  /** Whether `tokenAccount` is the owner's associated token account for `mint`. null when unknown. */
  tokenAccountIsOwnerAta: boolean | null;
  /** Who receives trading authority (delegate_trader's new position authority, set_permission's user). */
  delegate: string | null;
  /** set_permission's permission bits, as a decimal string. */
  permissionBits: string | null;
  /** A permission account the instruction acts through (a delegated signer's). */
  permissionAccount: string | null;
  /** Where a collateral transfer moves collateral to (transfer_collateral's destination, child_to_parent's parent). */
  destinationTraderAccount: string | null;
  /** true when that destination is one of the owner's trader accounts; null when it could not be shown to be. */
  destinationIsOwners: true | null;
}

/**
 * A swap through DFlow's order router (lib/trade/dflow.ts): a spot trade, or a prediction-market bet that DFlow routes
 * (World's WorldPredictionMarketSwap, Kalshi's OpenPredictionsOrder). Read from the instruction bytes and the accounts
 * it names; amounts are raw units of their tokens. The input token is not named by the instruction (it is in the
 * actions' own accounts), so what leaves the wallet is the simulation's to show.
 */
export interface DFlowSwap {
  kind: "dflow-swap";
  venue: "dflow";
  /** Top-level instruction index; for a CPI, the top-level instruction that invoked it. */
  instruction: number;
  cpi?: boolean;
  /** "swap", "swap2", "swap_with_destination", … (the program's own name). */
  instructionName: string;
  /** The signer whose tokens the swap spends (user_token_authority). null when unresolved. */
  owner: string | null;
  /**
   * Where the output goes. "user": the owner's own token account. "token-account": a token account the instruction
   * names, owned by `destinationAuthority`. "native": SOL paid to `destinationAccount`.
   */
  destination: "user" | "token-account" | "native";
  destinationAccount: string | null;
  /** The wallet that owns the output: the destination token account's authority, or the native destination itself. */
  destinationAuthority: string | null;
  /** Output token, when the instruction names it (with_destination variants; wrapped SOL for native). */
  destinationMint: string | null;
  /** Quoted output after the platform fee, raw units of the output token. */
  quotedOutRaw: string;
  slippageBps: number;
  /** quoted × (10,000 − slippage) ÷ 10,000, rounded down: the least output the swap's own fields accept. */
  minOutRaw: string;
  /** Share of the output paid to the integrating app (platform fee), basis points. */
  platformFeeBps: number;
  /** swap2 only: the cap, in percent, on the fee taken from output above the quote. */
  positiveSlippageFeeLimitPct: number | null;
  /** The route's actions in order, by variant name ("WhirlpoolsSwap", "TransferFee", …). */
  actions: string[];
  /** True when the route sets per-leg minimum prices or outputs, which bound legs beyond `minOutRaw`. */
  legMinimums: boolean;
  /** Fees the route transfers from the input (TransferFee actions), raw units of the input token. */
  feeTransfersRaw: string[];
  /**
   * The prediction-market trade the route makes. "world": World's market, putting in `amountInRaw` of the input token
   * (CASH when buying shares, the shares when selling them for CASH; the same action does both). "kalshi": an
   * OpenPredictionsOrder; `orderOutcome` is the byte as carried, its
   * meaning is not documented in the IDL. null for a plain swap.
   */
  prediction:
    | { market: "world"; amountInRaw: string; candidates: string[] }
    | { market: "kalshi"; quotedOutRaw: string; slippageBps: number; orderOutcome: number }
    | null;
}

export type TradeIntent = PredictionOrder | PerpOrder | PhoenixIntent | DFlowSwap;
