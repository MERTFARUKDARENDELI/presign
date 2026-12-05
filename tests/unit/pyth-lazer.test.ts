import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { applyPolicy, evaluatePolicy } from "@/lib/policy/evaluate";
import { policySchema } from "@/lib/policy/schema";
import { evaluateTrading, tradeCoverage } from "@/lib/policy/trading";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { judgePriceLimit, PRICE_LIMIT } from "@/lib/trade/price-limit";
import { lazerReferences, parseLazerPayload, PYTH_LAZER_TRUSTED_SIGNERS, referenceFor } from "@/lib/trade/pyth-lazer";
import type { VaultPayload } from "@/lib/multisig/types";
import type { PerpOrder, PriceReference } from "@/lib/trade/types";
import { decodeTransaction, mergeCpiEffects } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";

// A Jupiter Perps slippage limit judged against the market price the same transaction carries signed by Pyth (push
// security review 2026-12-03: only u64::MAX and 0 were caught, so u64::MAX − 1 passed as a limit). Orders are real
// mainnet transactions and unsigned orders Jupiter's API built; variants are edits of them.

type Meta = Parameters<typeof effectsFromMeta>[1];
type Inner = Parameters<typeof applyInnerInstructions>[1];
const PYTH = PYTH_LAZER_TRUSTED_SIGNERS[0].publicKey;
const U64_MAX_MINUS_1 = (2n ** 64n - 2n).toString();
const toTx = (b64: string) => VersionedTransaction.deserialize(Buffer.from(b64, "base64"));

const fixture = (kind: string) => perps.transactions.find((t) => t.kind === kind)!;
function executed(kind: string, edit?: (tx: VersionedTransaction) => void) {
  const f = fixture(kind);
  const tx = toTx(f.transaction);
  edit?.(tx);
  const decoded = decodeTransaction(tx, { loadedAddresses: f.meta.loadedAddresses, verifiedPrecompiles: true });
  applyInnerInstructions(decoded, (f.meta as unknown as { innerInstructions: Inner }).innerInstructions, "EXECUTED");
  const { effects, tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Meta, f.slot);
  return { decoded, effects, owners: tokenAccountOwners, orderTimeMs: f.blockTime * 1000 };
}
const api = (k: keyof typeof perps.api) => decodeTransaction(toTx(perps.api[k].response.serializedTxBase64), { loadedAddresses: perps.api[k].loadedAddresses, verifiedPrecompiles: true });
const perp = (d: { trades?: unknown[] }) => d.trades!.find((t) => (t as PerpOrder).kind === "perp-order") as PerpOrder;

/** The 50 signed bytes of the SOL price in the recorded instantIncreasePosition (Doves instruction #6, offset 114). */
const signedSol = () => Buffer.from(toTx(fixture("instantIncreasePosition").transaction).message.compiledInstructions[6].data.subarray(114, 164));

/** A Lazer payload: magic, timestamp (µs), channel, then feeds of [property id, value bytes] pairs. */
function payload(timestampUs: bigint, feeds: Array<{ id: number; props: Array<[number, Buffer]> }>): Buffer {
  const head = Buffer.alloc(14);
  head.writeUInt32LE(2479346549, 0);
  head.writeBigUInt64LE(timestampUs, 4);
  head[12] = 3;
  head[13] = feeds.length;
  const parts = [head];
  for (const f of feeds) {
    const h = Buffer.alloc(5);
    h.writeUInt32LE(f.id, 0);
    h[4] = f.props.length;
    parts.push(h, ...f.props.map(([id, v]) => Buffer.concat([Buffer.from([id]), v])));
  }
  return Buffer.concat(parts);
}
const i64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(v);
  return b;
};
const i16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeInt16LE(v);
  return b;
};

