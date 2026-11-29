// @vitest-environment jsdom
// React components in a DOM (audit 2026-10-18, CI-002): what tests/security/ai-reassurance.test.ts and
// presign-ui-honesty.test.ts could only check in the source. The reviews are real ones (analyzeSigning on real
// transactions, RPC and simulation mocked), passed through JSON as /api/presign/signing/analyze sends them. Every request
// the page makes goes through a stubbed fetch, and the connected wallet is a stand-in that records each signing call.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DemoSignClient from "@/app/demo/sign/DemoSignClient";
import { SigningReview } from "@/components/presign/SigningReview";
import { clearIdlCache } from "@/lib/anchor/source";
import { toJson } from "@/lib/api/response";
import { clearProposalHistoryCache } from "@/lib/multisig/history";
import { DEMO_MAINNET_STOP, DEMO_SCENARIO_INFO, type DemoScenario } from "@/lib/presign/demo-scenarios";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning } from "@/lib/presign/signing";
import type { SigningReview as Review } from "@/lib/presign/types";
import { rpcCall } from "@/lib/solana/client";
import { SQUADS_V4_PROGRAM_ID } from "@/lib/squads/constants";
import { proposalPda, transactionPda, vaultPda } from "@/lib/squads/pda";
import type { SquadsMessage } from "@/lib/squads/types";
import { simulateTransaction, type SimulationOutput } from "@/lib/transaction/simulate";
import { buildTx, key, WALLET } from "../helpers/fixtures";
import { accountInfoValue, multisigAccountBytes, proposalAccountBytes, vaultSolTransfer, vaultTransactionBytes, type ChainAccount } from "../helpers/squads";

// Vitest's jsdom environment puts jsdom's own Uint8Array and ArrayBuffer (another realm) on the global, so Node's Buffer,
// which @solana/web3.js builds transactions with, fails `instanceof Uint8Array`. A page has one realm: so do these tests.
vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor;
  globalThis.ArrayBuffer = Buffer.alloc(0).buffer.constructor as ArrayBufferConstructor;
});
vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn() }));
const wallet = vi.hoisted(() => ({ publicKey: null as { toBase58(): string } | null, signTransaction: vi.fn(), signMessage: vi.fn(), wallet: null }));
vi.mock("@solana/wallet-adapter-react", async (o) => ({ ...(await o<object>()), useWallet: () => wallet }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
// The demo as deployed for mainnet (NEXT_PUBLIC_SOLANA_CLUSTER unset or "mainnet-beta").
vi.mock("@/components/providers/WalletProviders", () => ({ CLIENT_CLUSTER: "mainnet-beta" }));

const SID = `session-${"c".repeat(24)}`;
const MS = key(80).toBase58();
const MEMBER = key(41);

const quiet = (address: string): SimulationOutput => ({
  effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 10, preStateSlot: 10, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address, preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [] },
  effectsStatus: "COMPLETE",
  tokenAccountOwners: {},
  tokenAccountMints: {},
  innerInstructions: null,
});

function serveChain(accounts: Map<string, ChainAccount>) {
  vi.mocked(rpcCall).mockImplementation((async (method: string, params: unknown[]) => {
    const ok = (result: unknown) => ({ result, source: "HELIUS_RPC", fallbackUsed: false });
    if (method === "getAccountInfo") return ok({ context: { slot: 1 }, value: accountInfoValue(accounts.get(params[0] as string)) });
    if (method === "getMultipleAccounts") return ok({ context: { slot: 1 }, value: (params[0] as string[]).map((a) => accountInfoValue(accounts.get(a))) });
    if (method === "getSignaturesForAddress") return ok([]);
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}

/** A vault transaction with one instruction for a program Presign cannot decode: the payload is decoded only in part. */
const unknownProgramCall = (vault: string): SquadsMessage => ({ numSigners: 1, numWritableSigners: 1, numWritableNonSigners: 0, accountKeys: [vault, key(77).toBase58()], instructions: [{ programIdIndex: 1, accountIndexes: [0], data: Uint8Array.from([9, 9, 9, 9]) }], addressTableLookups: [] });

/** vaultTransactionExecute of proposal #3 (as in presign-ui-honesty.test.ts); its transaction account decoded in full, in part, or missing. */
function proposalChain(payload: "decoded" | "partial" | "missing") {
  const m = new Map<string, ChainAccount>([
    [MS, { data: multisigAccountBytes({ members: [MEMBER.toBase58(), key(42).toBase58()], threshold: 2, transactionIndex: 3n }), owner: SQUADS_V4_PROGRAM_ID }],
    [proposalPda(MS, 3n), { data: proposalAccountBytes(MS, 3n, 3, [MEMBER.toBase58(), key(42).toBase58()]), owner: SQUADS_V4_PROGRAM_ID }],
  ]);
  const message = payload === "decoded" ? vaultSolTransfer(vaultPda(MS, 0), vaultPda(MS, 1), 1n) : unknownProgramCall(vaultPda(MS, 0));
  if (payload !== "missing") m.set(transactionPda(MS, 3n), { data: vaultTransactionBytes(MS, MEMBER.toBase58(), 3n, 0, message), owner: SQUADS_V4_PROGRAM_ID });
  return m;
}
const execute = () =>
  new TransactionInstruction({
    programId: new PublicKey(SQUADS_V4_PROGRAM_ID),
    keys: [[MS, false], [proposalPda(MS, 3n), true], [transactionPda(MS, 3n), false], [MEMBER.toBase58(), false]].map(([k, w], i) => ({ pubkey: new PublicKey(k as string), isSigner: i === 3, isWritable: w as boolean })),
    data: Buffer.from("c208a15799a419ab", "hex"),
  });

const transfer = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: key(2), lamports: 1 })]).base64;
// The wallet account itself handed to another program (as in scripts/extension-e2e.mjs): CRITICAL.
const reassign = () => buildTx([SystemProgram.assign({ accountPubkey: WALLET, programId: key(43) })]).base64;

