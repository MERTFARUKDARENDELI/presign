import { formatRawAmount } from "@/lib/token/amount";
import type { PredictionOrder } from "./types";

/**
 * Jupiter Prediction Market program (3ZZu…): YES/NO contracts on real-world events, the program behind
 * POST api.jup.ag/prediction/v1/orders.
 *
 * Instruction names, discriminators and account lists come from the program's on-chain Anchor IDL
 * (`prediction_market`, read 2026-12-02). Jupiter's API builds `create_order2`, and its keepers send
 * `fill_buy_order2` / `fill_sell_order2`; none of the three is in that IDL. Their discriminators are
 * sha256("global:<name>")[..8] and were found in mainnet transactions. `create_order2` takes the same
 * parameters as `create_order` plus one account: the market's `market_result` PDA (seeds "market_result",
 * market id), checked against the order the API returned. The two keeper instructions are named only.
 */

/** Prices, payouts and (createOrder2) contract quantities all use 6 decimals. */
const MICRO = 6;

interface IxSpec {
  name: string;
  accounts: string[];
  /** Arguments this module decodes. Anything else with arguments is named but reported as undecoded. */
  args: "none" | "createOrder" | "unparsed";
}

const CREATE_ORDER_ACCOUNTS = ["payer", "owner", "authority", "vault", "position", "order", "ownerTokenAccount", "settlementMint", "orderAta", "tokenProgram", "associatedTokenProgram", "systemProgram"];
const CREATE_ORDER2_ACCOUNTS = ["payer", "owner", "authority", "vault", "position", "order", "marketResult", "ownerTokenAccount", "settlementMint", "orderAta", "tokenProgram", "associatedTokenProgram", "systemProgram"];
const ORDER_CLOSE_ACCOUNTS = ["owner", "authority", "vault", "order", "rentDestination", "position", "orderAta", "ownerTokenAccount", "settlementMint", "tokenProgram", "systemProgram", "associatedTokenProgram"];
const PAYOUT_ACCOUNTS = ["authority", "vault", "position", "marketResult", "ownerTokenAccount", "vaultTokenAccount", "tokenProgram"];
const FILL_ACCOUNTS = ["authority", "secondaryAuthority", "owner", "vault", "position", "order", "vaultTokenAccount", "orderAta", "integratorTokenAccount", "tokenProgram"];

