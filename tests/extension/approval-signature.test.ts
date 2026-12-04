import { createHash, randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { POST as confirmRoute } from "@/app/api/presign/signing/verify-approval/route";
import { confirmApproval, requiredSigners, type ConfirmDeps } from "@/extension/src/lib/approval";
import { APPROVAL_PUBLIC_KEYS, approvalKeysFor, TEST_APPROVAL_PUBLIC_KEY } from "@/extension/src/lib/approval-keys";
import { approvalStatement } from "@/extension/src/lib/approval-statement";
import { bytesToBase64 } from "@/extension/src/lib/bytes";
import { ed25519Verifier } from "@/extension/src/lib/ed25519";
import { PRESIGN_ORIGINS, type ReviewRequest } from "@/extension/src/lib/protocol";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { approvalSigner, approvalSigningStatus, TEST_APPROVAL_SEED } from "@/lib/presign/approval-signer";
import { payloadHashOf } from "@/lib/presign/payload";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { sealToken, sessionBinding } from "@/lib/presign/tokens";
import { ATTACKER, BLOCKHASH, buildTx, key, WALLET } from "../helpers/fixtures";

// Plan A2-04: the extension used to trust any "valid" that came over HTTPS from an allowed Presign origin. Whoever
// controlled that origin (a hijacked domain or DNS record, as in the Name.com redirections of October 2026, or a
// compromised hosting account) could approve any bytes. Now the answer must be signed, over a challenge the
// extension chose, by a key pinned in the extension's build.

const W = WALLET.toBase58();
const SITE = "https://dapp.example";
const ORIGIN = PRESIGN_ORIGINS.mainnet;
const testKey = Uint8Array.from(Buffer.from(TEST_APPROVAL_PUBLIC_KEY, "base64"));
const digest: ConfirmDeps["digest"] = (bytes) => crypto.subtle.digest("SHA-256", bytes as BufferSource);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

const tx = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 7 })]).bytes;
const requestFor = (bytes: Uint8Array, walletAddress: string | null = W, type: ReviewRequest["type"] = "TRANSACTION"): ReviewRequest => ({ type, payload: bytesToBase64(bytes), walletAddress, chain: "solana:mainnet", method: type === "MESSAGE" ? "signMessage" : "signTransaction", walletName: "Test", index: 1, total: 1 });
const approvalFor = (ph: string, rid = "rid-1", ttl = 120_000, w = W, t: ReviewRequest["type"] = "TRANSACTION") => sealToken("approval", { rid, w, sb: sessionBinding("s".repeat(32)), ph, t, choice: "SIGN", lvl: "LOW", to: SITE }, ttl, Date.now());

let calls = 0;
const deps = (over: Partial<ConfirmDeps> = {}): ConfirmDeps => ({
  digest,
  verify: ed25519Verifier(crypto.subtle),
  challenge: () => hex(randomBytes(32)),
  now: () => Date.now(),
  keysFor: () => [testKey],
  fetch: async (url, init) => {
    calls++;
    return confirmRoute(new Request(url, { ...init, headers: { ...(init.headers as Record<string, string>), "x-forwarded-for": "10.8.8.8" } }));
  },
  ...over,
});