const policy = (trading: object) => policySchema.parse({ version: 1, name: "Agent", trading });
function rate(c: ReturnType<typeof executed>, orderTimeMs: number | null = c.orderTimeMs) {
  const risk = evaluateTransactionRisk({ decoded: c.decoded, effects: c.effects, wallet: c.decoded.feePayer, tokenAccountOwners: c.owners, effectsStatus: "COMPLETE", orderTimeMs });
  const report = evaluatePolicy(policy({ requirePriceLimit: true }), { mode: "transaction", multisig: null, account: null, controlled: [], payloads: [], configActions: [], usesDurableNonce: false, trades: c.decoded.trades, tradeGaps: tradeCoverage(c.decoded) }, { guardProgram: null, orderTimeMs });
  const withPolicy = applyPolicy(risk, report);
  return {
    limitSignals: risk.signals.filter((s) => s.code.startsWith("PERP_NO_PRICE_LIMIT")),
    check: report.checks[0],
    without: gateFor(risk.level, risk.status, risk.signals),
    with: gateFor(withPolicy.level, withPolicy.status, withPolicy.signals),
  };
}
/** The recorded instantIncreasePosition with its priceSlippage ($73.006566, u64 LE in its data) replaced. */
const OPEN_LIMIT = 73_006_566n;
const withLimit = (micro: string) => (tx: VersionedTransaction) => {
  const order = perp(decodeTransaction(tx, { loadedAddresses: fixture("instantIncreasePosition").meta.loadedAddresses }));
  const ix = tx.message.compiledInstructions[order.instruction];
  const data = Buffer.from(ix.data);
  const old = Buffer.alloc(8);
  old.writeBigUInt64LE(OPEN_LIMIT);
  const at = data.indexOf(old);
  if (at < 0 || data.indexOf(old, at + 1) >= 0) throw new Error("the limit is not found exactly once");
  data.writeBigUInt64LE(BigInt(micro), at);
  ix.data = Uint8Array.from(data);
};
const OPEN = perp(executed("instantIncreasePosition").decoded).instruction;
const CLOSE = perp(executed("instantDecreasePosition2").decoded).instruction;

