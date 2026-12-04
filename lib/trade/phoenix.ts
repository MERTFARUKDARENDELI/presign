import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { PHOENIX_MARKETS, type PhoenixMarket } from "./phoenix-markets";
import type { PhoenixAction, PhoenixIntent, PhoenixOrderLeg, PhoenixTrigger } from "./types";

/**
 * Phoenix Perps ("Phoenix Eternal", Ellipsis Labs): an on-chain order-book perpetuals exchange, and the two programs its
 * retail flow goes through: Ember, which swaps USDC for Phoenix's USD token (PhUSD) and back, and Flight, a proxy that
 * forwards a Phoenix instruction it carries.
 *
 * Source: Phoenix's SDK, Ellipsis-Labs/rise-public at eee611d2 (2026-12-04): instruction names and discriminators
 * (sha256("global:<name>")[..8], rust/ix/src/discriminants.rs), argument layouts (Borsh, rust/ix/src/*.rs) and account
 * lists (the SDK's instruction builders). Every layout read here was checked against the SDK's own test vectors and
 * against transactions executed on mainnet (tests/unit/phoenix.test.ts, tests/fixtures/phoenix-perps-2026-12-04.json).
 *
 * The bytes say what a trader asks for; they do not say what the exchange does with it. The programs keep trust
 * "unknown" (lib/solana/constants.ts), so the rules about what only a simulation can show still apply to them.
 */

export const PHOENIX_PROGRAM_ID = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
export const PHOENIX_BETA_PROGRAM_ID = "phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf";
export const PHOENIX_EMBER_PROGRAM_ID = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
export const PHOENIX_FLIGHT_PROGRAM_ID = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
/** The log authority each Phoenix program logs events through (a self-call with it as the only account). */
export const PHOENIX_LOG_AUTHORITIES: Readonly<Record<string, string>> = {
  [PHOENIX_PROGRAM_ID]: "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS",
  [PHOENIX_BETA_PROGRAM_ID]: "8Q1zeC7qAPUhJ2ncHAW8N1TGcpMVDsSxdSBPLaE8G2ab",
};
/** Phoenix's USD token (the exchange's collateral), as Phoenix's API names it (canonicalMint). 6 decimals. */
export const PHOENIX_USD_MINT = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const U64_MAX = 18_446_744_073_709_551_615n;