/** A server that answers like the real one, signing the statement with `seed` (an attacker controlling the origin). */
const impostor = (seed: Uint8Array, tweak: (d: Record<string, unknown>) => void = () => {}) =>
  async (_url: string, init: RequestInit) => {
    const { payloadHash, challenge } = JSON.parse(String(init.body)) as { payloadHash: string; challenge: string };
    const d: Record<string, unknown> = { valid: true, requestId: "rid-x", type: "TRANSACTION", payloadHash, walletAddress: W, targetOrigin: SITE, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    tweak(d);
    const statement = approvalStatement({ challenge, payloadHash, type: "TRANSACTION", walletAddress: W, targetOrigin: SITE, requestId: String(d.requestId), expiresAt: String(d.expiresAt) })!;
    d.signature ??= Buffer.from(ed25519.sign(new TextEncoder().encode(statement), seed)).toString("base64");
    return new Response(JSON.stringify({ success: true, data: d }));
  };

beforeEach(() => {
  calls = 0;
  resetReplayRegistry();
  resetRateLimits();
});
afterEach(() => vi.unstubAllEnvs());

describe("signed approval confirmations", () => {
  it("a genuine confirmation verifies against the pinned key (real route, browser Ed25519)", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps())).toEqual({ ok: true, payloadHash: ph });
  });

  it("an origin controlled by someone else cannot approve: their own key, no signature, or a garbled one", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    const attackerSeed = randomBytes(32);
    for (const fetch of [impostor(attackerSeed), impostor(attackerSeed, (d) => void (d.signature = undefined)), impostor(attackerSeed, (d) => void (d.signature = "A".repeat(88)))]) {
      expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ fetch }))).toMatchObject({ ok: false, reason: expect.stringMatching(/signature did not check out/) });
    }
    // The same impostor holding the real key would pass: the key, not the origin, is what approves.
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ fetch: impostor(TEST_APPROVAL_SEED) }))).toEqual({ ok: true, payloadHash: ph });
  });

  it("a signed answer captured earlier cannot be replayed: the challenge is fresh each time", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    let captured = "";
    const recording = deps({
      fetch: async (url, init) => {
        const res = await confirmRoute(new Request(url, { ...init, headers: { ...(init.headers as Record<string, string>), "x-forwarded-for": "10.8.8.9" } }));
        captured = await res.clone().text();
        return res;
      },
    });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph, "rid-r"), recording)).toEqual({ ok: true, payloadHash: ph });
    const replay = deps({ fetch: async () => new Response(captured) });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph, "rid-r2"), replay)).toMatchObject({ ok: false, reason: expect.stringMatching(/signature did not check out/) });
  });

  it("an expired answer is refused even when correctly signed", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    const stale = impostor(TEST_APPROVAL_SEED, (d) => void (d.expiresAt = new Date(Date.now() - 1_000).toISOString()));
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ fetch: stale }))).toMatchObject({ ok: false, reason: expect.stringMatching(/expired/) });
  });

  it("an origin with no pinned key is refused before any request; production origins never trust the published test key", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ keysFor: () => [] }))).toMatchObject({ ok: false, reason: expect.stringMatching(/holds no approval key/) });
    expect(calls).toBe(0);
    for (const origin of [PRESIGN_ORIGINS.mainnet, PRESIGN_ORIGINS.devnet]) {
      expect(APPROVAL_PUBLIC_KEYS[origin]).not.toContain(TEST_APPROVAL_PUBLIC_KEY);
      // Every pinned entry must decode to a 32-byte key; a malformed one would silently pin nothing.
      expect(approvalKeysFor(origin)).toHaveLength(APPROVAL_PUBLIC_KEYS[origin].length);
    }
    // The published test key: localhost, development builds only.
    expect(approvalKeysFor(PRESIGN_ORIGINS.local, true)).toEqual([testKey]);
    expect(approvalKeysFor(PRESIGN_ORIGINS.local, false)).toEqual([]);
    for (const dev of [true, false]) {
      expect(approvalKeysFor("https://evil.example", dev)).toEqual([]);
      expect(approvalKeysFor("__proto__", dev)).toEqual([]);
    }
  });

  it("each production origin pins its own owner-generated key (plan A2-04, manual-follow-up item 14)", () => {
    const keyId = (k: string) => Buffer.from(createHash("sha256").update(Buffer.from(k, "base64")).digest()).toString("base64url").slice(0, 16);
    const pinned = [PRESIGN_ORIGINS.mainnet, PRESIGN_ORIGINS.devnet].map((origin) => APPROVAL_PUBLIC_KEYS[origin]);
    for (const keys of pinned) {
      expect(keys.length).toBeGreaterThan(0);
      for (const k of keys) {
        expect(Buffer.from(k, "base64").toString("base64")).toBe(k); // canonical base64, no stray characters
        expect(Buffer.from(k, "base64")).toHaveLength(32);
        expect(k).not.toBe(TEST_APPROVAL_PUBLIC_KEY);
      }
    }
    // No key is shared between mainnet and devnet: a devnet key (or its leak) never approves a mainnet request.
    expect(pinned[0].filter((k) => pinned[1].includes(k))).toEqual([]);
    // The ids the owner saw when generating the keys (and the server logs); a changed key must change this test.
    expect(APPROVAL_PUBLIC_KEYS[PRESIGN_ORIGINS.mainnet].map(keyId)).toEqual(["IdY8fe4CUDNfjvYv"]);
    expect(APPROVAL_PUBLIC_KEYS[PRESIGN_ORIGINS.devnet].map(keyId)).toEqual(["o57lsLnaWbn7U8l8"]);
  });

  it("key rotation: both keys verify while both are pinned; once the old key is removed (revoked), its signatures are refused", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    const newSeed = randomBytes(32);
    const newKey = ed25519.getPublicKey(newSeed);
    const during = () => [testKey, newKey];
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ keysFor: during, fetch: impostor(TEST_APPROVAL_SEED) }))).toEqual({ ok: true, payloadHash: ph });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ keysFor: during, fetch: impostor(newSeed) }))).toEqual({ ok: true, payloadHash: ph });
    const after = () => [newKey];
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ keysFor: after, fetch: impostor(TEST_APPROVAL_SEED) }))).toMatchObject({ ok: false, reason: expect.stringMatching(/signature did not check out/) });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ keysFor: after, fetch: impostor(newSeed) }))).toEqual({ ok: true, payloadHash: ph });
  });

  it("a transaction request that names no wallet: the approved wallet must be a signer the captured bytes require", async () => {
    // WALLET pays the fee, OTHER sends from its own account: both must sign. ATTACKER only receives.
    const OTHER = key(7);
    const bytes = buildTx([SystemProgram.transfer({ fromPubkey: OTHER, toPubkey: ATTACKER, lamports: 7 })]).bytes;
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes, null), approvalFor(ph, "rid-s1", 120_000, W), deps())).toEqual({ ok: true, payloadHash: ph });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes, null), approvalFor(ph, "rid-s2", 120_000, OTHER.toBase58()), deps())).toEqual({ ok: true, payloadHash: ph });
    // An approval (genuine and signed: the real route and key) for a wallet these bytes need no signature from.
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes, null), approvalFor(ph, "rid-s3", 120_000, ATTACKER.toBase58()), deps())).toMatchObject({ ok: false, reason: expect.stringMatching(/does not need a signature from/) });
    // A request that names its wallet is checked against that wallet, as before.
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes, OTHER.toBase58()), approvalFor(ph, "rid-s4", 120_000, W), deps())).toMatchObject({ ok: false, reason: expect.stringMatching(/for another wallet/) });
    // A message names no signers: unchanged.
    const msg = new TextEncoder().encode("Sign in to dapp.example");
    const mh = (await payloadHashOf("MESSAGE", msg))!;
    expect(await confirmApproval(ORIGIN, SITE, requestFor(msg, null, "MESSAGE"), approvalFor(mh, "rid-s5", 120_000, ATTACKER.toBase58(), "MESSAGE"), deps())).toEqual({ ok: true, payloadHash: mh });
  });

  it("required signers are read from legacy and v0 messages; malformed messages give none", () => {
    const OTHER = key(7);
    const legacy = buildTx([SystemProgram.transfer({ fromPubkey: OTHER, toPubkey: ATTACKER, lamports: 7 })]).tx.compileMessage().serialize();
    expect(requiredSigners(new Uint8Array(legacy))?.map((k) => Buffer.from(k).toString("hex"))).toEqual([WALLET, OTHER].map((k) => k.toBuffer().toString("hex")));
    const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: WALLET, recentBlockhash: BLOCKHASH, instructions: [SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 7 })] }).compileToV0Message()).message.serialize();
    expect(v0[0]).toBe(0x80);
    expect(requiredSigners(v0)?.map((k) => Buffer.from(k).toString("hex"))).toEqual([WALLET.toBuffer().toString("hex")]);
    const header = (required: number, keys: number, keyBytes = 32 * keys) => Uint8Array.from([required, 0, 0, keys, ...new Array(keyBytes).fill(9)]);
    for (const bad of [new Uint8Array(0), Uint8Array.from([0x80]), header(0, 1), header(2, 1), header(1, 2, 63), header(33, 33)]) expect(requiredSigners(bad)).toBeNull();
    expect(requiredSigners(header(1, 2))).toHaveLength(1);
  });

  it("a browser that cannot check Ed25519 is told so, and nothing is approved", async () => {
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph), deps({ verify: async () => null }))).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot check the approval's signature/) });
  });
});

