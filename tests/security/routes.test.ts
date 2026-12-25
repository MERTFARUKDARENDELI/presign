import { SystemProgram } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as diagnoseRoute } from "@/app/api/ai/diagnose/route";
import { POST as cleanupPrepareRoute } from "@/app/api/cleanup/prepare/route";
import { POST as cleanupSubmitRoute } from "@/app/api/cleanup/submit/route";
import { POST as txSubmitRoute } from "@/app/api/transaction/submit/route";
import { resetGeminiDiagnostic } from "@/lib/ai/gemini";
import { resetAiStatus } from "@/lib/ai/status";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { buildCleanupInstructions, messageHashOf, type CleanupIntent } from "@/lib/cleanup/intent";
import { DEMO } from "@/lib/demo/scenario";
import { sealToken } from "@/lib/presign/tokens";
import { getParsedAccounts } from "@/lib/solana/accounts";
import { rpcCall } from "@/lib/solana/client";
import { TOKEN_PROGRAM_ID } from "@/lib/solana/constants";
import { bytesToBase64 } from "@/lib/transaction/input";
import { ATTACKER, buildTx, keypair, MINT, WALLET, WALLET_ATA } from "../helpers/fixtures";

// HTTP-level tests: the real route handlers (rate limit, body limits, zod,
// error mapping) in front of the real verification code. Only the network edge
// is mocked, and every blocked request must leave it untouched.
vi.mock("@/lib/solana/client", async (importOriginal) => ({ ...(await importOriginal<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/solana/accounts", () => ({ getParsedAccounts: vi.fn() }));

const rpc = vi.mocked(rpcCall);
const accounts = vi.mocked(getParsedAccounts);

const W = WALLET.toBase58();
const OWNER = keypair(1);
const FAKE_KEY = `sk-ant-test-${"x".repeat(40)}`;

let ip = 0;
function post(path: string, body: unknown, clientIp = `10.1.${Math.floor(++ip / 250)}.${ip % 250}`) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": clientIp },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function json(res: Response) {
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as { success: boolean; data: unknown; error: { code: string; message: string } | null } };
}

const intent: CleanupIntent = {
  action: "BURN_AND_CLOSE", owner: W, tokenAccount: WALLET_ATA.toBase58(), mint: MINT.toBase58(),
  tokenProgram: TOKEN_PROGRAM_ID, amountRaw: "1000", decimals: 6, destination: W, cluster: "devnet",
};

function signed(instructions = buildCleanupInstructions(intent), signer = OWNER) {
  const { tx, bytes } = buildTx(instructions);
  tx.partialSign(signer);
  return { b64: bytesToBase64(new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))), bytes };
}