/** A review as the page receives it from /api/presign/signing/analyze: JSON, bigints as strings. */
async function reviewOf(payload: string, walletAddress = WALLET.toBase58()): Promise<Review> {
  return JSON.parse(toJson(await analyzeSigning({ type: "TRANSACTION", payload, payloadEncoding: "base64", walletAddress }, SID))) as Review;
}

/** Stubs fetch with these API routes (each answers the request's JSON body); any other request is answered 404. */
function serveApi(routes: Record<string, (body: Record<string, unknown>) => unknown>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    const data = route?.(typeof init?.body === "string" ? JSON.parse(init.body) : {});
    const body = data === undefined ? { success: false, data: null, error: { code: "NOT_FOUND", message: "Not served in this test." } } : { success: true, data, error: null };
    return new Response(JSON.stringify(body), { status: data === undefined ? 404 : 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { paths: () => fetchMock.mock.calls.map(([input]) => String(input)), body: (i: number) => JSON.parse(String(fetchMock.mock.calls[i]?.[1]?.body)) as unknown };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

beforeEach(() => {
  resetReplayRegistry();
  clearIdlCache();
  clearProposalHistoryCache();
  serveChain(new Map());
  vi.mocked(simulateTransaction).mockReset().mockImplementation((async (_t: unknown, _d: unknown, wallets: string[]) => quiet(wallets[0] ?? WALLET.toBase58())) as unknown as typeof simulateTransaction);
  wallet.publicKey = WALLET;
  wallet.signTransaction.mockReset();
  wallet.signMessage.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// AI-001: the findings go to a third-party model only when the person asks for it.
describe("SigningReview — the AI explanation is sent only on request", () => {
  it("nothing reaches /api/presign/signing/explain before 'Explain with AI'; after it, this review's findings and token, once", async () => {
    const review = await reviewOf(transfer());
    expect(review.findings.technicalValidation).toBe("VALID");
    const api = serveApi({ "/api/presign/signing/explain": () => ({ available: true, text: "Explanation written for this test.", unavailableReason: null, provider: "claude" }) });
    render(<SigningReview review={review} />);
    const button = screen.getByRole("button", { name: "Explain with AI" });
    await settle();
    expect(api.paths()).toEqual([]);

    fireEvent.click(button);
    expect(await screen.findByText("Explanation written for this test.")).toBeTruthy();
    expect(api.paths()).toEqual(["/api/presign/signing/explain"]);
    expect(api.body(0)).toEqual({ findings: review.findings, findingsToken: review.findingsToken });
    expect(screen.queryByRole("button", { name: "Explain with AI" })).toBeNull();
  });

  it("a request Presign cannot verify offers no explanation and sends nothing", async () => {
    const review = await reviewOf(Buffer.from("random bytes, not a transaction").toString("base64"));
    expect(review.findings.technicalValidation).not.toBe("VALID");
    const api = serveApi({});
    render(<SigningReview review={review} />);
    await settle();
    expect(screen.queryByRole("button", { name: "Explain with AI" })).toBeNull();
    expect(screen.getByText(/nothing was sent to one/)).toBeTruthy();
    expect(api.paths()).toEqual([]);
  });
});

// UI-001: a proposal decoded only in part showed "Multisig control ✓ No authority change".
describe("SigningReview — the Multisig control row", () => {
  const controlRow = () => screen.getByText("Multisig control").closest("div")!;

  it("a proposal decoded only in part (an instruction for an unknown program): no ✓, the row is marked unknown", async () => {
    serveChain(proposalChain("partial"));
    const review = await reviewOf(buildTx([execute()], MEMBER).base64, MEMBER.toBase58());
    // A valid review: the multisig block is shown, and its row is what a council member reads.
    expect(review.decision.technicalValidation).toBe("VALID");
    expect(review.multisigSummary).toMatchObject({ contentsVerified: false, control: null });
    wallet.publicKey = MEMBER;
    serveApi({});
    render(<SigningReview review={review} />);
    const row = controlRow();
    expect(row.querySelector('[aria-label="ok"]')).toBeNull();
    expect(row.querySelector('[aria-label="unknown"]')).not.toBeNull();
    expect(row.textContent).toContain("could not be decoded in full");
  });

  it("a proposal whose payload cannot be loaded at all: the review is unverifiable and shows no multisig ✓ anywhere", async () => {
    serveChain(proposalChain("missing"));
    const review = await reviewOf(buildTx([execute()], MEMBER).base64, MEMBER.toBase58());
    expect(review.decision.technicalValidation).not.toBe("VALID");
    expect(review.multisigSummary?.contentsVerified).toBe(false);
    wallet.publicKey = MEMBER;
    serveApi({});
    const { container } = render(<SigningReview review={review} />);
    expect(screen.queryByText("Multisig control")).toBeNull();
    expect(container.querySelector('[aria-label="ok"]')).toBeNull();
  });

  it("the same execution with its payload decoded in full: ✓ No authority change", async () => {
    serveChain(proposalChain("decoded"));
    const review = await reviewOf(buildTx([execute()], MEMBER).base64, MEMBER.toBase58());
    expect(review.multisigSummary?.contentsVerified).toBe(true);
    wallet.publicKey = MEMBER;
    serveApi({});
    render(<SigningReview review={review} />);
    const row = controlRow();
    expect(row.querySelector('[aria-label="ok"]')).not.toBeNull();
    expect(row.textContent).toContain("No authority change");
  });
});

// DEMO-MAINNET-001: the mainnet demo invited a real wallet to "sign anyway" on CRITICAL samples.
describe("Demo dApp on mainnet — a risky sample stops at the review", () => {
  /** Runs one demo sample with a verified wallet; the server's analysis is `review`. */
  async function runSample(scenario: DemoScenario, payload: string, review: Review) {
    const api = serveApi({
      "/api/presign/session": () => ({ sessionActive: true, verified: { wallet: WALLET.toBase58(), verifiedAt: "2026-10-20T00:00:00.000Z", expiresAt: "2026-10-20T12:00:00.000Z" } }),
      "/api/presign/demo/request": (b) => ({ scenario: b.scenario, title: "Test sample", description: "A sample served by this test.", type: "TRANSACTION", payload, payloadEncoding: "base64" }),
      "/api/presign/signing/analyze": () => review,
    });
    render(<DemoSignClient />);
    await screen.findByText("Wallet verified for this session.");
    const sample = screen.getAllByRole("button").find((b) => b.textContent?.startsWith(DEMO_SCENARIO_INFO[scenario].label));
    fireEvent.click(sample!);
    await screen.findByText("Presign pre-sign security check");
    return { api, primary: screen.getByRole("button", { name: review.decision.primaryActionLabel! }) as HTMLButtonElement };
  }

  it("CRITICAL sample: shown in full, but its sign button is disabled and the wallet is never asked", async () => {
    const payload = reassign();
    const review = await reviewOf(payload);
    expect(review.decision).toMatchObject({ technicalValidation: "VALID", risk: { level: "CRITICAL" } });
    const { api, primary } = await runSample("critical-transaction", payload, review);
    expect(screen.getByText(DEMO_MAINNET_STOP)).toBeTruthy();
    expect(primary.disabled).toBe(true);
    fireEvent.click(primary);
    await settle();
    expect(screen.queryByText(/You are choosing to continue/)).toBeNull();
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(api.paths()).not.toContain("/api/presign/signing/approve");
  });

  it("the safe sample on the same page keeps its sign button (the stop is the sample's, not the page's)", async () => {
    const payload = transfer();
    const review = await reviewOf(payload);
    expect(review.decision.technicalValidation).toBe("VALID");
    const { primary } = await runSample("safe-transaction", payload, review);
    expect(screen.queryByText(DEMO_MAINNET_STOP)).toBeNull();
    expect(primary.disabled).toBe(false);
  });
});