describe("the server's signing key", () => {
  it("the pinned test key is the published test seed's public key", () => {
    expect(Buffer.from(ed25519.getPublicKey(TEST_APPROVAL_SEED)).toString("base64")).toBe(TEST_APPROVAL_PUBLIC_KEY);
  });

  it("production without a key confirms nothing and does not spend the approval; with one, it signs with that key only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PRESIGN_SESSION_SECRET", "p".repeat(40));
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "true");
    vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", "");
    expect(approvalSigner()).toBeNull();
    expect(approvalSigningStatus()).toBe("missing");
    const bytes = tx();
    const ph = (await payloadHashOf("TRANSACTION", bytes))!;
    const token = approvalFor(ph, "rid-p");
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), token, deps())).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot sign approvals yet/) });

    const seed = randomBytes(32);
    vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", seed.toString("base64"));
    expect(approvalSigningStatus()).toBe("configured");
    const ownKey = ed25519.getPublicKey(seed);
    // The test key no longer verifies; the configured one does, for the very approval refused above.
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), token, deps({ keysFor: () => [testKey] }))).toMatchObject({ ok: false, reason: expect.stringMatching(/signature did not check out/) });
    expect(await confirmApproval(ORIGIN, SITE, requestFor(bytes), approvalFor(ph, "rid-p2"), deps({ keysFor: () => [testKey, ownKey] }))).toEqual({ ok: true, payloadHash: ph });
  });

  it("the published test key set in production is reported as \"test\", not \"configured\"", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", Buffer.from(TEST_APPROVAL_SEED).toString("base64"));
    expect(approvalSigningStatus()).toBe("test");
    expect(approvalSigner()?.source).toBe("test");
  });

  it("an invalid key is reported and signs nothing; /api/health shows the status, never the key", async () => {
    for (const bad of ["not-a-32-byte-key", Buffer.alloc(31, 7).toString("base64"), Buffer.alloc(33, 7).toString("base64"), "!!!!"]) {
      vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", bad);
      expect(approvalSigningStatus()).toBe("invalid");
      expect(approvalSigner()).toBeNull();
    }
    // base64url is accepted too (what some secret managers emit).
    vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", Buffer.alloc(32, 0xfb).toString("base64url"));
    expect(approvalSigningStatus()).toBe("configured");
    const seed = randomBytes(32).toString("base64");
    vi.stubEnv("PRESIGN_APPROVAL_SIGNING_KEY", seed);
    const res = await healthRoute(new Request("https://presign-app.vercel.app/api/health", { headers: { "x-forwarded-for": "10.8.8.7" } }));
    const text = await res.text();
    expect(JSON.parse(text).data.approvalSigning).toBe("configured");
    expect(text).not.toContain(seed);
  });
});