/** Every Phoenix instruction, keyed by the hex of its discriminator (rust/ix/src/discriminants.rs). */
export const PHOENIX_IX: Readonly<Record<string, string>> = {
  "8ff19a4f74e2ff90": "rebirth",
  "2989b97e458bfe37": "add_market",
  "5a76c0fcc0632791": "place_market_order",
  a02315eb6eb6f541: "place_market_order_delegated",
  "6cb021ba92e501c5": "place_limit_order",
  ecd0ddac8de28154: "place_multi_limit_order",
  "406f28d202b126b2": "place_multi_limit_order_v2",
  eacc7e5ede168d18: "cancel_orders_by_id",
  "1ad1f4fd3bafe336": "cancel_up_to",
  "62bf4bdc732847ed": "cancel_all",
  c900bc7f29375030: "force_cancel_all",
  e5658ff996afafdb: "market_closed_force_cancel_all",
  "2937d9235c482aee": "force_cancel_risk_increasing",
  "930de03df8ea40a4": "force_cancel_after_hours",
  "0d16ddead3a5ac02": "authorized_force_cancel",
  "7a9f0c9f906ce1f1": "authorized_force_cancel_by_id",
  f1241d6fd01f68d9: "withdraw_funds",
  ca5e5e2a9be35861: "withdraw_funds_with_fee",
  ca2734d33514fa58: "deposit_funds",
  de84b97b7f6b061f: "claim_authority",
  "52fbe99c0c34b8ca": "claim_fees",
  a0cb25e5e17781ec: "name_successor",
  dd7fe029b1917e08: "change_market_status",
  d466c8768aa2e4a5: "change_exchange_status",
  cfaa111535235897: "set_trader_capabilities_delegated",
  e428d38b27d47471: "consume_withdraw_queue",
  "4bf3e0a701053320": "register_trader",
  aef83f23e1ec13cc: "realloc_trader",
  "9da33f1bf248fb61": "transfer_collateral",
  ded6450f74737925: "authorized_transfer_collateral",
  "9293e12f33407001": "create_escrow_account",
  "74a4ecccbb84c3db": "create_escrow_request",
  b6293ee3e4af1689: "accept_escrow_request",
  ca1aa3ef20085502: "cancel_escrow_request",
  d538565d2267a063: "upsert_escrow_request",
  "1eb0a04ffc75f13a": "register_spline",
  "2df561b8c8938e49": "update_commodity_market_state",
  "2d9bc83425d6bb8c": "update_spline_price",
  "99a2c0c9bc581ee0": "update_spline_price_with_metadata",
  f15b8baa1229cb16: "update_spline_parameters",
  a4000efa3ac61918: "update_oracle_prices_with_ordering",
  "6538a3fa4923735b": "update_perp_isolated_only",
  "6edff46322536179": "update_perp_leverage_tiers",
  "0b87a86d83cd89e4": "update_perp_liquidation_fee",
  c7128850ca4c6eeb: "update_global_liquidation_fee",
  "1bbb50c3328921db": "update_perp_liquidation_margin_tolerance",
  dd3f02c72cf17cde: "update_perp_max_liquidation_size",
  "08f2d1cc4f911825": "update_perp_risk_factors",
  "4b897405507b6bb1": "update_perp_open_interest_cap",
  "71d6e2fe93095edc": "update_perp_upnl_risk_factor",
  fc200a58eef5683b: "update_perp_upnl_risk_factor_for_withdrawals",
  "5806b9cd761c81f2": "update_perp_cancel_risk_factor",
  fe560d5e2be0a0e2: "update_perp_mark_price_parameters",
  b6e939cdaea849ed: "update_trader_fees",
  bb2479ab8313f375: "update_market_fees",
  f98b522c7e4285dc: "update_trader_state",
  bf482dbed6fab6d5: "set_trader_capability",
  bbf692b68dd82401: "update_withdraw_rate_limits",
  "57d1e1845b97f984": "update_withdraw_parameters",
  afe48912af46dca5: "update_authorities",
  fbf1b86c46467fc6: "liquidate_via_market_order",
  "39dad744ae17cc7f": "liquidation_transfer",
  "70ae20785d710aa1": "close_matched_positions",
  "8de6d6f209d1cfaa": "log",
  "0b25dd01cd7819e6": "initialize_arena",
  "9b41a24fd3ddc5a8": "remove_empty_arena",
  "3c5d33c5b62aaa1a": "remove_oracle",
  a4405bd289bd8726: "remove_all_oracles",
  beb61aa49cdd0800: "create_permission",
  "467e29c2f5bd8008": "set_permission",
  "23193944ff1aa1e5": "set_permission_delegated",
  "00fe1664eec576b5": "deactivate_spline",
  ec2ea442eb5ca289: "place_stop_loss",
  "267a5a5ab6f10704": "execute_stop_loss",
  "78c90a660c096f7e": "cancel_stop_loss",
  "72e673aa424f13ac": "force_cancel_stop_loss",
  "65c368687414dfbc": "update_funding_parameters",
  "3364b1738b87f78b": "transfer_collateral_child_to_parent",
  "9faa1cbe1abd1e9a": "withdraw_to_target_leverage",
  c4795efd8b2afc93: "uncross_crank",
  "805f66a992cdf85e": "clear_expired_orders",
  af89d90beb279613: "sync_parent_to_child",
  "03a4c06a775b7ae0": "delegate_trader",
  "03f9759eed1f5a99": "update_trader_preference_bits",
  "745221b57990f9e3": "revoke_permission",
  "589af8ba300e7bf4": "close_market",
  "5ab11158550bb160": "tombstone_market",
  "1bdedde9880ffed2": "settle_closed_market_position",
  "9211fc74de713466": "delete_tombstoned_market",
  f70786cbb5479947: "log_event_lengths",
  c906703de70f39f8: "create_conditional_orders_account",
  "416c53814cc15c8f": "place_position_conditional_order",
  "52681933f83642b8": "cancel_conditional_order",
  "2b7588804896657a": "place_attached_conditional_order",
  "5f2d44a8e8dad25c": "place_limit_order_with_conditionals",
  "65d66e00bee2b1ec": "execute_conditional_orders",
  "87aaa622d0e65b40": "ping_conditional_orders",
  "8eadee7e4f133567": "cancel_all_plus_conditional",
  "603c057013900d6b": "update_spline_position_limits_config",
  "7ede2695cfa46cbb": "close_trader_account",
  d338ec61846a369c: "acknowledge_restart",
  "1b17ceffbe13e75c": "enable_feature",
  "9bdb2424ef801541": "sync_native",
  c968bb6950cc548a: "withdraw_native_sol",
  cc41d9ce38b44afc: "transfer_native_sol",
  "5aaf316a367308b9": "transfer_native_sol_from_child_to_parent",
  ad2cd10a68fa4032: "liquidate_native_sol",
  "5893b1ba81eaefe7": "swap_native",
  f83580d636a50d02: "sync_spot",
  e4297e047012dd70: "withdraw_spot",
  "8751d829fd49bfe0": "withdraw_spot_with_fee",
  ff7f00774d354d3a: "transfer_spot",
  "310400967e98a3e2": "transfer_spot_from_child_to_parent",
  "6b00802923e5fb12": "liquidate_spot",
  "777960886f00d7df": "swap_spot_with_usdc",
  ec96c5f936e75665: "swap_spot_with_sol",
  "466efd3358f2e71a": "swap_spot_with_spot",
};
export const EMBER_IX: Readonly<Record<string, string>> = { f223c68952e1f2b6: "deposit", b712469c946da122: "withdraw" };
/** Flight's proxy instructions (rust/ix/src/flight/proxy_instruction.rs). */
export const FLIGHT_IX: Readonly<Record<string, string>> = {
  "189a38686a082307": "proxy_instruction",
  e1ed657f8611a744: "proxy_instruction_with_fee_override",
  b3f1ade18fe6028e: "onboard_trader",
  "6dc76d244fef68ad": "register_builder",
  "2f7e9d5bb6403ade": "set_onboarder_signer",
  e8fdc3f794d449de: "update_fee",
};
/** Flight's onboard_trader accounts (rust/ix/src/flight/onboard_trader.rs); trader index buffers follow. */
const FLIGHT_ONBOARD = ["flightGlobalState", "phoenixProgram", "builderAuthority", "builderState", "onboarderSigner", "onboardingAuthority", "logAuthority", "globalConfiguration", "payer", "traderWallet", "traderAccount", "systemProgram", "onboardingPermission", "onboardingPermission2"];
/**
 * When Flight forwards an instruction to Phoenix, the call Phoenix records carries the forwarded bytes followed by a
 * few bytes Flight adds (seen on mainnet: 2 to 3; not described in the SDK). Up to this many are accepted as Flight's.
 */