beforeEach(() => {
  rpc.mockReset();
  accounts.mockReset();
  resetRateLimits();
  resetAiStatus();
  resetGeminiDiagnostic();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const networkUntouched = () => {
  expect(rpc).not.toHaveBeenCalled();
  expect(accounts).not.toHaveBeenCalled();
};

describe("POST /api/cleanup/submit", () => {
  it("rejects invalid JSON, oversized bodies and schema violations with 400 before any verification", async () => {
    expect((await json(await cleanupSubmitRoute(post("/api/cleanup/submit", "{not json")))).body.error?.code).toBe("INVALID_INPUT");
    expect((await json(await cleanupSubmitRoute(post("/api/cleanup/submit", "x".repeat(8_001))))).status).toBe(400);
    const bad = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: "AA==", expectedMessageHash: "nothex", intent })));
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code).toBe("INVALID_INPUT");
    const badIntent = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: "AA==", expectedMessageHash: "a".repeat(64), intent: { ...intent, owner: "not-a-key" } })));
    expect(badIntent.status).toBe(400);
    networkUntouched();
  });

  it("returns 409 SECURITY_BLOCK for a signed tx that differs from the confirmed hash and never relays it", async () => {
    const confirmed = await messageHashOf(buildTx(buildCleanupInstructions(intent)).bytes);
    const tampered = signed([...buildCleanupInstructions(intent), SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1_000_000 })]);
    const r = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: tampered.b64, expectedMessageHash: confirmed, intent })));
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe("SECURITY_BLOCK");
    networkUntouched();
  });

  it("returns 409 when the attacker supplies the tampered tx's own hash (intent re-verification)", async () => {
    const tampered = signed([...buildCleanupInstructions(intent), SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]);
    const r = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: tampered.b64, expectedMessageHash: await messageHashOf(tampered.bytes), intent })));
    expect(r.status).toBe(409);
    networkUntouched();
  });

  // Audit 2026-10-18 (API-002): canSign was enforced only in the browser; the relay accepted any self-consistent cleanup.
  describe("server-side binding to /api/cleanup/prepare (cleanupToken)", () => {
    const relayOk = () =>
      rpc.mockImplementation(async (method: string) => (method === "sendTransaction" ? { result: "sig-c" } : { result: { value: [{ err: null, confirmationStatus: "confirmed" }] } }) as never);

    it("409 NOT_BOUND without a token: a valid, self-consistent cleanup is not relayed", async () => {
      const tx = signed();
      const r = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: tx.b64, expectedMessageHash: await messageHashOf(tx.bytes), intent })));
      expect(r.status).toBe(409);
      expect(r.body.error?.message).toMatch(/only a cleanup it prepared and found signable/);
      networkUntouched();
    });

    it("409 for a forged, expired, other-message or other-intent token", async () => {
      const tx = signed();
      const hash = await messageHashOf(tx.bytes);
      const { sealCleanupToken } = await import("@/lib/cleanup/token");
      const cases: Array<[string, RegExp]> = [
        ["x".repeat(40), /token is invalid/],
        [sealCleanupToken(hash, intent, Date.now() - 600_000), /expired/],
        [sealCleanupToken("f".repeat(64), intent), /differs from the cleanup Presign prepared/],
        [sealCleanupToken(hash, { ...intent, amountRaw: "1" }), /cleanup differs from the one Presign prepared/],
        [sealToken("prepared", { mh: hash, s: W, k: "veto" }, 300_000), /token is invalid/],
      ];
      for (const [cleanupToken, message] of cases) {
        const r = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: tx.b64, expectedMessageHash: hash, intent, cleanupToken })));
        expect(r.status).toBe(409);
        expect(r.body.error?.message).toMatch(message);
      }
      networkUntouched();
    });

    it("a prepared, signable cleanup is relayed once; the same signed bytes again get the first result (plan A3-11), other bytes are refused", async () => {
      const { resetReplayRegistry } = await import("@/lib/presign/replay");
      resetReplayRegistry();
      const { sealCleanupToken } = await import("@/lib/cleanup/token");
      const tx = signed();
      const hash = await messageHashOf(tx.bytes);
      relayOk();
      accounts.mockResolvedValue({ accounts: new Map() } as never);
      const cleanupToken = sealCleanupToken(hash, intent);
      const body = { signedTransaction: tx.b64, expectedMessageHash: hash, intent, cleanupToken };
      const first = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", body)));
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ signature: "sig-c", status: "confirmed" });
      // A client that lost the first response sends the same bytes again: the first result, nothing relayed twice.
      const again = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", body)));
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ signature: "sig-c", status: "confirmed", replayed: true, postVerification: { checked: false } });
      // Without the token, or with one for another message, the earlier result is not told (audit 2026-12-25, PS-SEC-03).
      for (const token of [undefined, "x.y", sealCleanupToken("b".repeat(64), intent), sealCleanupToken(hash, { ...intent, amountRaw: "1" })]) {
        const stranger = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { ...body, cleanupToken: token }, "10.9.8.7")));
        expect([400, 409]).toContain(stranger.status);
        expect(stranger.text).not.toContain("sig-c");
      }
      // The holder of the token still gets it after the token ran out.
      const late = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { ...body, cleanupToken: sealCleanupToken(hash, intent, Date.now() - 3_600_000) }, "10.9.8.6")));
      expect(late.body.data).toMatchObject({ signature: "sig-c", replayed: true });
      // Other bytes with the spent token match no earlier result and are refused as before.
      const other = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { ...body, signedTransaction: buildTx(buildCleanupInstructions(intent)).base64 })));
      expect(other.status).toBe(409);
      expect(rpc.mock.calls.filter(([m]) => m === "sendTransaction")).toHaveLength(1);
    });

    it("a token is not spent by a submission that fails verification (unsigned): the signed retry still works", async () => {
      const { resetReplayRegistry } = await import("@/lib/presign/replay");
      resetReplayRegistry();
      const { sealCleanupToken } = await import("@/lib/cleanup/token");
      const { base64, bytes } = buildTx(buildCleanupInstructions(intent));
      const hash = await messageHashOf(bytes);
      const cleanupToken = sealCleanupToken(hash, intent);
      const unsigned = await json(await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: base64, expectedMessageHash: hash, intent, cleanupToken })));
      expect(unsigned.status).toBe(409);
      relayOk();
      accounts.mockResolvedValue({ accounts: new Map() } as never);
      const tx = signed();
      expect(await messageHashOf(tx.bytes)).toBe(hash);
      expect((await cleanupSubmitRoute(post("/api/cleanup/submit", { signedTransaction: tx.b64, expectedMessageHash: hash, intent, cleanupToken }))).status).toBe(200);
    });
  });

  it("rate limits per client (6/min) with Retry-After", async () => {
    const body = { signedTransaction: "AA==", expectedMessageHash: "0".repeat(64), intent };
    for (let i = 0; i < 6; i++) expect((await cleanupSubmitRoute(post("/api/cleanup/submit", body, "10.9.9.9"))).status).not.toBe(429);
    const limited = await cleanupSubmitRoute(post("/api/cleanup/submit", body, "10.9.9.9"));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    // another client is unaffected
    expect((await cleanupSubmitRoute(post("/api/cleanup/submit", body, "10.9.9.10"))).status).not.toBe(429);
  });
});

