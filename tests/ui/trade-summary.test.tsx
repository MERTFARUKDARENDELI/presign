// @vitest-environment jsdom
// Trade Guard's order summary in the DOM: on the pre-sign review card (a real review from analyzeSigning on the 100x
// long Jupiter's API built, passed through JSON as /api/presign/signing/analyze sends it) and in the transaction report.
// Only the RPC edge and the simulation are mocked.
import { SystemProgram } from "@solana/web3.js";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SigningReview } from "@/components/presign/SigningReview";
import { TradeSummary } from "@/components/trade/TradeSummary";
import { TransactionReport } from "@/components/transaction/TransactionReport";
import { toJson } from "@/lib/api/response";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning } from "@/lib/presign/signing";
import type { SigningReview as Review } from "@/lib/presign/types";
import { DOVES_AG_PRICE_FEEDS } from "@/lib/trade/doves-price";
import { summarizeTrades } from "@/lib/trade/summary";
import type { PerpOrder } from "@/lib/trade/types";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import type { TransactionAnalysis } from "@/lib/transaction/types";
import doves from "../fixtures/jupiter-doves-2026-12-03.json";
import perps from "../fixtures/jupiter-perps-2026-12-03.json";
import { buildTx, key, WALLET } from "../helpers/fixtures";

// One realm for Buffer and Uint8Array, as on a page (see review-components.test.tsx).
vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor;
  globalThis.ArrayBuffer = Buffer.alloc(0).buffer.constructor as ArrayBufferConstructor;
});
const chain = vi.hoisted(() => ({ doves: null as unknown }));
vi.mock("@/lib/solana/client", async (o) => ({
  ...(await o<object>()),
  rpcCall: vi.fn(async (method: string, params: unknown[]) => {
    const ok = (result: unknown) => ({ result, source: "HELIUS_RPC", fallbackUsed: false });
    if (method === "getSignaturesForAddress") return ok([]);
    if (method === "getMultipleAccounts" && chain.doves && (params[0] as string[])[0] === DOVES_AG_PRICE_FEEDS.SOL) return ok({ context: { slot: 1 }, value: [chain.doves] });
    if (method === "getMultipleAccounts" || method === "getAccountInfo") return ok({ context: { slot: 1 }, value: method === "getAccountInfo" ? null : (params[0] as string[]).map(() => null) });
    throw new Error(`unexpected rpc ${method}`);
  }),
}));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn(), resolveLookupTables: vi.fn() }));
const wallet = vi.hoisted(() => ({ publicKey: null as { toBase58(): string } | null, signTransaction: vi.fn(), signMessage: vi.fn(), wallet: null }));
vi.mock("@solana/wallet-adapter-react", async (o) => ({ ...(await o<object>()), useWallet: () => wallet }));

const SID = `session-${"d".repeat(24)}`;
const order = perps.api["long100-usdc"];
const OWNER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

async function reviewOf(payload: string, walletAddress: string): Promise<Review> {
  return JSON.parse(toJson(await analyzeSigning({ type: "TRANSACTION", payload, payloadEncoding: "base64", walletAddress }, SID))) as Review;
}
/** The card's own section; the full report inside "Full decoded evidence" (a <details>) has its own panel. */
const tradeSection = () => screen.queryAllByRole("heading", { level: 3, name: /^Trading orders?$/ }).find((h) => !h.closest("details")) ?? null;

