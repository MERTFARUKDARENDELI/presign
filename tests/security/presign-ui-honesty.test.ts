import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearIdlCache } from "@/lib/anchor/source";
import { clearProposalHistoryCache } from "@/lib/multisig/history";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning, exactOrigin } from "@/lib/presign/signing";
import { rpcCall } from "@/lib/solana/client";
import { SQUADS_V4_PROGRAM_ID } from "@/lib/squads/constants";
import { proposalPda, transactionPda, vaultPda } from "@/lib/squads/pda";
import { simulateTransaction, type SimulationOutput } from "@/lib/transaction/simulate";
import { ATTACKER, buildTx, key, WALLET } from "../helpers/fixtures";
import { accountInfoValue, multisigAccountBytes, proposalAccountBytes, vaultSolTransfer, vaultTransactionBytes, type ChainAccount } from "../helpers/squads";

// Audit 2026-10-18: UI-001 (a proposal decoded only in part showed "Multisig control ✓ No authority change") and UI-002
// (without a connection token the declared application name kept U+202E and any text passed as the domain).

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn() }));

const SID = "session-bbbbbbbbbbbbbbbbbbbbbbbb";
const MS = key(80).toBase58();
const MEMBER = key(41);

const quiet = (address: string): SimulationOutput => ({
  effects: { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 10, preStateSlot: 10, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address, preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [] },
  effectsStatus: "COMPLETE",
  tokenAccountOwners: {},
  tokenAccountMints: {},
  innerInstructions: null,
});