describe("POST /api/transaction/submit", () => {
  const transfer = () => [SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })];
  /** What /api/guard/prepare hands out for a transaction it built. */
  const prepared = (messageHash: string, now = Date.now()) => sealToken("prepared", { mh: messageHash, s: W, k: "veto" }, 300_000, now);

  it("409 NOT_BOUND: a validly signed transaction without an approval or prepared token is not relayed", async () => {
    const tx = signed(transfer());
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: tx.b64, expectedMessageHash: await messageHashOf(tx.bytes) })));
    expect(r.status).toBe(409);
    expect(r.body.error?.message).toMatch(/relays only a transaction it reviewed and you approved/);
    networkUntouched();
  });

  it("409 for a forged, expired, mismatched or wrong-kind prepared token", async () => {
    const tx = signed(transfer());
    const hash = await messageHashOf(tx.bytes);
    const otherHash = await messageHashOf(buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 2 })]).bytes);
    const cases: Array<[string, RegExp]> = [
      ["x".repeat(40), /token is invalid/],
      [prepared(hash, Date.now() - 600_000), /expired/],
      [prepared(otherHash), /differs from the one Presign prepared/],
      [sealToken("approval", { mh: hash }, 300_000), /token is invalid/],
    ];
    for (const [preparedToken, message] of cases) {
      const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: tx.b64, expectedMessageHash: hash, preparedToken })));
      expect(r.status).toBe(409);
      expect(r.body.error?.message).toMatch(message);
    }
    networkUntouched();
  });

  it("a transaction Presign prepared, validly signed, is relayed", async () => {
    const tx = signed(transfer());
    const hash = await messageHashOf(tx.bytes);
    rpc.mockImplementation(async (method: string) => (method === "sendTransaction" ? { result: "sig-1" } : { result: { value: [{ err: null, confirmationStatus: "confirmed" }] } }) as never);
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: tx.b64, expectedMessageHash: hash, preparedToken: prepared(hash) })));
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ signature: "sig-1", status: "confirmed" });
    expect(rpc.mock.calls[0][0]).toBe("sendTransaction");
    expect(rpc.mock.calls[0][1]).toEqual([tx.b64, expect.objectContaining({ skipPreflight: false })]);
  });

  it("the same signed transaction submitted again gets the first relay's result; it is never relayed twice (plan A3-11)", async () => {
    // Its own bytes: signing is deterministic, and the test above already spent a token for transfer()'s message.
    const tx = signed([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 2 })]);
    const hash = await messageHashOf(tx.bytes);
    rpc.mockImplementation(async (method: string) => (method === "sendTransaction" ? { result: "sig-2" } : { result: { value: [{ err: null, confirmationStatus: "confirmed" }] } }) as never);
    const body = { signedTransaction: tx.b64, expectedMessageHash: hash, preparedToken: prepared(hash) };
    const first = await json(await txSubmitRoute(post("/api/transaction/submit", body)));
    expect(first.body.data, JSON.stringify(first.body.error)).toMatchObject({ signature: "sig-2", status: "confirmed" });
    const again = await json(await txSubmitRoute(post("/api/transaction/submit", body)));
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ signature: "sig-2", status: "confirmed", error: null, replayed: true });
    // Even without any token: the result of these exact bytes is public, and nothing is sent.
    const bare = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: tx.b64, expectedMessageHash: hash })));
    expect(bare.body.error ?? null, JSON.stringify(bare)).toBeNull();
    expect(bare.body.data).toMatchObject({ signature: "sig-2", replayed: true });
    expect(rpc.mock.calls.filter(([m]) => m === "sendTransaction")).toHaveLength(1);
    // Other bytes match nothing: without a token they are refused as before.
    const other = signed([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 8 })]);
    expect((await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: other.b64, expectedMessageHash: await messageHashOf(other.bytes) }))).status).toBe(409);
  });

  it("400 on schema violations", async () => {
    expect((await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: "***", expectedMessageHash: "a".repeat(64) }))).status).toBe(400);
    expect((await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: "AA==" }))).status).toBe(400);
    networkUntouched();
  });

  it("400 INVALID_TRANSACTION for unparseable bytes", async () => {
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: "AAAA", expectedMessageHash: "a".repeat(64), preparedToken: prepared("a".repeat(64)) })));
    expect(r.status).toBe(400);
    expect(r.body.error?.code).toBe("INVALID_TRANSACTION");
    networkUntouched();
  });

  it("409 when the signed bytes differ from the analyzed hash", async () => {
    const analyzedHash = await messageHashOf(buildTx(transfer()).bytes);
    const changed = signed([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 999 })]);
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: changed.b64, expectedMessageHash: analyzedHash, preparedToken: prepared(analyzedHash) })));
    expect(r.status).toBe(409);
    networkUntouched();
  });

  it("409 for an unsigned transaction even with a matching hash", async () => {
    const { base64, bytes } = buildTx(transfer());
    const hash = await messageHashOf(bytes);
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: base64, expectedMessageHash: hash, preparedToken: prepared(hash) })));
    expect(r.status).toBe(409);
    // Since API-003 the prepared token itself requires a valid signature of the wallet it was prepared for.
    expect(r.body.error?.message).toMatch(/not validly signed by the wallet it was prepared for/);
    networkUntouched();
  });

  it("409 for a transaction signed by the synthetic demo wallet", async () => {
    // No demo key exists. Through the route the prepared token's signer check refuses it first; the relay's own demo
    // check (before signature verification) is exercised directly.
    const { tx, bytes } = buildTx([SystemProgram.transfer({ fromPubkey: DEMO.wallet, toPubkey: ATTACKER, lamports: 1 })], DEMO.wallet);
    const b64 = bytesToBase64(new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })));
    const hash = await messageHashOf(bytes);
    const demoPrepared = sealToken("prepared", { mh: hash, s: DEMO.wallet.toBase58(), k: "veto" }, 300_000);
    const r = await json(await txSubmitRoute(post("/api/transaction/submit", { signedTransaction: b64, expectedMessageHash: hash, preparedToken: demoPrepared })));
    expect(r.status).toBe(409);
    const { submitAnalyzedTransaction } = await import("@/lib/transaction/submit");
    await expect(submitAnalyzedTransaction(b64, hash)).rejects.toThrow(/Demo/);
    networkUntouched();
  });
});

