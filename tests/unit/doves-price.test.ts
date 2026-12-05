import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rpcCall } from "@/lib/solana/client";
import { addDovesPrices, dovesReference, DOVES_AG_PRICE_FEEDS, parseAgPriceFeed } from "@/lib/trade/doves-price";
import { judgePriceLimit } from "@/lib/trade/price-limit";
import type { PerpOrder } from "@/lib/trade/types";
import { decodeTransaction } from "@/lib/transaction/decoder";
import doves from "../fixtures/jupiter-doves-2026-12-03.json";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// Jupiter's own oracle price (Doves AgPriceFeed accounts, recorded from mainnet 2026-12-03) as the second reference for
// a perps price limit, for a transaction that carries no price signed by Pyth. Only the RPC edge is mocked.
vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));

const b58 = (b: Uint8Array) => new PublicKey(b).toBase58();
const SOL_FEED = DOVES_AG_PRICE_FEEDS.SOL;
const recorded = (address: string) => (doves.accounts as Record<string, { owner: string; data: string }>)[address];
/** As getMultipleAccounts returns it. */
const asRpc = (address: string) => ({ owner: recorded(address).owner, data: [recorded(address).data, "base64"] });
/** A recorded account with its price (u64 at 168) and timestamp (i64 seconds at 177) replaced. */
function variant(address: string, edit: { price?: bigint; timestampSec?: bigint; owner?: string; bytes?: (b: Buffer) => Buffer } = {}) {
  const r = recorded(address);
  let b: Buffer = Buffer.from(r.data, "base64");
  if (edit.price !== undefined) b.writeBigUInt64LE(edit.price, 168);
  if (edit.timestampSec !== undefined) b.writeBigInt64LE(edit.timestampSec, 177);
  if (edit.bytes) b = edit.bytes(b);
  return { owner: edit.owner ?? r.owner, data: [b.toString("base64"), "base64"] };
}
const decodeApi = (k: keyof typeof perps.api) => decodeTransaction(VersionedTransaction.deserialize(Buffer.from(perps.api[k].response.serializedTxBase64, "base64")), { loadedAddresses: perps.api[k].loadedAddresses, verifiedPrecompiles: true });
const perp = (d: { trades?: unknown[] }) => d.trades!.find((t) => (t as PerpOrder).kind === "perp-order") as PerpOrder;
const answer = (value: unknown) => vi.mocked(rpcCall).mockResolvedValue({ result: { value }, source: "HELIUS_RPC", fallbackUsed: false } as never);

beforeEach(() => {
  vi.mocked(rpcCall).mockReset();
});

describe("Doves AgPriceFeed accounts", () => {
  it("the recorded accounts read as the price Jupiter Perps uses for each market", () => {
    const at = (m: string) => dovesReference(m, asRpc(DOVES_AG_PRICE_FEEDS[m]), b58);
    expect(at("SOL")).toEqual({ source: "jupiter-doves", instruction: null, account: SOL_FEED, feedId: null, market: "SOL", priceMicroUsd: "66935001", publishedAtMs: 1_796_311_269_000, signer: null });
    expect(at("ETH")).toMatchObject({ market: "ETH", priceMicroUsd: "1598030896" });
    expect(at("BTC")).toMatchObject({ market: "BTC", priceMicroUsd: "53610859670" });
    expect(parseAgPriceFeed(Buffer.from(recorded(SOL_FEED).data, "base64"))).toMatchObject({ price: 6_693_500_150n, expo: -8, timestampSec: 1_796_311_269n });
  });

  it("an account counts only when Doves owns it, it is an AgPriceFeed and it prices the market's own mint", () => {
    expect(dovesReference("SOL", variant(SOL_FEED, { owner: "11111111111111111111111111111111" }), b58)).toBeNull();
    expect(dovesReference("SOL", variant(SOL_FEED, { bytes: (b) => ((b[0] ^= 1), b) }), b58)).toBeNull();
    expect(dovesReference("SOL", variant(SOL_FEED, { bytes: (b) => b.subarray(0, 265) }), b58)).toBeNull();
    expect(dovesReference("SOL", variant(SOL_FEED, { price: 0n }), b58)).toBeNull();
    expect(dovesReference("SOL", variant(SOL_FEED, { price: 99n }), b58)).toBeNull(); // $0.00000099: below one micro-USD
    expect(dovesReference("ETH", asRpc(SOL_FEED), b58)).toBeNull(); // SOL's feed offered as ETH's: wrong mint
    expect(dovesReference("SOL", null, b58)).toBeNull();
    expect(dovesReference("SOL", { owner: recorded(SOL_FEED).owner, data: "not an array" }, b58)).toBeNull();
    expect(dovesReference("DOGE", asRpc(SOL_FEED), b58)).toBeNull();
  });
});

describe("addDovesPrices", () => {
  it("reads the pinned account for a market order with no signed price, and judges its limit against it", async () => {
    const d = decodeApi("long100-usdc"); // limit $72.884286, no Pyth update in the transaction
    answer([variant(SOL_FEED, { price: 7_145_518_241n, timestampSec: 1_796_249_398n })]);
    await addDovesPrices(d, b58);
    expect(rpcCall).toHaveBeenCalledWith("getMultipleAccounts", [[SOL_FEED], { encoding: "base64", commitment: "confirmed" }]);
    expect(perp(d).priceReference).toMatchObject({ source: "jupiter-doves", account: SOL_FEED, priceMicroUsd: "71455182" });
    expect(judgePriceLimit(perp(d), 1_796_249_400_000)).toMatchObject({ kind: "within", worseBps: 200n });
  });

  it("never reads for an order that carries a signed price, or that does not fill at the market", async () => {
    const signed = decodeApi("short5-btc");
    const ref = perp(signed).priceReference;
    await addDovesPrices(signed, b58);
    const limitOrder = decodeApi("limit-eth");
    await addDovesPrices({ ...limitOrder, trades: limitOrder.trades!.map((t) => ({ ...t, priceReference: null })) }, b58);
    expect(rpcCall).not.toHaveBeenCalled();
    expect(perp(signed).priceReference).toBe(ref);
  });

  it("a failed read, or an account that fails a check, leaves the order without a reference", async () => {
    const failed = decodeApi("long100-usdc");
    vi.mocked(rpcCall).mockRejectedValue(new Error("rpc down"));
    await addDovesPrices(failed, b58);
    expect(perp(failed).priceReference).toBeNull();
    const forged = decodeApi("long100-usdc");
    answer([variant(SOL_FEED, { owner: "11111111111111111111111111111111" })]);
    await addDovesPrices(forged, b58);
    expect(perp(forged).priceReference).toBeNull();
    expect(judgePriceLimit(perp(forged), Date.now())).toMatchObject({ kind: "no-reference" });
  });
});