/** Keyed by the hex of the 8-byte Anchor discriminator. */
export const JUPITER_PREDICTION_IX: Record<string, IxSpec> = {
  "96ed113d3bc07c34": { name: "createOrder2", accounts: CREATE_ORDER2_ACCOUNTS, args: "createOrder" },
  "8d3625cfedd2fad7": { name: "createOrder", accounts: CREATE_ORDER_ACCOUNTS, args: "createOrder" },
  "5f81edf00831df84": { name: "cancelOrder", accounts: ORDER_CLOSE_ACCOUNTS, args: "none" },
  "5a67d11c073fa804": { name: "closeOrder", accounts: ORDER_CLOSE_ACCOUNTS, args: "none" },
  "7b86510031446262": { name: "closePosition", accounts: ["authority", "owner", "position", "rentDestination"], args: "none" },
  "eb9dbf82e3d668b2": { name: "closeLostPosition", accounts: ["authority", "vault", "position", "marketResult"], args: "none" },
  "7ff0843ee3c69285": { name: "claimPayout", accounts: ["owner", "vault", "position", "marketResult", "ownerTokenAccount", "vaultTokenAccount", "tokenProgram"], args: "none" },
  "8dcd63cb8ee757e2": { name: "claimPayout2", accounts: PAYOUT_ACCOUNTS, args: "none" },
  "0f101ea1ffe4613c": { name: "claimRefund", accounts: PAYOUT_ACCOUNTS, args: "none" },
  "850b5e1c096fe5d1": { name: "fillBuyOrder2", accounts: [], args: "unparsed" },
  "634609a43879ca22": { name: "fillSellOrder2", accounts: [], args: "unparsed" },
  "b3c9dd165b10d004": { name: "fillBuyOrder", accounts: FILL_ACCOUNTS, args: "unparsed" },
  "fba919470d78147e": { name: "fillSellOrder", accounts: FILL_ACCOUNTS, args: "unparsed" },
  "3327da09445e8873": { name: "createMarketResult", accounts: ["authority", "marketResult", "systemProgram"], args: "unparsed" },
  "dd0ee46dcb2f5c33": { name: "acceptTicket", accounts: ["authority", "owner", "vault", "ticket", "vaultTokenAccount", "ticketAta", "tokenProgram"], args: "unparsed" },
  "10b27a19d5556081": { name: "createTicket", accounts: ["payer", "owner", "authority", "vault", "ticket", "ownerTokenAccount", "settlementMint", "ticketAta", "tokenProgram", "associatedTokenProgram", "systemProgram"], args: "unparsed" },
  "7ae590a72a7110dc": { name: "claimTicket", accounts: ["authority", "owner", "vault", "ticket", "vaultTokenAccount", "ownerTokenAccount", "tokenProgram"], args: "none" },
  "42d172c54b1bb675": { name: "closeTicket", accounts: ["authority", "owner", "vault", "ticket", "rentDestination", "ticketAta", "ownerTokenAccount", "tokenProgram"], args: "none" },
  "b2614bdae31c1549": { name: "refundTicket", accounts: ["authority", "owner", "vault", "ticket", "vaultTokenAccount", "ticketAta", "ownerTokenAccount", "tokenProgram"], args: "unparsed" },
  "4a3ab018cca21e4b": { name: "rejectTicket", accounts: ["authority", "owner", "vault", "ticket", "ticketAta", "ownerTokenAccount", "tokenProgram"], args: "none" },
  "c9507791d0b8a846": { name: "settleTicket", accounts: ["authority", "vault", "ticket"], args: "unparsed" },
  "d60d67f84257a4c8": { name: "disableDeposits", accounts: ["authority", "vault"], args: "none" },
  "9688ce78ade689d1": { name: "disableWithdrawals", accounts: ["authority", "vault"], args: "none" },
  "30bfa32c47813fa4": { name: "initializeVault", accounts: ["admin", "vault", "settlementMint", "vaultTokenAccount", "systemProgram", "tokenProgram", "associatedTokenProgram"], args: "none" },
  "4105f888303aebe7": { name: "setVaultConfig", accounts: ["admin", "vault"], args: "unparsed" },
  "f1e70096da309abd": { name: "migrateVaultContractUnits", accounts: ["admin", "vault"], args: "unparsed" },
  "87a8fcf52d91c2a0": { name: "migratePositionContractUnits", accounts: ["admin", "vault", "position", "systemProgram"], args: "unparsed" },
  "b712469c946da122": { name: "withdraw", accounts: ["admin", "vault", "destinationTokenAccount", "vaultTokenAccount", "tokenProgram"], args: "unparsed" },
};

export interface PredictionDecode {
  /** e.g. "jupiterPrediction:createOrder2". */
  type: string;
  parsed: boolean;
  accountNames: string[];
  info: Record<string, string | null>;
  /** Set for a fully decoded createOrder / createOrder2. */
  order: Omit<PredictionOrder, "instruction" | "cpi"> | null;
}

/** Borsh reader that throws on anything out of bounds or out of range. */
class Reader {
  private offset = 0;
  private readonly view: DataView;
  constructor(private readonly data: Uint8Array, start: number) {
    this.offset = start;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  get remaining(): number {
    return this.data.length - this.offset;
  }
  private need(n: number) {
    if (this.offset + n > this.data.length) throw new RangeError("instruction data too short");
  }
  u8(): number {
    this.need(1);
    return this.data[this.offset++];
  }
  bool(): boolean {
    const v = this.u8();
    if (v > 1) throw new RangeError("invalid bool");
    return v === 1;
  }
  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }
  u64(): bigint {
    this.need(8);
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return v;
  }
  /** Ids only: printable ASCII up to 128 bytes. Anything else is not something the API would send, so it is refused. */
  id(): string {
    this.need(4);
    const len = this.view.getUint32(this.offset, true);
    this.offset += 4;
    if (len > 128) throw new RangeError("id too long");
    this.need(len);
    const bytes = this.data.subarray(this.offset, this.offset + len);
    this.offset += len;
    if (!bytes.every((b) => b >= 0x20 && b <= 0x7e)) throw new RangeError("id is not printable ASCII");
    return String.fromCharCode(...bytes);
  }
  pubkey(): Uint8Array {
    this.need(32);
    const k = this.data.subarray(this.offset, this.offset + 32);
    this.offset += 32;
    return k;
  }
}