beforeEach(() => {
  resetReplayRegistry();
  chain.doves = null;
  vi.mocked(resolveLookupTables).mockResolvedValue(order.loadedAddresses as Awaited<ReturnType<typeof resolveLookupTables>>);
  vi.mocked(simulateTransaction).mockImplementation((async (_t: unknown, _d: unknown, wallets: string[]) => ({
    effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 10, preStateSlot: 10, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: wallets[0], preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [] },
    effectsStatus: "COMPLETE", tokenAccountOwners: {}, tokenAccountMints: {}, innerInstructions: null,
  })) as unknown as typeof simulateTransaction);
  wallet.publicKey = { toBase58: () => OWNER };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SigningReview: trading orders", () => {
  it("the review card shows what the order asks for, next to the verdict that rates it", async () => {
    const review = await reviewOf(order.response.serializedTxBase64, OWNER);
    expect(review.decision.technicalValidation).toBe("VALID");
    render(<SigningReview review={review} />);
    const section = tradeSection()!.closest("section")!;
    expect(within(section).getByText("Open or add to: SOL long")).toBeTruthy();
    expect(within(section).getByText("Jupiter Perps")).toBeTruthy();
    expect(section.textContent).toContain("at least 92.9x (USDC input counted at $1)");
    expect(section.textContent).toContain("$72.884286");
    expect(section.textContent).toContain("None to compare with");
    expect(section.textContent).toContain("This summary rates nothing");
    // The verdict is still the risk level: the 92.9x leverage signal is on the same card.
    expect(screen.getAllByText("Very high leverage").length).toBeGreaterThan(0);
  });

  it("the price read from Jupiter's oracle account before signing is shown with the account it came from", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_796_249_400_000);
    const b = Buffer.from((doves.accounts as Record<string, { data: string }>)[DOVES_AG_PRICE_FEEDS.SOL].data, "base64");
    b.writeBigUInt64LE(7_145_518_241n, 168);
    b.writeBigInt64LE(1_796_249_398n, 177);
    chain.doves = { owner: (doves.accounts as Record<string, { owner: string }>)[DOVES_AG_PRICE_FEEDS.SOL].owner, data: [b.toString("base64"), "base64"] };
    const review = await reviewOf(order.response.serializedTxBase64, OWNER);
    render(<SigningReview review={review} />);
    const compared = "$71.455182 (Jupiter's oracle account FYq2…5zXh, updated 2026-12-02 22:09:58 UTC, read at analysis); the limit lets it fill up to 2.0% worse";
    expect(tradeSection()!.closest("section")!.textContent).toContain(compared);
    cleanup();
    // The report judges it at the same order time the analysis used (TransactionAnalysis.orderTimeMs), not at render time.
    vi.setSystemTime(1_796_249_400_000 + 600_000);
    render(<TransactionReport analysis={review.transaction as TransactionAnalysis} />);
    expect(screen.getByRole("heading", { name: "Trading order" }).closest("section")!.textContent).toContain(compared);
  });

  it("a price too old for the order's time is shown as not compared, with the word Check", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_796_249_400_000);
    const b = Buffer.from((doves.accounts as Record<string, { data: string }>)[DOVES_AG_PRICE_FEEDS.SOL].data, "base64");
    b.writeBigUInt64LE(7_145_518_241n, 168);
    b.writeBigInt64LE(1_796_249_398n, 177);
    chain.doves = { owner: (doves.accounts as Record<string, { owner: string }>)[DOVES_AG_PRICE_FEEDS.SOL].owner, data: [b.toString("base64"), "base64"] };
    const review = await reviewOf(order.response.serializedTxBase64, OWNER);
    const analysis = review.transaction as TransactionAnalysis;
    render(<TransactionReport analysis={{ ...analysis, orderTimeMs: (analysis.orderTimeMs ?? 0) + 600_000 }} />);
    const dd = screen.getByText(/not compared with the limit/).closest("dd")!;
    expect(dd.textContent).toContain("was published 602 s before the order's time, more than the 120 s Presign accepts");
    expect(dd.textContent?.trim().startsWith("Check")).toBe(true);
  });

  it("a request Presign cannot verify shows no order summary", async () => {
    const review = await reviewOf(order.response.serializedTxBase64, OWNER);
    render(<SigningReview review={{ ...review, decision: { ...review.decision, technicalValidation: "UNVERIFIABLE" } }} />);
    expect(tradeSection()).toBeNull();
  });

  it("a transaction that places no order has no trading section", async () => {
    vi.mocked(resolveLookupTables).mockResolvedValue(null);
    wallet.publicKey = WALLET;
    const review = await reviewOf(buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: key(2), lamports: 1 })]).base64, WALLET.toBase58());
    render(<SigningReview review={review} />);
    expect(review.decision.technicalValidation).toBe("VALID");
    expect(tradeSection()).toBeNull();
  });
});

describe("TransactionReport and TradeSummary", () => {
  it("the transaction report has the same summary as a panel", async () => {
    const review = await reviewOf(order.response.serializedTxBase64, OWNER);
    render(<TransactionReport analysis={review.transaction as TransactionAnalysis} />);
    const panel = screen.getByRole("heading", { name: "Trading order" }).closest("section")!;
    expect(panel.textContent).toContain("Open or add to: SOL long");
  });

  it("a fact that needs attention carries the word Check and an icon hidden from screen readers, not only a color", () => {
    const o = (summarizeTrades as unknown as (t: PerpOrder[]) => ReturnType<typeof summarizeTrades>);
    const base: PerpOrder = { kind: "perp-order", venue: "jupiter-perps", instruction: 4, instructionName: "createDecreasePositionMarketRequest", action: "DECREASE", owner: OWNER, market: "SOL", marketCustody: null, side: "SHORT", sideSource: "instruction", collateralAsset: "USDC", sizeUsdMicro: "1000000", collateralUsdDeltaMicro: "0", entirePosition: false, input: null, inputInstruction: null, priceLimitMicroUsd: "18446744073709551615", priceLimitUnbounded: true, priceReference: null, triggerPriceMicroUsd: null, triggerAboveThreshold: null, receivingAccount: null, desiredMint: null, receivingAccountIsOwnerAta: null, leverageAtLeast: null, leverageBasis: null };
    render(<TradeSummary items={o([base])} />);
    const dd = screen.getByText(/Any price: the order sets no limit/).closest("dd")!;
    expect(dd.textContent?.trim()).toBe("CheckAny price: the order sets no limit");
    expect(dd.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    cleanup();
    const { container } = render(<TradeSummary items={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