export const FLIGHT_SUFFIX_MAX = 3;
/** Flight's own accounts before the Phoenix instruction's accounts it forwards. */
const FLIGHT_HEAD = ["flightGlobalState", "phoenixProgram", "builderAuthority", "builderTraderAccount", "builderState", "traderWallet"];

// ---------------------------------------------------------------------------------------------------------------
// Borsh reading. Every read is bounds-checked, enums and booleans must hold a defined value, and the arguments must use
// every byte of the instruction: anything else leaves the instruction named but not parsed.
// ---------------------------------------------------------------------------------------------------------------

class Reader {
  private pos = 0;
  constructor(private readonly d: Uint8Array) {}
  private need(n: number) {
    if (this.pos + n > this.d.length) throw new Error("short");
  }
  u8(): number {
    this.need(1);
    return this.d[this.pos++];
  }
  /** A one-byte enum whose value must be below `count`. */
  tag(count: number): number {
    const v = this.u8();
    if (v >= count) throw new Error("enum");
    return v;
  }
  bool(): boolean {
    return this.tag(2) === 1;
  }
  u32(): number {
    this.need(4);
    const v = Buffer.from(this.d.subarray(this.pos, this.pos + 4)).readUInt32LE(0);
    this.pos += 4;
    return v;
  }
  u64(): bigint {
    this.need(8);
    const v = Buffer.from(this.d.subarray(this.pos, this.pos + 8)).readBigUInt64LE(0);
    this.pos += 8;
    return v;
  }
  i64(): bigint {
    this.need(8);
    const v = Buffer.from(this.d.subarray(this.pos, this.pos + 8)).readBigInt64LE(0);
    this.pos += 8;
    return v;
  }
  skip(n: number) {
    this.need(n);
    this.pos += n;
  }
  option<T>(read: () => T): T | null {
    return this.bool() ? read() : null;
  }
  vec<T>(read: () => T): T[] {
    const n = this.u32();
    // Each element takes at least one byte: a length the data cannot hold is rejected before any allocation.
    if (n > this.d.length - this.pos) throw new Error("length");
    return Array.from({ length: n }, read);
  }
  end() {
    if (this.pos !== this.d.length) throw new Error("trailing");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------------------------------------------

/** t ticks in micro-USD per unit of the asset: t × tickSize × 10^baseLotsDecimals (rust/math/src/market_math.rs). */
export function ticksToMicroUsd(ticks: bigint, m: PhoenixMarket | undefined): string | null {
  if (!m) return null;
  const quoteLots = ticks * BigInt(m.tickSize);
  if (m.baseLotsDecimals >= 0) return (quoteLots * 10n ** BigInt(m.baseLotsDecimals)).toString();
  const div = 10n ** BigInt(-m.baseLotsDecimals);
  return quoteLots % div === 0n ? (quoteLots / div).toString() : null;
}

const MARKETS_BY_ASSET: ReadonlyMap<number, [string, PhoenixMarket]> = new Map(Object.entries(PHOENIX_MARKETS).map(([k, m]) => [m.assetId, [k, m]]));
const marketOf = (orderbook: string | null): PhoenixMarket | undefined => (orderbook && Object.hasOwn(PHOENIX_MARKETS, orderbook) ? PHOENIX_MARKETS[orderbook] : undefined);

// ---------------------------------------------------------------------------------------------------------------
// Argument layouts
// ---------------------------------------------------------------------------------------------------------------

const SIDE = (t: number): "BUY" | "SELL" => (t === 0 ? "BUY" : "SELL"); // Side::Bid = 0, Side::Ask = 1

interface Packet {
  orderType: "MARKET" | "LIMIT" | "POST_ONLY";
  side: "BUY" | "SELL";
  priceTicks: bigint | null;
  sizeBaseLots: bigint;
  quoteLots: bigint | null;
  reduceOnly: boolean;
}

/** OrderPacket (rust/ix/src/order_packet.rs): PostOnly = 0, Limit = 1, ImmediateOrCancel = 2. */
function readPacket(r: Reader): Packet {
  const kind = r.tag(3);
  const side = SIDE(r.tag(2));
  const flags = () => {
    const f = r.u8();
    if (f !== 0 && f !== 128) throw new Error("flags"); // OrderFlags: None = 0, ReduceOnly = 128
    return f === 128;
  };
  if (kind === 0) {
    const price = r.u64();
    const size = r.u64();
    r.skip(16); // client order id
    r.bool(); // slide
    r.option(() => r.u64()); // last valid slot
    const reduceOnly = flags();
    r.bool(); // cancel existing
    return { orderType: "POST_ONLY", side, priceTicks: price, sizeBaseLots: size, quoteLots: null, reduceOnly };
  }
  if (kind === 1) {
    const price = r.u64();
    const size = r.u64();
    r.tag(3); // self-trade behavior
    r.option(() => r.u64()); // match limit
    r.skip(16);
    r.option(() => r.u64());
    const reduceOnly = flags();
    r.bool();
    return { orderType: "LIMIT", side, priceTicks: price, sizeBaseLots: size, quoteLots: null, reduceOnly };
  }
  const price = r.option(() => r.u64());
  const size = r.u64();
  const quote = r.option(() => r.u64());
  r.u64(); // min base lots to fill
  r.u64(); // min quote lots to fill
  r.tag(3);
  r.option(() => r.u64());
  r.skip(16);
  r.option(() => r.u64());
  const reduceOnly = flags();
  r.bool();
  return { orderType: "MARKET", side, priceTicks: price, sizeBaseLots: size, quoteLots: quote, reduceOnly };
}

/** TriggerOrderParams: direction (GreaterThan = 0, LessThan = 1), trade side, kind (IOC = 0, Limit = 1), prices in ticks. */
function readTrigger(r: Reader, m: PhoenixMarket | undefined): PhoenixTrigger {
  const direction = r.tag(2) === 0 ? "ABOVE" : "BELOW";
  const side = SIDE(r.tag(2));
  const orderKind = r.tag(2) === 0 ? "IOC" : "LIMIT";
  const trigger = r.u64();
  const execution = r.u64();
  return { direction, side, orderKind, triggerTicks: trigger.toString(), executionTicks: execution.toString(), triggerMicroUsd: ticksToMicroUsd(trigger, m), executionMicroUsd: ticksToMicroUsd(execution, m) };
}

/** A price no buy (u64::MAX) or sell (0) is ever stopped by. */
export const unboundedPrice = (side: "BUY" | "SELL", ticks: bigint | string | null) => ticks === null || (side === "BUY" ? BigInt(ticks) === U64_MAX : BigInt(ticks) === 0n);

// ---------------------------------------------------------------------------------------------------------------
// Account lists
// ---------------------------------------------------------------------------------------------------------------

/** Names for `n` accounts: a fixed head, a variable middle (trader index buffers), a fixed tail. */
function names(n: number, head: string[], tail: string[] = [], middle = "traderIndex"): string[] | null {
  if (n < head.length + tail.length) return null;
  const mid = Array.from({ length: n - head.length - tail.length }, (_, i) => `${middle}${i}`);
  return [...head, ...mid, ...tail];
}

const ORDER_HEAD = ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "traderAccount", "perpAssetMap"];
const ORDER_TAIL = ["orderbook", "splineCollection"];
const TRIGGER_TAIL = ["orderbook", "splineCollection", "positionAuthority", "conditionalOrders", "systemProgram"];

/** The account list of each instruction this module reads, for `n` accounts. null: not enough accounts. */
const ACCOUNTS: Readonly<Record<string, (n: number) => string[] | null>> = {
  place_market_order: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  place_limit_order: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  place_multi_limit_order: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  place_multi_limit_order_v2: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  cancel_orders_by_id: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  cancel_up_to: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  cancel_all: (n) => names(n, ORDER_HEAD, ORDER_TAIL),
  place_market_order_delegated: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "permissionAccount", "traderAccount", "perpAssetMap"], ORDER_TAIL),
  place_stop_loss: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "funder", "traderAccount", "perpAssetMap"], TRIGGER_TAIL),
  place_position_conditional_order: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "funder", "traderAccount", "perpAssetMap"], TRIGGER_TAIL),
  place_limit_order_with_conditionals: (n) => names(n, ORDER_HEAD, ["orderbook", "splineCollection", "payer", "conditionalOrders", "systemProgram"]),
  place_attached_conditional_order: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "traderAccount", "trader", "orderbook", "conditionalOrders", "payer"], ["systemProgram"]),
  cancel_stop_loss: (n) => (n === 8 ? ["phoenixProgram", "logAuthority", "globalConfiguration", "funder", "traderAccount", "trader", "stopLoss", "systemProgram"] : null),
  cancel_conditional_order: (n) => (n === 7 ? ["phoenixProgram", "logAuthority", "globalConfiguration", "traderAccount", "trader", "orderbook", "conditionalOrders"] : null),
  deposit_funds: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "traderTokenAccount", "traderAccount", "globalVault", "tokenProgram"], [], "remaining"),
  withdraw_funds: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "traderAccount", "perpAssetMap", "globalVault", "destinationTokenAccount", "tokenProgram"], ["withdrawQueue"]),
  withdraw_funds_with_fee: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "traderAccount", "perpAssetMap", "globalVault", "destinationTokenAccount", "tokenProgram"], ["withdrawQueue"]),
  transfer_collateral: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "sourceTraderAccount", "destinationTraderAccount", "perpAssetMap"], [], "remaining"),
  transfer_collateral_child_to_parent: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "childTraderAccount", "parentTraderAccount", "perpAssetMap"]),
  sync_parent_to_child: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "parentTraderAccount", "childTraderAccount"]),
  register_trader: (n) => (n === 7 ? ["phoenixProgram", "logAuthority", "globalConfiguration", "payer", "trader", "traderAccount", "systemProgram"] : null),
  delegate_trader: (n) => (n === 6 ? ["phoenixProgram", "logAuthority", "globalConfiguration", "trader", "traderAccount", "newPositionAuthority"] : null),
  create_permission: (n) => (n === 7 ? ["phoenixProgram", "logAuthority", "payer", "permissionAccount", "authority", "user", "systemProgram"] : null),
  set_permission: (n) => (n === 5 ? ["phoenixProgram", "logAuthority", "permissionAccount", "authority", "user"] : null),
  set_trader_capabilities_delegated: (n) => names(n, ["phoenixProgram", "logAuthority", "globalConfiguration", "authority", "permissionAccount", "traderAccount"]),
  create_conditional_orders_account: (n) => (n === 8 ? ["phoenixProgram", "logAuthority", "globalConfiguration", "payer", "traderWallet", "traderAccount", "conditionalOrdersAccount", "systemProgram"] : null),
};

