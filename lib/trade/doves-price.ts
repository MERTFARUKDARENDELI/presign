import "server-only";
import { logger } from "@/lib/api/logger";
import { rpcCall } from "@/lib/solana/client";
import { JUPITER_DOVES_PROGRAM_ID } from "@/lib/solana/constants";
import type { DecodedTransaction } from "@/lib/transaction/types";
import { JLP_CUSTODIES } from "./jupiter-perps";
import { toMicroUsd } from "./pyth-lazer";
import type { PerpOrder, PriceReference } from "./types";

/**
 * The price Jupiter Perps fills an order at, read from the chain: each JLP custody names a Doves `AgPriceFeed`
 * account (its "custodyDovesPriceAccount"), which Jupiter's keepers keep current. It is the second reference for a
 * perps price limit (lib/trade/price-limit.ts) when the transaction carries no price signed by Pyth: Jupiter's API
 * leaves that update out when the on-chain price is current enough (2 of the 5 orders recorded on 2026-12-03).
 *
 * Read only for a transaction about to be signed, at the time of analysis: an account read now says nothing about
 * the price when an executed transaction ran, nor when a durable-nonce transaction will. Addresses are pinned, never
 * taken from the transaction, and an account counts only when the Doves program owns it, it has the AgPriceFeed
 * discriminator and it prices the market's own mint. Layout from the program's on-chain Anchor IDL (read 2026-12-03),
 * checked against the accounts in tests/fixtures/jupiter-doves-2026-12-03.json.
 */

/** Each market's Doves AgPriceFeed, as its JLP custody names it (byte 384 of the custody, read 2026-12-03, slot 477019218). */
export const DOVES_AG_PRICE_FEEDS: Readonly<Record<string, string>> = {
  SOL: "FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh",
  ETH: "AFZnHPzy4mvVCffrVwhewHbFc93uTHvDSFrVH7GtfXF1",
  BTC: "hUqAT1KQ7eW1i6Csp9CXYtpPfSAvi835V7wKi5fRfmC",
};

const AG_PRICE_FEED_DISCRIMINATOR = Buffer.from([112, 249, 139, 217, 215, 208, 249, 54]);
// Borsh after the discriminator: mint, edge_feed, cl_feed, pyth_feed (pubkeys), pyth_feed_id [u8; 32], price u64,
// expo i8, timestamp i64 (unix seconds), config (u32, u32, u64), bump u8, pyth_lazer_feed, redstone_feed (pubkeys).
const MINT = 8;
const PRICE = 168;
const EXPO = 176;
const TIMESTAMP = 177;
const MIN_LENGTH = 266;

export interface AgPriceFeed {
  mint: Uint8Array;
  price: bigint;
  expo: number;
  timestampSec: bigint;
}

export function parseAgPriceFeed(data: Uint8Array): AgPriceFeed | null {
  if (data.length < MIN_LENGTH) return null;
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (!view.subarray(0, 8).equals(AG_PRICE_FEED_DISCRIMINATOR)) return null;
  return { mint: view.subarray(MINT, MINT + 32), price: view.readBigUInt64LE(PRICE), expo: view.readInt8(EXPO), timestampSec: view.readBigInt64LE(TIMESTAMP) };
}

const MINT_OF: Record<string, string> = Object.fromEntries(Object.values(JLP_CUSTODIES).filter((c) => !c.stable).map((c) => [c.asset, c.mint]));

/** One reference from an account as getMultipleAccounts returns it (base64), or null unless it passes every check. */
export function dovesReference(market: string, account: { owner?: unknown; data?: unknown } | null | undefined, mintToBase58: (b: Uint8Array) => string): PriceReference | null {
  const address = DOVES_AG_PRICE_FEEDS[market];
  if (!address || !account || account.owner !== JUPITER_DOVES_PROGRAM_ID || !Array.isArray(account.data) || typeof account.data[0] !== "string") return null;
  const feed = parseAgPriceFeed(Buffer.from(account.data[0], "base64"));
  if (!feed || mintToBase58(feed.mint) !== MINT_OF[market]) return null;
  const micro = toMicroUsd(feed.price, feed.expo);
  const publishedAtMs = Number(feed.timestampSec) * 1000;
  if (micro === null || micro === 0n || !Number.isSafeInteger(publishedAtMs) || publishedAtMs <= 0) return null;
  return { source: "jupiter-doves", instruction: null, account: address, feedId: null, market, priceMicroUsd: micro.toString(), publishedAtMs, signer: null };
}

/**
 * Gives every market order (open or close at the market) that has no signed price in the transaction the price in its
 * market's Doves account, read now. A failed read leaves the order without a reference (its limit is then unverifiable
 * for a policy, never a pass). The caller decides when a read is meaningful: a transaction about to be signed, with no
 * durable nonce.
 */
export async function addDovesPrices(decoded: DecodedTransaction, mintToBase58: (b: Uint8Array) => string): Promise<void> {
  const missing = (decoded.trades ?? []).filter((t): t is PerpOrder => t.kind === "perp-order" && !t.priceReference && t.market !== null && (t.action === "INCREASE" || t.action === "DECREASE") && DOVES_AG_PRICE_FEEDS[t.market] !== undefined);
  if (!missing.length) return;
  const markets = [...new Set(missing.map((t) => t.market!))];
  let accounts: unknown;
  try {
    const res = await rpcCall<{ value: unknown }>("getMultipleAccounts", [markets.map((m) => DOVES_AG_PRICE_FEEDS[m]), { encoding: "base64", commitment: "confirmed" }]);
    accounts = res.result.value;
  } catch {
    logger.warn("doves.price_unavailable", { markets: markets.length });
    return;
  }
  if (!Array.isArray(accounts)) return;
  const refs = markets.map((m, i) => dovesReference(m, accounts[i] as { owner?: unknown; data?: unknown } | null, mintToBase58)).filter((r): r is PriceReference => r !== null);
  if (!refs.length) return;
  (decoded.priceReferences ??= []).push(...refs);
  for (const t of missing) t.priceReference = refs.find((r) => r.market === t.market) ?? null;
}
