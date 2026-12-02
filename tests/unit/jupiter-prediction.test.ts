import { createHash } from "node:crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { JUPITER_PREDICTION_PROGRAM_ID } from "@/lib/solana/constants";
import { decodeJupiterPrediction, JUPITER_PREDICTION_IX } from "@/lib/trade/jupiter-prediction";
import type { PredictionOrder } from "@/lib/trade/types";
import { decodeInnerRaw, decodeTransaction } from "@/lib/transaction/decoder";
import type { DecodedTransaction } from "@/lib/transaction/types";
import fixture from "../fixtures/jupiter-prediction-2026-12-02.json";

// Public data only: an unsigned order Jupiter's Prediction API built for a public address (never signed or sent)
// and executed mainnet transactions of the program. Nothing is mocked; decoding needs no RPC.

const OWNER = fixture.unsignedOrder.request.ownerPubkey;
const API = fixture.unsignedOrder.response;
const JUPUSD = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
const JUPITER_ORDER_AUTHORITY = "AJooF3xRkSx1PUC5Y9dNZHy9LMHcx5xKhPxj4iW4jepf";

type Executed = (typeof fixture.transactions)[number];
const toTx = (base64: string) => VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
const apiOrder = () => decodeTransaction(toTx(API.transaction), { loadedAddresses: fixture.unsignedOrder.loadedAddresses });
const executedFixture = (kind: string): Executed => {
  const f = fixture.transactions.find((t) => t.kind === kind);
  if (!f) throw new Error(`fixture ${kind} missing`);
  return f;
};
const executed = (kind: string) => {
  const f = executedFixture(kind);
  return decodeTransaction(toTx(f.transaction), { loadedAddresses: f.meta.loadedAddresses });
};
const predictionIxs = (d: DecodedTransaction) => d.instructions.filter((i) => i.programId === JUPITER_PREDICTION_PROGRAM_ID);
const encode = (bytes: Uint8Array) => new PublicKey(bytes).toBase58();
const accountOf = (ix: DecodedTransaction["instructions"][number], name: string) => ix.accounts.find((a) => a.name === name)?.address;
const marketResultPda = (marketId: string) =>
  PublicKey.findProgramAddressSync([Buffer.from("market_result"), Buffer.from(marketId)], new PublicKey(JUPITER_PREDICTION_PROGRAM_ID))[0].toBase58();

/** The createOrder2 instruction data of the API-built order. */
function apiOrderData(): Uint8Array {
  const tx = toTx(API.transaction);
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const ix = tx.message.compiledInstructions.find((c) => keys[c.programIdIndex] === JUPITER_PREDICTION_PROGRAM_ID);
  if (!ix) throw new Error("no prediction instruction");
  return Uint8Array.from(ix.data);
}

/** createOrder2 data with chosen fields (Borsh, as the program reads it). */
function orderData(o: { marketId?: string; isYes?: number; isBuy?: number; integrator?: PublicKey | null; feeBps?: number | null; tail?: number[] } = {}): Uint8Array {
  const parts: number[] = [...Buffer.from("96ed113d3bc07c34", "hex")];
  const str = (s: string) => {
    const b = Buffer.from(s, "latin1");
    parts.push(b.length & 0xff, (b.length >> 8) & 0xff, 0, 0, ...b);
  };
  const u64 = (v: bigint) => {
    for (let i = 0n; i < 8n; i++) parts.push(Number((v >> (8n * i)) & 0xffn));
  };
  str("ext-1");
  str(o.marketId ?? "5f875d918d53fca17508e416dbb48c68");
  parts.push(o.isYes ?? 1, o.isBuy ?? 1);
  u64(10_000_000n);
  u64(500_000n);
  u64(5_000_000n);
  parts.push(0);
  if (o.integrator) parts.push(1, ...o.integrator.toBytes());
  else parts.push(0);
  if (o.feeBps !== undefined && o.feeBps !== null) parts.push(1, o.feeBps & 0xff, o.feeBps >> 8);
  else parts.push(0);
  parts.push(...(o.tail ?? []));
  return Uint8Array.from(parts);
}