describe("signed Pyth Lazer prices in a transaction", () => {
  it("a recorded order carries SOL at $71.575065 signed by Pyth's trusted key, published 2.4 s before its block", () => {
    const { decoded, orderTimeMs } = executed("instantIncreasePosition");
    const ref: PriceReference = { source: "pyth-lazer", instruction: 5, account: null, feedId: 6, market: "SOL", priceMicroUsd: "71575065", publishedAtMs: 1_796_248_833_600, signer: PYTH };
    expect(decoded.priceReferences).toEqual([ref]);
    expect(perp(decoded).priceReference).toEqual(ref);
    expect(orderTimeMs - ref.publishedAtMs).toBe(2_400);
  });

  it("Jupiter's API orders carry BTC (feed 1) and ETH (feed 2) the same way; one without a price update carries none", () => {
    expect(api("short5-btc").priceReferences).toEqual([expect.objectContaining({ feedId: 1, market: "BTC", priceMicroUsd: "59220528349" })]);
    expect(api("limit-eth").priceReferences).toEqual([expect.objectContaining({ feedId: 2, market: "ETH", priceMicroUsd: "1658515163" })]);
    expect(api("long100-usdc").priceReferences).toEqual([]);
    expect(perp(api("long100-usdc")).priceReference).toBeNull();
  });

  it("the payload parses only when it is exactly one: magic, known property ids, nothing missing or left over", () => {
    expect(parseLazerPayload(signedSol())).toEqual({ timestampUs: 1_796_248_833_600_000n, channel: 3, feeds: [{ feedId: 6, price: 7_157_506_542n, exponent: -8 }] });
    const edit = (f: (b: Buffer) => Buffer) => parseLazerPayload(f(signedSol()));
    expect(edit((b) => (b.writeUInt32LE(0, 0), b))).toBeNull(); // another format
    expect(edit((b) => ((b[19] = 13), b))).toBeNull(); // a property id this version does not know: its size is unknown
    expect(edit((b) => ((b[41] = 2), b))).toBeNull(); // an optional value's flag must be 0 or 1
    expect(edit((b) => Buffer.concat([b, Buffer.from([0])]))).toBeNull();
    expect(edit((b) => b.subarray(0, 49))).toBeNull();
  });

  it("a price counts only from Pyth's trusted key, for a Perps market, with a positive price and an exponent, signed before the key expires", () => {
    const ok = payload(1_796_248_833_600_000n, [{ id: 6, props: [[0, i64(7_157_506_542n)], [4, i16(-8)]] }]);
    const refs = (message: Buffer, publicKey: string | null = PYTH) => lazerReferences({ instruction: 2, publicKey, message });
    expect(refs(ok)).toEqual([expect.objectContaining({ market: "SOL", priceMicroUsd: "71575065", instruction: 2 })]);
    expect(refs(ok, new PublicKey(Buffer.alloc(32, 7)).toBase58())).toEqual([]);
    expect(refs(ok, null)).toEqual([]);
    expect(refs(payload(1_796_248_833_600_000n, [{ id: 99, props: [[0, i64(1n)], [4, i16(-8)]] }]))).toEqual([]);
    expect(refs(payload(1_796_248_833_600_000n, [{ id: 6, props: [[0, i64(0n)], [4, i16(-8)]] }]))).toEqual([]);
    expect(refs(payload(1_796_248_833_600_000n, [{ id: 6, props: [[0, i64(-5n)], [4, i16(-8)]] }]))).toEqual([]);
    expect(refs(payload(1_796_248_833_600_000n, [{ id: 6, props: [[0, i64(7_157_506_542n)]] }]))).toEqual([]);
    const expiry = BigInt(PYTH_LAZER_TRUSTED_SIGNERS[0].expiresAt) * 1_000_000n;
    expect(refs(payload(expiry, [{ id: 6, props: [[0, i64(7_157_506_542n)], [4, i16(-8)]] }]))).toEqual([]);
    expect(refs(payload(expiry - 1n, [{ id: 6, props: [[0, i64(7_157_506_542n)], [4, i16(-8)]] }]))).toHaveLength(1);
  });

  it("a price whose signature is checked against another key gives no reference", () => {
    const { decoded } = executed("instantIncreasePosition", (tx) => {
      tx.message.compiledInstructions[6].data[80] ^= 1; // the public key the Ed25519 check reads
    });
    expect(decoded.priceReferences).toEqual([]);
    expect(perp(decoded).priceReference).toBeNull();
  });

  it("a message another program runs (a Squads vault transaction) gives no signed price: nothing verifies its Ed25519 checks", () => {
    // Security review 2026-12-03: through CPI the precompile verifies nothing, so a forged "Pyth" price would pass.
    const f = fixture("instantIncreasePosition");
    const asPayload = decodeTransaction(toTx(f.transaction), { loadedAddresses: f.meta.loadedAddresses });
    expect(asPayload.priceReferences).toEqual([]);
    expect(perp(asPayload).priceReference).toBeNull();
  });

  it("an order takes the newest price for its own market only", () => {
    const ref = (market: string, publishedAtMs: number): PriceReference => ({ source: "pyth-lazer", instruction: 1, account: null, feedId: 6, market, priceMicroUsd: "1", publishedAtMs, signer: PYTH });
    const refs = [ref("SOL", 10), ref("SOL", 30), ref("BTC", 50), ref("SOL", 20)];
    expect(referenceFor("SOL", refs)?.publishedAtMs).toBe(30);
    expect(referenceFor("ETH", refs)).toBeNull();
    expect(referenceFor(null, refs)).toBeNull();
  });

  it("an order placed through a CPI is judged against the transaction's own signed prices", () => {
    const { decoded } = executed("instantIncreasePosition");
    const order = { ...perp(decoded), priceReference: null };
    mergeCpiEffects(decoded, { solTransfers: [], tokenTransfers: [], approvals: [], authorityChanges: [], closes: [], trades: [order] });
    expect(decoded.trades!.at(-1)).toMatchObject({ cpi: true, priceReference: { market: "SOL", priceMicroUsd: "71575065" } });
  });
});