describe("POST /api/cleanup/prepare", () => {
  it("400 for an unknown action or invalid address", async () => {
    expect((await cleanupPrepareRoute(post("/api/cleanup/prepare", { owner: W, tokenAccount: WALLET_ATA.toBase58(), action: "TRANSFER" }))).status).toBe(400);
    expect((await cleanupPrepareRoute(post("/api/cleanup/prepare", { owner: "abc", tokenAccount: WALLET_ATA.toBase58(), action: "CLOSE" }))).status).toBe(400);
    networkUntouched();
  });

  it("422 for the synthetic demo wallet without touching the network", async () => {
    const r = await json(await cleanupPrepareRoute(post("/api/cleanup/prepare", { owner: DEMO.wallet.toBase58(), tokenAccount: WALLET_ATA.toBase58(), action: "CLOSE" })));
    expect(r.status).toBe(422);
    expect(r.body.error?.code).toBe("CLEANUP_NOT_ELIGIBLE");
    networkUntouched();
  });

  it("maps an unexpected internal error to a generic 500 without leaking its message", async () => {
    accounts.mockRejectedValue(new Error(`connect ECONNREFUSED https://mainnet.helius-rpc.com/?api-key=${FAKE_KEY}`));
    const r = await json(await cleanupPrepareRoute(post("/api/cleanup/prepare", { owner: W, tokenAccount: WALLET_ATA.toBase58(), action: "CLOSE" })));
    expect(r.status).toBe(500);
    expect(r.body.error?.code).toBe("UNKNOWN_ERROR");
    expect(r.text).not.toContain(FAKE_KEY);
    expect(r.text).not.toContain("helius");
  });
});