describe("Jupiter Prediction instruction table", () => {
  it("every discriminator is Anchor's sha256('global:<snake_case name>')[..8]", () => {
    for (const [hex, spec] of Object.entries(JUPITER_PREDICTION_IX)) {
      const snake = spec.name.replace(/([A-Z])/g, "_$1").toLowerCase();
      expect(createHash("sha256").update(`global:${snake}`).digest().subarray(0, 8).toString("hex"), spec.name).toBe(hex);
    }
  });
});

describe("the order Jupiter's Prediction API builds", () => {
  it("is read as a NO buy whose every number matches the API's own order summary", () => {
    const d = apiOrder();
    expect(d.version).toBe(0);
    expect(d.lookupTablesResolved).toBe(true);
    const [ix] = predictionIxs(d);
    expect(ix).toMatchObject({ type: "jupiterPrediction:createOrder2", parsed: true, programName: "Jupiter Prediction Market", programTrust: "known" });
    expect(d.undecodedInstructions).not.toContain(ix.index);
    expect(d.trades).toEqual([
      {
        kind: "prediction-order",
        venue: "jupiter-prediction",
        instruction: ix.index,
        instructionName: "createOrder2",
        owner: OWNER,
        payer: OWNER,
        marketId: API.order.marketIdHash,
        externalOrderId: API.order.externalOrderId,
        side: "NO",
        action: "BUY",
        orderType: "MARKET",
        contractsRaw: API.order.contractsMicro,
        contractUnit: "micro",
        priceLimitMicroUsd: API.order.maxBuyPriceUsd,
        depositAmountRaw: API.order.orderCostUsd,
        settlementMint: JUPUSD,
        maxPayoutMicroUsd: API.order.payoutUsd,
        integrator: null,
        integratorFeeBps: null,
        marketResult: marketResultPda(API.order.marketIdHash),
      },
    ]);
  });

  it("names the accounts the API reported: order, position, order token account and the market-result PDA", () => {
    const [ix] = predictionIxs(apiOrder());
    expect(accountOf(ix, "order")).toBe(API.order.orderPubkey);
    expect(accountOf(ix, "position")).toBe(API.order.positionPubkey);
    expect(accountOf(ix, "orderAta")).toBe(API.order.orderAtaPubkey);
    expect(accountOf(ix, "owner")).toBe(OWNER);
    expect(accountOf(ix, "authority")).toBe(JUPITER_ORDER_AUTHORITY);
    expect(accountOf(ix, "settlementMint")).toBe(JUPUSD);
    expect(accountOf(ix, "marketResult")).toBe(marketResultPda(API.order.marketIdHash));
  });

  it("shows contracts and prices in human units", () => {
    const [ix] = predictionIxs(apiOrder());
    expect(ix.info).toMatchObject({ action: "BUY", side: "NO", contracts: "89.76", priceLimit: "$0.054", maxPayout: "$89.76", orderType: "MARKET" });
  });

  it("arrives co-signed by Jupiter's order authority and still needs the user's signature", () => {
    const d = apiOrder();
    expect(d.feePayer).toBe(OWNER);
    expect(d.signers).toEqual([OWNER, JUPITER_ORDER_AUTHORITY]);
    expect(d.signaturesPresent).toBe(1);
  });

  it("without its lookup tables the order is still read; accounts it cannot see stay null", () => {
    const d = decodeTransaction(toTx(API.transaction));
    expect(d.lookupTablesResolved).toBe(false);
    expect(d.trades).toHaveLength(1);
    expect(d.trades?.[0]).toMatchObject({ owner: OWNER, side: "NO", action: "BUY", settlementMint: null });
  });
});

