import type { PerpOrder, PriceReference } from "./types";

/**
 * Pyth Lazer prices that a transaction carries signed, used as the market price a Jupiter Perps slippage limit is
 * judged against (lib/trade/price-limit.ts).
 *
 * Jupiter's Perps API refreshes the oracle in the same transaction as the order: an Ed25519 signature check (native
 * precompile) over a Pyth Lazer payload, then Doves' `updateManyWithPythLazer`, which hands the message to the Pyth
 * Lazer program. A price is taken from an Ed25519 check only when the public key it checks is a signer Pyth's own
 * storage account trusts and the bytes it checks parse completely as a Lazer payload. The precompile fails the whole
 * transaction when any signature in it is invalid, so if the transaction executes, the price was signed by Pyth; if
 * the signature is forged, nothing executes and no order fills at all. Presign does not check the signature itself.
 *
 * Formats from pyth-lazer-protocol 0.35.0 (src/payload.rs, src/message.rs; all integers little-endian), checked against
 * mainnet transactions recorded 2026-12-03 (tests/fixtures/jupiter-perps-2026-12-03.json).
 */

export const PYTH_LAZER_PROGRAM_ID = "pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt";
export const PYTH_LAZER_STORAGE = "3rdJbqfnagQ4yx9HXJViD4zc4xpiSqmFsKpPuSCQVyQL";

/**
 * The signers Pyth Lazer's storage account trusts on mainnet, with the time each stops being trusted (unix seconds).
 * Read from that account (owner PYTH_LAZER_PROGRAM_ID) on 2026-12-03 at slot 477012265: one signer. A key Pyth adds
 * later is not trusted here until this list is updated; its prices then count as no reference (fail closed).
 */
export const PYTH_LAZER_TRUSTED_SIGNERS: ReadonlyArray<{ publicKey: string; expiresAt: number }> = [{ publicKey: "9gKEEcFzSd1PDYBKWAKZi4Sq4ZCUaVX5oTr8kEjdwsfR", expiresAt: 2052483257 }];

/** Lazer feed ids of the Jupiter Perps markets (each matches the API's quote and Doves' feed account in the fixtures). */
export const PYTH_LAZER_FEEDS: Readonly<Record<number, string>> = { 1: "BTC", 2: "ETH", 6: "SOL" };

const PAYLOAD_FORMAT_MAGIC = 2479346549;
const USD_DECIMALS = 6;

/** Property ids in declaration order of `PriceFeedProperty` (0.35.0) and how each value is encoded. */
const PRICE_LIKE = new Set([0, 1, 2, 5, 10, 11]); // Price, BestBidPrice, BestAskPrice, Confidence, EmaPrice, EmaConfidence: i64, 0 = none
const TWO_BYTES = new Set([3, 4, 9]); // PublisherCount u16, Exponent i16, MarketSession i16
const FLAGGED_U64 = new Set([6, 7, 8, 12]); // FundingRate, FundingTimestamp, FundingRateInterval, FeedUpdateTimestamp: u8 flag, then 8 bytes
const PROP_PRICE = 0;
const PROP_EXPONENT = 4;

export interface LazerFeed {
  feedId: number;
  /** Price mantissa; null when the payload says none. */
  price: bigint | null;
  exponent: number | null;
}

export interface LazerPayload {
  timestampUs: bigint;
  channel: number;
  feeds: LazerFeed[];
}

/**
 * A Lazer payload, or null unless the bytes are exactly one: right magic, every property id known, nothing left over.
 * An id added in a later protocol version cannot be skipped (its size is unknown), so such a payload gives no price.
 */
export function parseLazerPayload(bytes: Uint8Array): LazerPayload | null {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const need = (n: number) => o + n <= view.length;
  if (!need(14) || view.readUInt32LE(0) !== PAYLOAD_FORMAT_MAGIC) return null;
  o = 4;
  const timestampUs = view.readBigUInt64LE(o);
  o += 8;
  const channel = view[o++];
  const count = view[o++];
  const feeds: LazerFeed[] = [];
  for (let f = 0; f < count; f++) {
    if (!need(5)) return null;
    const feed: LazerFeed = { feedId: view.readUInt32LE(o), price: null, exponent: null };
    o += 4;
    const props = view[o++];
    for (let p = 0; p < props; p++) {
      if (!need(1)) return null;
      const id = view[o++];
      if (PRICE_LIKE.has(id)) {
        if (!need(8)) return null;
        const v = view.readBigInt64LE(o);
        if (id === PROP_PRICE) feed.price = v === 0n ? null : v;
        o += 8;
      } else if (TWO_BYTES.has(id)) {
        if (!need(2)) return null;
        if (id === PROP_EXPONENT) feed.exponent = view.readInt16LE(o);
        o += 2;
      } else if (FLAGGED_U64.has(id)) {
        if (!need(1)) return null;
        const present = view[o++];
        if (present > 1 || (present === 1 && !need(8))) return null;
        if (present === 1) o += 8;
      } else return null;
    }
    feeds.push(feed);
  }
  return o === view.length ? { timestampUs, channel, feeds } : null;
}

/** USD micro-units of `mantissa × 10^exponent`, rounded down; null for a price that is not positive. */
export function toMicroUsd(mantissa: bigint, exponent: number): bigint | null {
  if (mantissa <= 0n || exponent < -30 || exponent > 30) return null;
  const shift = exponent + USD_DECIMALS;
  return shift >= 0 ? mantissa * 10n ** BigInt(shift) : mantissa / 10n ** BigInt(-shift);
}

/**
 * The Perps-market prices one Ed25519 check proves, or none. `publicKey` and `message` are what the precompile checks
 * (resolved from its offsets), `instruction` the check's own index.
 */
export function lazerReferences(check: { instruction: number; publicKey: string | null; message: Uint8Array }): PriceReference[] {
  const signer = PYTH_LAZER_TRUSTED_SIGNERS.find((s) => s.publicKey === check.publicKey);
  if (!signer) return [];
  const payload = parseLazerPayload(check.message);
  if (!payload) return [];
  const publishedAtMs = Number(payload.timestampUs / 1000n);
  // A signer is trusted only for what it signed before its expiry (the Lazer program's own rule at verification).
  if (!Number.isSafeInteger(publishedAtMs) || publishedAtMs >= signer.expiresAt * 1000) return [];
  const refs: PriceReference[] = [];
  for (const f of payload.feeds) {
    const market = PYTH_LAZER_FEEDS[f.feedId];
    if (!market || f.price === null || f.exponent === null) continue;
    const micro = toMicroUsd(f.price, f.exponent);
    if (micro === null || micro === 0n) continue;
    refs.push({ source: "pyth-lazer", instruction: check.instruction, account: null, feedId: f.feedId, market, priceMicroUsd: micro.toString(), publishedAtMs, signer: signer.publicKey });
  }
  return refs;
}

/** The most recent signed price for the order's market, or null. Older genuine prices are never preferred. */
export function referenceFor(market: PerpOrder["market"], refs: readonly PriceReference[] | undefined): PriceReference | null {
  if (!market || !refs?.length) return null;
  let best: PriceReference | null = null;
  for (const r of refs) if (r.market === market && (!best || r.publishedAtMs > best.publishedAtMs)) best = r;
  return best;
}