// ---------------------------------------------------------------------------------------------------------------
// Owner checks
// ---------------------------------------------------------------------------------------------------------------

/** Trader accounts are ["trader", authority, [pda index, subaccount index]]; the SDK and the app use small indices. */
const PDA_INDICES = 4;
const SUBACCOUNTS = 16;
const traderCache = new Map<string, true | null>();

/** True when `traderAccount` is `owner`'s trader account for a small index; null otherwise (never false). */
export function isOwnersTraderAccount(program: string, owner: string | null, traderAccount: string | null): true | null {
  if (!owner || !traderAccount) return null;
  const k = `${program}:${owner}:${traderAccount}`;
  const hit = traderCache.get(k);
  if (hit !== undefined) return hit;
  let found: true | null = null;
  try {
    const p = new PublicKey(program);
    const o = new PublicKey(owner).toBuffer();
    for (let i = 0; i < PDA_INDICES && !found; i++) {
      for (let s = 0; s < SUBACCOUNTS && !found; s++) {
        if (PublicKey.findProgramAddressSync([Buffer.from("trader"), o, Buffer.from([i, s])], p)[0].toBase58() === traderAccount) found = true;
      }
    }
  } catch {
    found = null;
  }
  if (traderCache.size > 1000) traderCache.clear();
  traderCache.set(k, found);
  return found;
}