describe("a perps price limit judged against the signed price", () => {
  it("the recorded open (limit 2% over the signed price, judged at its block time) passes and raises nothing", () => {
    const r = rate(executed("instantIncreasePosition"));
    expect(judgePriceLimit(perp(executed("instantIncreasePosition").decoded), executed("instantIncreasePosition").orderTimeMs)).toMatchObject({ kind: "within", worseBps: 199n });
    expect(r.limitSignals).toEqual([]);
    expect(r.check).toMatchObject({ rule: "tradingRequirePriceLimit", status: "pass" });
  });

  it("u64::MAX − 1 is no limit: the risk rule rates it like u64::MAX and the policy blocks it (the review's bypass)", () => {
    const r = rate(executed("instantIncreasePosition", withLimit(U64_MAX_MINUS_1)));
    expect(r.limitSignals).toEqual([expect.objectContaining({ code: `PERP_NO_PRICE_LIMIT:${OPEN}`, severity: "MEDIUM", title: "Opens at almost any price" })]);
    expect(r.limitSignals[0].description).toContain("more than 1,000,000% worse than the SOL price Pyth signed in this transaction ($71.575065)");
    expect(r.check).toMatchObject({ status: "violation", findings: [expect.stringContaining("a limit more than 10.0% from it protects nothing")] });
    expect(r).toMatchObject({ without: "require_human_review", with: "block" });
  });

  it("10% is the band: a limit 10.00% worse passes, 10.01% worse is no limit", () => {
    // $71.575065 × 1.1 = $78.7325715; 1.1001 × it = $78.739729.
    expect(rate(executed("instantIncreasePosition", withLimit("78732571"))).check.status).toBe("pass");
    const over = rate(executed("instantIncreasePosition", withLimit("78739730")));
    expect(over.check).toMatchObject({ status: "violation", findings: [expect.stringContaining("accepts a fill 10.0% worse")] });
    expect(over.limitSignals).toHaveLength(1);
    expect(PRICE_LIMIT.bandBps).toBe(1000);
  });

  it("a sell is judged from below: a BTC short whose limit is $0.000001 is no limit", () => {
    const d = api("short5-btc");
    const order = perp(d);
    const at = order.priceReference!.publishedAtMs + 5_000;
    expect(judgePriceLimit(order, at)).toMatchObject({ kind: "within", worseBps: 199n });
    expect(judgePriceLimit({ ...order, priceLimitMicroUsd: "1" }, at)).toMatchObject({ kind: "beyond", worseBps: 9999n });
    expect(evaluateTrading({ requirePriceLimit: true }, [{ ...order, priceLimitMicroUsd: "1" }], [], at)[0]).toMatchObject({ status: "violation", findings: [expect.stringContaining("99.9% worse than the BTC price Pyth signed")] });
  });

  it("a closing order is judged the same way, and rated LOW like a close at any price", () => {
    const close = executed("instantDecreasePosition2"); // a short closed: buying back, limit 2% over the signed price
    expect(judgePriceLimit(perp(close.decoded), close.orderTimeMs)).toMatchObject({ kind: "within", worseBps: 200n });
    const order = { ...perp(close.decoded), priceLimitMicroUsd: U64_MAX_MINUS_1 };
    const signals = evaluateTransactionRisk({ decoded: { ...close.decoded, trades: [order] }, effects: close.effects, wallet: close.decoded.feePayer, tokenAccountOwners: close.owners, effectsStatus: "COMPLETE", orderTimeMs: close.orderTimeMs }).signals;
    expect(signals).toContainEqual(expect.objectContaining({ code: `PERP_NO_PRICE_LIMIT:${CLOSE}`, severity: "LOW", title: "Closes at almost any price" }));
  });

  it("a signed price that is not current cannot judge a limit: the policy cannot confirm it, the risk rule stays silent", () => {
    const c = executed("instantIncreasePosition", withLimit(U64_MAX_MINUS_1));
    const later = rate(c, c.orderTimeMs + 600_000);
    expect(later.check).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("was published 602 s before the order's time, more than the 120 s Presign accepts")] });
    expect(later.limitSignals).toEqual([]);
    expect(rate(c, c.orderTimeMs - 600_000).check.findings).toEqual([expect.stringContaining("598 s after the order's time")]);
    expect(rate(c, null).check).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("when it executes is unknown")] });
    expect(later.with).toBe("require_human_review");
  });

  it("without a signed price the policy cannot confirm a limit, and the u64::MAX / 0 values are still caught", () => {
    const d = api("long100-usdc");
    expect(evaluateTrading({ requirePriceLimit: true }, d.trades!, [], Date.now())[0]).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("its price limit of $72.884286 cannot be judged: the transaction carries no SOL price signed by Pyth's key")] });
    const close = executed("createDecreasePositionMarketRequest"); // u64::MAX, no price update in the transaction
    expect(rate(close).limitSignals).toEqual([expect.objectContaining({ title: "Closes at any price" })]);
    expect(rate(close).check).toMatchObject({ status: "violation", findings: [expect.stringContaining("accepts any price (its slippage limit is the largest possible value)")] });
  });

  it("orders in a vault payload are judged with no signed price, even one the payload's own decode carried", () => {
    const c = executed("instantIncreasePosition", withLimit(U64_MAX_MINUS_1));
    const p: VaultPayload = { source: "TRANSACTION_ACCOUNT", transaction: null, transactionIndex: "7", vaultIndex: 0, vault: c.decoded.feePayer, status: "DECODED", detail: null, decoded: c.decoded, privileged: [] };
    const r = evaluatePolicy(policy({ requirePriceLimit: true }), { mode: "proposal", multisig: null, account: null, controlled: [], payloads: [p], configActions: [], usesDurableNonce: false }, { guardProgram: null, orderTimeMs: c.orderTimeMs });
    expect(r.checks[0]).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("carries no SOL price signed by Pyth's key")] });
  });

  it("a transaction with a durable nonce can execute at any later time: no signed price is current for it", () => {
    const c = executed("instantIncreasePosition", withLimit(U64_MAX_MINUS_1));
    c.decoded.usesDurableNonce = true;
    const risk = evaluateTransactionRisk({ decoded: c.decoded, effects: c.effects, wallet: c.decoded.feePayer, tokenAccountOwners: c.owners, effectsStatus: "COMPLETE", now: new Date(c.orderTimeMs) });
    expect(risk.signals.filter((s) => s.code.startsWith("PERP_NO_PRICE_LIMIT"))).toEqual([]);
    const subject = { mode: "transaction" as const, multisig: null, account: null, controlled: [], payloads: [], configActions: [], usesDurableNonce: true, trades: c.decoded.trades, tradeGaps: [] };
    expect(evaluatePolicy(policy({ requirePriceLimit: true }), subject, { guardProgram: null }).checks[0]).toMatchObject({ status: "unverifiable", findings: [expect.stringContaining("when it executes is unknown")] });
  });

  it("a price signed for another market is not this order's reference", () => {
    const btc = api("short5-btc");
    expect(referenceFor("SOL", btc.priceReferences)).toBeNull();
    const order = { ...perp(btc), market: "SOL", priceReference: referenceFor("SOL", btc.priceReferences) };
    expect(judgePriceLimit(order, Date.now())).toMatchObject({ kind: "no-reference" });
  });
});