describe("Jupiter Prediction orders executed on mainnet", () => {
  it.each([
    ["create_order2:buy:yes", "YES", "BUY"],
    ["create_order2:buy:no", "NO", "BUY"],
    ["create_order2:sell:yes", "YES", "SELL"],
  ] as const)("%s is read with its side and direction", (kind, side, action) => {
    const d = executed(kind);
    const [ix] = predictionIxs(d);
    expect(ix).toMatchObject({ type: "jupiterPrediction:createOrder2", parsed: true });
    expect(d.trades).toHaveLength(1);
    const trade = d.trades?.[0] as PredictionOrder | undefined;
    expect(trade).toMatchObject({ side, action, owner: d.feePayer, settlementMint: JUPUSD, contractUnit: "micro" });
    expect(trade?.owner).toBe(accountOf(ix, "owner"));
    expect(trade?.marketResult).toBe(marketResultPda(trade?.marketId ?? ""));
    if (action === "SELL") expect(trade).toMatchObject({ depositAmountRaw: "0", maxPayoutMicroUsd: null });
    else expect(trade?.maxPayoutMicroUsd).toBe(trade?.contractsRaw);
  });

  it.each([
    ["claim_payout2", "jupiterPrediction:claimPayout2"],
    ["close_position", "jupiterPrediction:closePosition"],
  ])("%s is named and decoded, and is not a trade", (kind, type) => {
    const d = executed(kind);
    const ixs = predictionIxs(d);
    expect(ixs.length).toBeGreaterThan(0);
    for (const ix of ixs) expect(ix).toMatchObject({ type, parsed: true });
    expect(d.undecodedInstructions.filter((i) => ixs.some((x) => x.index === i))).toEqual([]);
    expect(d.trades).toEqual([]);
  });
});

describe("Jupiter Prediction data that does not decode", () => {
  const accounts = Array<string | null>(13).fill(null);

  it("an unknown discriminator is left to the caller", () => {
    expect(decodeJupiterPrediction(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]), accounts, encode)).toBeNull();
    expect(decodeJupiterPrediction(Uint8Array.from([1, 2]), accounts, encode)).toBeNull();
  });

  it.each([
    ["truncated", apiOrderData().subarray(0, 60)],
    ["a market id that is not printable ASCII", orderData({ marketId: "abc\u0007def" })],
    ["a bool that is neither 0 nor 1", orderData({ isYes: 2 })],
  ])("%s: named, not parsed, no trade", (_label, data) => {
    expect(decodeJupiterPrediction(data, accounts, encode)).toMatchObject({ type: "jupiterPrediction:createOrder2", parsed: false, order: null });
  });

  it("a truncated order in a transaction is listed as undecoded and records no trade", () => {
    const tx = toTx(API.transaction);
    const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
    const cix = tx.message.compiledInstructions.find((c) => keys[c.programIdIndex] === JUPITER_PREDICTION_PROGRAM_ID);
    if (!cix) throw new Error("no prediction instruction");
    cix.data = cix.data.subarray(0, 60);
    const d = decodeTransaction(tx, { loadedAddresses: fixture.unsignedOrder.loadedAddresses });
    const [ix] = predictionIxs(d);
    expect(ix).toMatchObject({ type: "jupiterPrediction:createOrder2", parsed: false });
    expect(d.undecodedInstructions).toContain(ix.index);
    expect(d.trades).toEqual([]);
  });

  it("reads an integrator and its fee, and reports bytes after the parameters instead of hiding them", () => {
    const integrator = new PublicKey(JUPITER_ORDER_AUTHORITY);
    const d = decodeJupiterPrediction(orderData({ integrator, feeBps: 2500, tail: [9, 9] }), accounts, encode);
    expect(d?.order).toMatchObject({ integrator: integrator.toBase58(), integratorFeeBps: 2500 });
    expect(d?.info).toMatchObject({ integrator: integrator.toBase58(), integratorFeeBps: "2500", trailingBytes: "2" });
  });
});

describe("Jupiter Prediction order placed through another program (CPI)", () => {
  it("is recorded with cpi: true under the invoking instruction", () => {
    const tx = toTx(API.transaction);
    const loaded = fixture.unsignedOrder.loadedAddresses;
    const keys = [...tx.message.staticAccountKeys.map((k) => k.toBase58()), ...loaded.writable, ...loaded.readonly];
    const cix = tx.message.compiledInstructions.find((c) => keys[c.programIdIndex] === JUPITER_PREDICTION_PROGRAM_ID);
    if (!cix) throw new Error("no prediction instruction");
    const out = executed("close_position");
    const inner = decodeInnerRaw(JUPITER_PREDICTION_PROGRAM_ID, cix.accountKeyIndexes.map((i) => keys[i]), cix.data, 0, 2, out);
    expect(inner).toMatchObject({ type: "jupiterPrediction:createOrder2", parsed: true, parentIndex: 0 });
    expect(out.trades).toHaveLength(1);
    expect(out.trades?.[0]).toMatchObject({ cpi: true, instruction: 0, side: "NO", action: "BUY", owner: OWNER });
  });
});