function ownerAta(mint: string, owner: string | null, account: string | null): boolean | null {
  if (!owner || !account) return null;
  try {
    return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true, new PublicKey(TOKEN_PROGRAM)).toBase58() === account;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------------------------------

export interface PhoenixDecode {
  type: string;
  parsed: boolean;
  accountNames: string[];
  info: Record<string, string | null>;
  intent: Omit<PhoenixIntent, "instruction" | "cpi"> | null;
}

type Draft = Omit<PhoenixIntent, "instruction" | "cpi">;

function draft(program: string, via: Draft["via"], instructionName: string, action: PhoenixAction): Draft {
  return {
    kind: "phoenix",
    venue: "phoenix-perps",
    program,
    via,
    instructionName,
    action,
    owner: null,
    traderAccount: null,
    traderAccountIsOwners: null,
    market: null,
    orderbook: null,
    orderType: null,
    legs: [],
    quoteLotsBudget: null,
    priceLimitUnbounded: null,
    reduceOnly: null,
    triggers: [],
    amountRaw: null,
    mint: null,
    tokenAccount: null,
    tokenAccountIsOwnerAta: null,
    delegate: null,
    permissionBits: null,
    permissionAccount: null,
    destinationTraderAccount: null,
    destinationIsOwners: null,
  };
}

/**
 * The market an instruction trades on, only when the account in the layout's orderbook slot is a known market, the next
 * account is that market's spline, and no other known market's pair appears anywhere in the list. Anything else (a decoy
 * pair elsewhere, a spline that does not match) leaves the market unknown rather than naming the wrong one.
 */
function confirmedMarket(accounts: Array<string | null>, pos: number): PhoenixMarket | undefined {
  const ob = pos >= 0 ? (accounts[pos] ?? null) : null;
  const m = marketOf(ob);
  if (!m || accounts[pos + 1] !== m.spline) return undefined;
  for (let i = 0; i + 1 < accounts.length; i++) {
    const other = marketOf(accounts[i]);
    if (other && accounts[i] !== ob && accounts[i + 1] === other.spline) return undefined;
  }
  return m;
}

const ACTIONS: Readonly<Record<string, PhoenixAction>> = {
  place_market_order: "ORDER",
  place_market_order_delegated: "ORDER",
  place_limit_order: "ORDER",
  place_multi_limit_order: "MULTI_ORDER",
  place_multi_limit_order_v2: "MULTI_ORDER",
  place_limit_order_with_conditionals: "ORDER",
  place_stop_loss: "TRIGGER_ORDER",
  place_position_conditional_order: "TRIGGER_ORDER",
  place_attached_conditional_order: "TRIGGER_ORDER",
  cancel_orders_by_id: "CANCEL",
  cancel_up_to: "CANCEL",
  cancel_all: "CANCEL",
  cancel_stop_loss: "CANCEL",
  cancel_conditional_order: "CANCEL",
  deposit_funds: "DEPOSIT",
  withdraw_funds: "WITHDRAW",
  withdraw_funds_with_fee: "WITHDRAW",
  transfer_collateral: "TRANSFER_COLLATERAL",
  transfer_collateral_child_to_parent: "TRANSFER_COLLATERAL",
  sync_parent_to_child: "REGISTER",
  register_trader: "REGISTER",
  create_permission: "REGISTER",
  delegate_trader: "DELEGATE",
  set_permission: "DELEGATE",
  set_permission_delegated: "DELEGATE",
};

/** A Phoenix instruction (production or beta program). null: not a Phoenix instruction this module knows. */
export function decodePhoenix(program: string, data: Uint8Array, accounts: Array<string | null>, via: "phoenix" | "flight" = "phoenix"): PhoenixDecode | null {
  if (data.length < 8) return null;
  const name = PHOENIX_IX[Buffer.from(data.subarray(0, 8)).toString("hex")];
  if (!name) return null;
  const type = `phoenix:${name}`;
  const fallbackNames: string[] = [];

  // Event logging: the program calls itself with its log authority as the only account. Only Phoenix can sign for it.
  if (name === "log" || name === "log_event_lengths") {
    const ok = via === "phoenix" && accounts.length === 1 && accounts[0] === PHOENIX_LOG_AUTHORITIES[program];
    return { type, parsed: ok, accountNames: ["logAuthority"], info: {}, intent: null };
  }
  // set_permission_delegated's layout is not in the SDK: named, not read, but it grants trading permission.
  if (name === "set_permission_delegated") {
    const t = draft(program, via, name, "DELEGATE");
    return { type, parsed: false, accountNames: fallbackNames, info: {}, intent: t };
  }
  const layout = ACCOUNTS[name];
  const accountNames = layout?.(accounts.length);
  if (!layout || !accountNames) return { type, parsed: false, accountNames: fallbackNames, info: {}, intent: null };
  const at = (role: string) => {
    const i = accountNames.indexOf(role);
    return i >= 0 ? (accounts[i] ?? null) : null;
  };
  const action = ACTIONS[name] ?? null;
  const t = action ? draft(program, via, name, action) : null;
  let market: PhoenixMarket | undefined;
  if (t) {
    t.owner = at("trader") ?? at("authority");
    t.traderAccount = at("traderAccount") ?? at("sourceTraderAccount") ?? at("childTraderAccount") ?? at("parentTraderAccount");
    t.traderAccountIsOwners = isOwnersTraderAccount(program, t.owner, t.traderAccount);
    const pa = at("permissionAccount");
    t.permissionAccount = pa && pa !== t.owner ? pa : null;
    if (accountNames.includes("orderbook")) {
      const pos = accountNames.indexOf("orderbook");
      t.orderbook = accounts[pos] ?? null;
      market = confirmedMarket(accounts, pos);
      t.market = market?.symbol ?? null;
    }
    t.destinationTraderAccount = at("destinationTraderAccount") ?? at("parentTraderAccount");
    if (t.destinationTraderAccount) t.destinationIsOwners = isOwnersTraderAccount(program, t.owner, t.destinationTraderAccount);
  }
  const m = market;
  const info: Record<string, string | null> = {};

  try {
    const r = new Reader(data.subarray(8));
    switch (name) {
      case "place_market_order":
      case "place_market_order_delegated":
      case "place_limit_order":
      case "place_limit_order_with_conditionals": {
        const p = readPacket(r);
        if (name === "place_limit_order_with_conditionals") {
          r.u64(); // slot the conditionals are attached at
          for (let i = 0; i < 2; i++) {
            const tr = r.option(() => readTrigger(r, m));
            if (tr) t!.triggers.push(tr);
          }
        }
        r.end();
        t!.orderType = p.orderType;
        t!.legs = [{ side: p.side, priceTicks: p.priceTicks?.toString() ?? null, priceMicroUsd: p.priceTicks === null ? null : ticksToMicroUsd(p.priceTicks, m), sizeBaseLots: p.sizeBaseLots.toString() }];
        t!.quoteLotsBudget = p.quoteLots?.toString() ?? null;
        t!.reduceOnly = p.reduceOnly;
        t!.priceLimitUnbounded = unboundedPrice(p.side, p.priceTicks);
        break;
      }
      case "place_multi_limit_order":
      case "place_multi_limit_order_v2": {
        const v2 = name.endsWith("v2");
        let allReduce = true;
        const leg = (side: "BUY" | "SELL") => (): PhoenixOrderLeg => {
          const price = r.u64();
          const size = r.u64();
          if (v2) {
            r.u64(); // last valid slot (0 = none)
            const f = r.u8();
            if (f > 3) throw new Error("flags"); // 1 = slide, 2 = reduce-only
            if ((f & 2) === 0) allReduce = false;
          } else {
            r.option(() => r.u64());
            allReduce = false;
          }
          return { side, priceTicks: price.toString(), priceMicroUsd: ticksToMicroUsd(price, m), sizeBaseLots: size.toString() };
        };
        const bids = r.vec(leg("BUY"));
        const asks = r.vec(leg("SELL"));
        r.option(() => r.skip(16)); // client order id
        if (v2) r.u8(); // scale set id
        else r.bool(); // slide
        r.end();
        t!.orderType = "LIMIT";
        t!.legs = [...bids, ...asks];
        t!.reduceOnly = t!.legs.length > 0 && allReduce;
        t!.priceLimitUnbounded = t!.legs.some((l) => unboundedPrice(l.side, l.priceTicks));
        break;
      }
      case "place_stop_loss": {
        const trigger = r.u64();
        const execution = r.u64();
        const size = r.u64();
        const side = SIDE(r.tag(2));
        const direction = r.tag(2) === 0 ? "ABOVE" : "BELOW";
        const orderKind = r.tag(2) === 0 ? "IOC" : "LIMIT";
        r.end();
        t!.triggers = [{ direction, side, orderKind, triggerTicks: trigger.toString(), executionTicks: execution.toString(), triggerMicroUsd: ticksToMicroUsd(trigger, m), executionMicroUsd: ticksToMicroUsd(execution, m) }];
        t!.legs = [{ side, priceTicks: execution.toString(), priceMicroUsd: ticksToMicroUsd(execution, m), sizeBaseLots: size.toString() }];
        t!.owner = at("positionAuthority");
        t!.traderAccountIsOwners = isOwnersTraderAccount(program, t!.owner, t!.traderAccount);
        break;
      }
      case "place_position_conditional_order": {
        const assetId = r.u32();
        for (let i = 0; i < 2; i++) {
          const entry = MARKETS_BY_ASSET.get(assetId);
          const tr = r.option(() => readTrigger(r, entry?.[1]));
          if (tr) t!.triggers.push(tr);
        }
        const size = r.option(() => r.u64());
        const pct = r.option(() => r.u8());
        r.end();
        const entry = MARKETS_BY_ASSET.get(assetId);
        info.assetId = String(assetId);
        if (size !== null) info.sizeBaseLots = size.toString();
        if (pct !== null) info.sizePercent = String(pct);
        if (entry && !t!.market) t!.market = entry[1].symbol;
        t!.owner = at("positionAuthority");
        t!.traderAccountIsOwners = isOwnersTraderAccount(program, t!.owner, t!.traderAccount);
        break;
      }
      case "place_attached_conditional_order": {
        r.u64(); // FIFO order id: price
        r.u64(); // sequence number
        const assetId = r.u32();
        const entry = MARKETS_BY_ASSET.get(assetId);
        for (let i = 0; i < 2; i++) {
          const tr = r.option(() => readTrigger(r, entry?.[1] ?? m));
          if (tr) t!.triggers.push(tr);
        }
        r.end();
        info.assetId = String(assetId);
        break;
      }
      case "cancel_conditional_order":
        r.u8();
        r.bool();
        r.bool();
        r.end();
        break;
      case "cancel_stop_loss":
        r.tag(2);
        r.end();
        break;
      case "cancel_up_to":
        r.tag(2);
        r.option(() => r.u64());
        r.option(() => r.u64());
        r.end();
        break;
      case "cancel_orders_by_id": {
        const n = r.u32();
        if (n * 20 > data.length) throw new Error("length");
        for (let i = 0; i < n; i++) r.skip(20); // node pointer u32, price u64, sequence u64
        r.end();
        info.orders = String(n);
        break;
      }
      case "deposit_funds":
      case "withdraw_funds":
      case "withdraw_funds_with_fee":
      case "transfer_collateral": {
        const amount = r.u64();
        r.end();
        t!.amountRaw = amount.toString();
        t!.mint = PHOENIX_USD_MINT;
        t!.tokenAccount = at("traderTokenAccount") ?? at("destinationTokenAccount");
        if (t!.tokenAccount) t!.tokenAccountIsOwnerAta = ownerAta(PHOENIX_USD_MINT, t!.owner, t!.tokenAccount);
        if (name === "transfer_collateral") info.destinationTraderAccount = at("destinationTraderAccount");
        break;
      }
      case "register_trader":
        r.u32(); // max positions
        r.u32(); // preference bits
        info.pdaIndex = String(r.u8());
        info.subaccountIndex = String(r.u8());
        r.end();
        t!.owner = at("trader");
        t!.traderAccountIsOwners = isOwnersTraderAccount(program, t!.owner, t!.traderAccount);
        break;
      case "create_conditional_orders_account":
        r.u8();
        r.end();
        break;
      case "set_trader_capabilities_delegated": {
        // Vec<(capability index, enabled)>, as executed on mainnet (the SDK's builder shows none).
        const caps = r.vec(() => `${r.u8()}=${r.bool()}`);
        r.end();
        info.capabilities = caps.join(", ");
        break;
      }
      case "set_permission": {
        const bits = r.u64();
        const expires = r.option(() => r.i64());
        const actions = r.option(() => r.i64());
        r.end();
        t!.permissionBits = bits.toString();
        t!.delegate = at("user");
        info.expiresAt = expires === null ? null : expires.toString();
        info.allowedSignerActions = actions === null ? null : actions.toString();
        break;
      }
      case "create_permission":
        r.end();
        t!.delegate = at("user");
        break;
      case "delegate_trader":
        r.end();
        t!.delegate = at("newPositionAuthority");
        break;
      default:
        // transfer_collateral_child_to_parent, cancel_all, sync_parent_to_child, set_trader_capabilities_delegated
        r.end();
    }
  } catch {
    return { type, parsed: false, accountNames, info: {}, intent: null };
  }
  if (t) Object.assign(info, phoenixInfo(t));
  return { type, parsed: true, accountNames, info, intent: t };
}

/** Ember: USDC in for Phoenix's USD token (deposit), or back (withdraw). */
export function decodeEmber(data: Uint8Array, accounts: Array<string | null>): PhoenixDecode | null {
  if (data.length < 8) return null;
  const name = EMBER_IX[Buffer.from(data.subarray(0, 8)).toString("hex")];
  if (!name) return null;
  const type = `phoenixEmber:${name}`;
  const accountNames = ["trader", "emberState", "usdcMint", "phoenixUsdMint", "traderUsdcAccount", "traderPhoenixUsdAccount", "emberVault", "tokenProgram"];
  if (accounts.length !== accountNames.length) return { type, parsed: false, accountNames: [], info: {}, intent: null };
  let amount: bigint | null;
  try {
    const r = new Reader(data.subarray(8));
    amount = name === "deposit" ? r.u64() : r.option(() => r.u64());
    r.end();
  } catch {
    return { type, parsed: false, accountNames, info: {}, intent: null };
  }
  const t = draft(PHOENIX_EMBER_PROGRAM_ID, "ember", name, name === "deposit" ? "DEPOSIT" : "WITHDRAW");
  t.owner = accounts[0] ?? null;
  t.amountRaw = amount === null ? null : amount.toString();
  t.mint = USDC_MINT;
  t.tokenAccount = accounts[4] ?? null;
  t.tokenAccountIsOwnerAta = ownerAta(USDC_MINT, t.owner, t.tokenAccount);
  return { type, parsed: true, accountNames, info: { ...phoenixInfo(t), ...(amount === null ? { amount: "all" } : {}) }, intent: t };
}

/**
 * Flight's proxy: its data is Flight's discriminator followed by a Phoenix instruction's data, and its accounts are
 * Flight's own six followed by that instruction's accounts. The Phoenix instruction is read as if called directly.
 * `_phoenixData` (hidden) lets the decoder tell the same instruction apart when Flight's call into Phoenix is recorded.
 */
export function decodeFlight(data: Uint8Array, accounts: Array<string | null>): PhoenixDecode | null {
  if (data.length < 8) return null;
  const name = FLIGHT_IX[Buffer.from(data.subarray(0, 8)).toString("hex")];
  if (!name) return null;
  const type = `phoenixFlight:${name}`;
  let start = 8;
  const info: Record<string, string | null> = {};
  if (name === "onboard_trader") {
    // Flight's onboarding signer creates a trader account for a wallet, which does not sign it.
    if (data.length !== 16 || accounts.length < FLIGHT_ONBOARD.length) return { type, parsed: false, accountNames: [], info: {}, intent: null };
    const accountNames = names(accounts.length, FLIGHT_ONBOARD) as string[];
    const t = draft(accounts[1] ?? PHOENIX_PROGRAM_ID, "flight", name, "REGISTER");
    t.owner = accounts[9] ?? null;
    t.traderAccount = accounts[10] ?? null;
    t.traderAccountIsOwners = isOwnersTraderAccount(t.program, t.owner, t.traderAccount);
    const b = Buffer.from(data);
    return { type, parsed: true, accountNames, info: { maxPositions: String(b.readUInt32LE(8)), preferenceBits: String(b.readUInt32LE(12)), ...phoenixInfo(t) }, intent: t };
  }
  if (name !== "proxy_instruction" && name !== "proxy_instruction_with_fee_override") return { type, parsed: false, accountNames: [], info: {}, intent: null };
  if (name === "proxy_instruction_with_fee_override") {
    // Option<u64> fee override.
    if (data[8] === 0) start = 9;
    else if (data[8] === 1 && data.length >= 17) {
      info.feeOverride = Buffer.from(data.subarray(9, 17)).readBigUInt64LE(0).toString();
      start = 17;
    } else return { type, parsed: false, accountNames: [], info: {}, intent: null };
  }
  const program = accounts[1];
  if (accounts.length < FLIGHT_HEAD.length || (program !== PHOENIX_PROGRAM_ID && program !== PHOENIX_BETA_PROGRAM_ID)) return { type, parsed: false, accountNames: [], info: {}, intent: null };
  const inner = data.subarray(start);
  const d = decodePhoenix(program, inner, accounts.slice(FLIGHT_HEAD.length), "flight");
  if (!d) return { type, parsed: false, accountNames: FLIGHT_HEAD, info: {}, intent: null };
  return {
    type,
    parsed: d.parsed,
    accountNames: [...FLIGHT_HEAD, ...d.accountNames],
    info: { phoenixInstruction: d.type.slice("phoenix:".length), ...info, ...d.info, _phoenixData: Buffer.from(inner).toString("hex"), _phoenixAccounts: accounts.slice(FLIGHT_HEAD.length).every((a) => a) ? accounts.slice(FLIGHT_HEAD.length).join(",") : null },
    intent: d.intent,
  };
}

/** Facts for the instruction list, all strings. */
export function phoenixInfo(t: Draft): Record<string, string | null> {
  const info: Record<string, string | null> = {};
  if (t.market || t.orderbook) info.market = t.market ?? t.orderbook;
  if (t.orderType) info.orderType = t.orderType;
  t.legs.forEach((l, i) => {
    const p = t.legs.length === 1 ? "" : `leg${i}.`;
    info[`${p}side`] = l.side;
    info[`${p}sizeBaseLots`] = l.sizeBaseLots;
    info[`${p}priceTicks`] = l.priceTicks ?? "none (any price)";
    if (l.priceMicroUsd) info[`${p}priceMicroUsd`] = l.priceMicroUsd;
  });
  if (t.quoteLotsBudget) info.quoteLotsBudget = t.quoteLotsBudget;
  if (t.reduceOnly !== null) info.reduceOnly = String(t.reduceOnly);
  t.triggers.forEach((tr, i) => {
    info[`trigger${i}`] = `${tr.side} ${tr.orderKind} when price goes ${tr.direction.toLowerCase()} ${tr.triggerTicks} ticks, executes at ${tr.executionTicks} ticks`;
  });
  if (t.amountRaw !== null) info.amountRaw = t.amountRaw;
  if (t.tokenAccount) info.tokenAccount = t.tokenAccount;
  if (t.delegate) info.delegate = t.delegate;
  if (t.permissionBits !== null) info.permissionBits = t.permissionBits;
  if (t.owner) info.owner = t.owner;
  return info;
}