const usd = (micro: bigint) => `$${formatRawAmount(micro, MICRO)}`;

function decodeCreateOrder(
  name: "createOrder" | "createOrder2",
  data: Uint8Array,
  accounts: Array<string | null>,
  accountNames: string[],
  encodePubkey: (bytes: Uint8Array) => string,
): PredictionDecode | null {
  const r = new Reader(data, 8);
  const externalOrderId = r.id();
  const marketId = r.id();
  const isYes = r.bool();
  const isBuy = r.bool();
  const contracts = r.u64();
  const priceLimit = r.u64();
  const deposit = r.u64();
  const orderTypeTag = r.u8();
  if (orderTypeTag > 1) throw new RangeError("unknown order type");
  const integratorTag = r.u8();
  if (integratorTag > 1) throw new RangeError("invalid option");
  const integrator = integratorTag === 1 ? encodePubkey(r.pubkey()) : null;
  const feeTag = r.u8();
  if (feeTag > 1) throw new RangeError("invalid option");
  const integratorFeeBps = feeTag === 1 ? r.u16() : null;

  const at = (role: string) => {
    const i = accountNames.indexOf(role);
    return i >= 0 ? (accounts[i] ?? null) : null;
  };
  const micro = name === "createOrder2";
  const side = isYes ? "YES" : "NO";
  const action = isBuy ? "BUY" : "SELL";
  // A winning contract pays $1, so micro-contracts are also the payout in micro-USD.
  const maxPayout = micro && isBuy ? contracts : null;
  const order: PredictionDecode["order"] = {
    kind: "prediction-order",
    venue: "jupiter-prediction",
    instructionName: name,
    owner: at("owner"),
    payer: at("payer"),
    marketId,
    externalOrderId,
    side,
    action,
    orderType: orderTypeTag === 0 ? "MARKET" : "LIMIT",
    contractsRaw: contracts.toString(),
    contractUnit: micro ? "micro" : "unverified",
    priceLimitMicroUsd: priceLimit.toString(),
    depositAmountRaw: deposit.toString(),
    settlementMint: at("settlementMint"),
    maxPayoutMicroUsd: maxPayout === null ? null : maxPayout.toString(),
    integrator,
    integratorFeeBps,
    marketResult: micro ? at("marketResult") : null,
  };
  const info: Record<string, string | null> = {
    action,
    side,
    marketId,
    externalOrderId,
    orderType: order.orderType,
    contracts: micro ? formatRawAmount(contracts, MICRO) : contracts.toString(),
    contractUnit: order.contractUnit,
    priceLimit: micro ? usd(priceLimit) : priceLimit.toString(),
    depositAmountRaw: order.depositAmountRaw,
    settlementMint: order.settlementMint,
    maxPayout: maxPayout === null ? null : usd(maxPayout),
    integrator,
    integratorFeeBps: integratorFeeBps === null ? null : String(integratorFeeBps),
  };
  // Anchor reads the parameters and ignores bytes after them; say so rather than hide them.
  if (r.remaining > 0) info.trailingBytes = String(r.remaining);
  return { type: `jupiterPrediction:${name}`, parsed: true, accountNames, info, order };
}

/**
 * Decodes one instruction of the Jupiter Prediction Market program. Returns null for a discriminator this module
 * does not know (the caller lists it as undecoded). Arguments that fail to parse leave the instruction named but
 * `parsed: false`, never partly guessed.
 */
export function decodeJupiterPrediction(
  data: Uint8Array,
  accounts: Array<string | null>,
  encodePubkey: (bytes: Uint8Array) => string,
): PredictionDecode | null {
  if (data.length < 8) return null;
  const spec = JUPITER_PREDICTION_IX[Buffer.from(data.subarray(0, 8)).toString("hex")];
  if (!spec) return null;
  const type = `jupiterPrediction:${spec.name}`;
  if (spec.args === "createOrder") {
    try {
      return decodeCreateOrder(spec.name as "createOrder" | "createOrder2", data, accounts, spec.accounts, encodePubkey);
    } catch {
      return { type, parsed: false, accountNames: spec.accounts, info: {}, order: null };
    }
  }
  return { type, parsed: spec.args === "none", accountNames: spec.accounts, info: {}, order: null };
}