function serve(accounts: Map<string, ChainAccount>) {
  vi.mocked(rpcCall).mockImplementation((async (method: string, params: unknown[]) => {
    const ok = (result: unknown) => ({ result, source: "HELIUS_RPC", fallbackUsed: false });
    if (method === "getAccountInfo") return ok({ context: { slot: 1 }, value: accountInfoValue(accounts.get(params[0] as string)) });
    if (method === "getMultipleAccounts") return ok({ context: { slot: 1 }, value: (params[0] as string[]).map((a) => accountInfoValue(accounts.get(a))) });
    if (method === "getSignaturesForAddress") return ok([]);
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
}

/** vaultTransactionExecute of proposal #3; `payload` false = its transaction account does not exist. */
function chainWith(payload: boolean) {
  const m = new Map<string, ChainAccount>([
    [MS, { data: multisigAccountBytes({ members: [MEMBER.toBase58(), key(42).toBase58()], threshold: 2, transactionIndex: 3n }), owner: SQUADS_V4_PROGRAM_ID }],
    [proposalPda(MS, 3n), { data: proposalAccountBytes(MS, 3n, 3, [MEMBER.toBase58(), key(42).toBase58()]), owner: SQUADS_V4_PROGRAM_ID }],
  ]);
  if (payload) m.set(transactionPda(MS, 3n), { data: vaultTransactionBytes(MS, MEMBER.toBase58(), 3n, 0, vaultSolTransfer(vaultPda(MS, 0), vaultPda(MS, 1), 1n)), owner: SQUADS_V4_PROGRAM_ID });
  return m;
}
const execute = () =>
  new TransactionInstruction({
    programId: new PublicKey(SQUADS_V4_PROGRAM_ID),
    keys: [[MS, false], [proposalPda(MS, 3n), true], [transactionPda(MS, 3n), false], [MEMBER.toBase58(), false]].map(([k, w], i) => ({ pubkey: new PublicKey(k as string), isSigner: i === 3, isWritable: w as boolean })),
    data: Buffer.from("c208a15799a419ab", "hex"),
  });

beforeEach(() => {
  resetReplayRegistry();
  clearIdlCache();
  clearProposalHistoryCache();
  vi.mocked(simulateTransaction).mockReset().mockImplementation((async (_t: unknown, _d: unknown, wallets: string[]) => quiet(wallets[0] ?? MEMBER.toBase58())) as unknown as typeof simulateTransaction);
});

describe("UI-001 — no green check for contents that were not decoded", () => {
  it("a proposal whose payload cannot be loaded: contentsVerified false (the row shows no ✓)", async () => {
    serve(chainWith(false));
    const r = await analyzeSigning({ type: "TRANSACTION", payload: buildTx([execute()], MEMBER).base64, payloadEncoding: "base64", walletAddress: MEMBER.toBase58() }, SID);
    expect(r.multisigSummary).toMatchObject({ contentsVerified: false, control: null });
  });

  it("the same execution with its payload decoded in full: contentsVerified true", async () => {
    serve(chainWith(true));
    const r = await analyzeSigning({ type: "TRANSACTION", payload: buildTx([execute()], MEMBER).base64, payloadEncoding: "base64", walletAddress: MEMBER.toBase58() }, SID);
    expect(r.multisigSummary?.contentsVerified).toBe(true);
  });

  it("the review row maps an unverified proposal to 'unknown', never 'ok'", () => {
    const src = readFileSync("components/presign/SigningReview.tsx", "utf8");
    expect(src).toContain('ok={m.control?.leavesMultisig ? false : m.contentsVerified ? true : null}');
    expect(src).toContain("could not be decoded in full");
  });
});

describe("UI-002 — declared names and domains", () => {
  const transfer = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]).base64;
  beforeEach(() => serve(new Map()));

  it("a declared application name loses control and bidi characters (U+202E)", async () => {
    const r = await analyzeSigning({ type: "TRANSACTION", payload: transfer(), payloadEncoding: "base64", walletAddress: WALLET.toBase58(), application: "Phant‮om\u0007 Wallet" }, SID);
    expect(r.connection.name).toBe("Phantom Wallet");
    expect(r.findings.application).toBe("Phantom Wallet");
    expect(r.connection.verifiedByPresign).toBe(false);
  });

  it("a declared domain is kept only when it is exactly an http(s) origin", async () => {
    for (const bad of ["javascript:alert(1)", "https://dapp.example/path?x=1", "dapp.example", "Verified by Presign ✓", "https://user:pw@dapp.example"]) {
      const r = await analyzeSigning({ type: "TRANSACTION", payload: transfer(), payloadEncoding: "base64", walletAddress: WALLET.toBase58(), domain: bad }, SID);
      expect(r.connection.origin, bad).toBeNull();
    }
    const ok = await analyzeSigning({ type: "TRANSACTION", payload: transfer(), payloadEncoding: "base64", walletAddress: WALLET.toBase58(), domain: "https://dapp.example" }, SID);
    expect(ok.connection).toMatchObject({ origin: "https://dapp.example", verifiedByPresign: false });
    expect(exactOrigin("https://dapp.example:8443")).toBe("https://dapp.example:8443");
  });
});

// Audit 2026-10-18 (DEMO-MAINNET-001): the mainnet demo invited a real wallet to "sign anyway" on CRITICAL samples.
describe("DEMO-MAINNET-001 — the mainnet demo never asks a real wallet to sign a risky sample", () => {
  it("only the safe samples reach the wallet on mainnet; devnet keeps the full flow", async () => {
    const { DEMO_SCENARIOS, demoWalletSignatureAllowed } = await import("@/lib/presign/demo-scenarios");
    expect(DEMO_SCENARIOS.filter((s) => demoWalletSignatureAllowed(s, "mainnet-beta"))).toEqual(["safe-transaction", "safe-message"]);
    expect(DEMO_SCENARIOS.every((s) => demoWalletSignatureAllowed(s, "devnet"))).toBe(true);
    const src = readFileSync("app/demo/sign/DemoSignClient.tsx", "utf8");
    expect(src).toContain("walletBlockedReason={demoWalletSignatureAllowed(active.request.scenario, CLIENT_CLUSTER) ? null : DEMO_MAINNET_STOP}");
    expect(readFileSync("components/presign/SigningReview.tsx", "utf8")).toContain("!!walletBlockedReason}");
  });
});