describe("POST /api/ai/diagnose", () => {
  it("returns NOT_CONFIGURED without a key and makes no provider call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const r = await json(await diagnoseRoute(post("/api/ai/diagnose", "")));
    expect(r.status).toBe(200);
    expect((r.body.data as { status: string }).status).toBe("NOT_CONFIGURED");
    expect((r.body.data as { backup: { status: string } }).backup.status).toBe("NOT_CONFIGURED");
    expect(f).not.toHaveBeenCalled();
  });

  it("checks the backup key too, and never returns it", async () => {
    const GEMINI_KEY = `AIza-test-${"z".repeat(30)}`;
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", GEMINI_KEY);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: `API key not valid: ${GEMINI_KEY}` } }), { status: 400 })));
    const r = await json(await diagnoseRoute(post("/api/ai/diagnose", "")));
    expect((r.body.data as { backup: { status: string } }).backup.status).toBe("INVALID_KEY");
    expect(r.text).not.toContain(GEMINI_KEY);
    expect(r.text).not.toContain("API key not valid");
  });

  it("never returns the key, even when the provider rejects it", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_KEY);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${FAKE_KEY}` } }), { status: 401 })));
    const r = await json(await diagnoseRoute(post("/api/ai/diagnose", "")));
    expect((r.body.data as { status: string }).status).toBe("INVALID_KEY");
    expect(r.text).not.toContain(FAKE_KEY);
    expect(r.text).not.toContain("Incorrect API key");
  });

  it("is rate limited to 3 requests per minute per client", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    for (let i = 0; i < 3; i++) expect((await diagnoseRoute(post("/api/ai/diagnose", "", "10.8.8.8"))).status).toBe(200);
    expect((await diagnoseRoute(post("/api/ai/diagnose", "", "10.8.8.8"))).status).toBe(429);
  });
});
