import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as explainRoute } from "@/app/api/presign/signing/explain/route";
import { GET as sessionRoute } from "@/app/api/presign/session/route";
import { AppError } from "@/lib/api/errors";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { createConnection, openConnection } from "@/lib/presign/connection";
import { createOwnershipChallenge, verifiedWalletFrom, walletCookie } from "@/lib/presign/ownership";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning, approveSigning } from "@/lib/presign/signing";
import { boundToSession, ensureSession, newSessionId, readCookie, sealToken, sessionBinding, sessionIdFrom } from "@/lib/presign/tokens";
import { WALLET } from "../helpers/fixtures";

// Tokens are HMAC-signed, not encrypted, and most of them are handed to page JavaScript
// (API responses, sessionStorage). They used to carry the session id in clear, so any script
// on the page could read the value of the HttpOnly presign_sid cookie from them.

const W = WALLET.toBase58();
const HOST = "presign.test";
const SECRET_A = "a".repeat(40);
const SECRET_B = "b".repeat(40);
const SIGN_IN = "example.com wants you to sign in with your Solana account:\nNonce: 12345678\nIssued At: 2026-10-04T00:00:00Z\nExpiration Time: 2026-10-04T00:10:00Z";

const req = (headers: Record<string, string> = {}, path = "/api/presign/connect", method = "POST") =>
  new Request(`https://${HOST}${path}`, { method, headers: { host: HOST, origin: `https://${HOST}`, "x-forwarded-proto": "https", "x-forwarded-for": `10.8.0.${Math.floor(Math.random() * 250)}`, ...headers } });
const reasonOf = async (p: unknown) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    return e instanceof AppError ? (e.details as { reason?: string } | undefined)?.reason : String(e);
  }
  return "no error";
};
/** The JSON a token carries (its first part), as any script holding the token can read it. */
const readable = (token: string) => Buffer.from(token.split(".")[0], "base64url").toString("utf8");

const fetchMock = vi.fn(async () => {
  throw new TypeError("network access is not allowed in this test file");
});

beforeEach(() => {
  vi.stubEnv("PRESIGN_SESSION_SECRET", SECRET_A);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  resetReplayRegistry();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetRateLimits();
  expect(fetchMock).not.toHaveBeenCalled();
});

async function everyToken(sid: string) {
  const connection = createConnection({ target: "https://app.example.org" }, req(), sid).connectionToken;
  const nonce = createOwnershipChallenge(W, HOST, sid).nonceToken;
  const review = await analyzeSigning({ type: "MESSAGE", payload: SIGN_IN, payloadEncoding: "utf8", walletAddress: W, domain: "https://example.com" }, sid);
  expect(review.analysisToken).not.toBeNull();
  const approval = await approveSigning({ analysisToken: review.analysisToken!, payload: SIGN_IN, payloadEncoding: "utf8", walletAddress: W, choice: review.decision.expectedChoice!, riskLevel: review.decision.risk.level }, sid, W);
  const setCookie = walletCookie(req(), { wallet: W, verifiedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }, sid);
  const wallet = decodeURIComponent(setCookie.match(/^presign_wallet=([^;]+)/)![1]);
  return { review, tokens: { connection, nonce, analysis: review.analysisToken!, findings: review.findingsToken, approval: approval.approvalToken, wallet } };
}

describe("tokens carry a keyed hash of the session id, never the id", () => {
  it("connection, ownership, analysis, findings and approval tokens, and the wallet cookie, contain no part of the session id", async () => {
    const { sid } = ensureSession(req());
    const [random, mac] = sid.split(".");
    const { tokens } = await everyToken(sid);
    for (const [kind, token] of Object.entries(tokens)) {
      const text = readable(token);
      expect(text, kind).not.toContain(random);
      expect(text, kind).not.toContain(mac);
      expect(token, kind).not.toContain(random);
      // Bound to the session through its keyed hash.
      expect(JSON.parse(text).d.sb, kind).toBe(sessionBinding(sid));
      expect(JSON.parse(text).d, kind).not.toHaveProperty("sid");
    }
  });

  it("the binding is keyed: the same id gives another value under another server key, and the hash is not the id", () => {
    const sid = newSessionId();
    const a = sessionBinding(sid);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toContain(sid.split(".")[0]);
    vi.stubEnv("PRESIGN_SESSION_SECRET", SECRET_B);
    expect(sessionBinding(sid)).not.toBe(a);
  });

  it("every session check still holds: another session, no session, or a token carrying the raw id is refused", async () => {
    const sid = newSessionId();
    const other = newSessionId();
    const { review, tokens } = await everyToken(sid);
    expect(openConnection(tokens.connection, sid).targetOrigin).toBe("https://app.example.org");
    expect(await reasonOf(() => openConnection(tokens.connection, other))).toBe("SESSION_MISMATCH");
    expect(await reasonOf(() => openConnection(tokens.connection, null))).toBe("SESSION_MISMATCH");
    expect(verifiedWalletFrom(tokens.wallet, sid)?.wallet).toBe(W);
    expect(verifiedWalletFrom(tokens.wallet, other)).toBeNull();
    expect(await reasonOf(approveSigning({ analysisToken: review.analysisToken!, payload: SIGN_IN, payloadEncoding: "utf8", walletAddress: W, choice: review.decision.expectedChoice!, riskLevel: review.decision.risk.level }, other, W))).toBe("SESSION_MISMATCH");

    // Genuine seals in the old shape (the raw id) or with the raw id where the hash belongs: no session matches them.
    const request = openConnection(tokens.connection, sid);
    expect(await reasonOf(() => openConnection(sealToken("connect", { r: request, sid }, 60_000), sid))).toBe("SESSION_MISMATCH");
    expect(await reasonOf(() => openConnection(sealToken("connect", { r: request, sb: sid }, 60_000), sid))).toBe("SESSION_MISMATCH");
    expect(boundToSession(sid, sid)).toBe(false);
    expect(boundToSession(sessionBinding(sid), null)).toBe(false);
    expect(boundToSession(undefined, sid)).toBe(false);
  });

  it("the explain route matches the findings token to the cookie's session", async () => {
    const { sid } = ensureSession(req());
    const other = newSessionId();
    const { review, tokens } = await everyToken(sid);
    const explain = (cookie: string, findings: unknown) =>
      explainRoute(new Request(`https://${HOST}/api/presign/signing/explain`, { method: "POST", headers: { ...Object.fromEntries(req().headers), "content-type": "application/json", cookie }, body: JSON.stringify({ findingsToken: tokens.findings, findings }) }));
    const refused = await explain(`presign_sid=${other}`, review.findings);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.details.reason).toBe("REQUEST_INVALID");
    // Its own session passes the session check (and stops at the findings check, before any AI call).
    const changed = await explain(`presign_sid=${sid}`, { ...review.findings, application: "changed" });
    expect((await changed.json()).error.details.reason).toBe("FINDINGS_MISMATCH");
  });

  it("rotation: tokens bound before PRESIGN_SESSION_SECRET changes stay bound while the previous secret is configured", () => {
    const sid = newSessionId();
    const token = createConnection({}, req(), sid).connectionToken;
    vi.stubEnv("PRESIGN_SESSION_SECRET", SECRET_B);
    vi.stubEnv("PRESIGN_SESSION_SECRET_PREVIOUS", SECRET_A);
    expect(openConnection(token, sid).requestId).toBeTruthy();
    expect(boundToSession(JSON.parse(readable(token)).d.sb, sid)).toBe(true);
    vi.stubEnv("PRESIGN_SESSION_SECRET_PREVIOUS", "");
    expect(boundToSession(JSON.parse(readable(token)).d.sb, sid)).toBe(false);
  });
});

describe("session cookie parsing", () => {
  const withCookie = (cookie: string, path = "/api/presign/session") => req({ cookie }, path, "GET");

  it("a session id is accepted only with its '.' separator", () => {
    const sid = newSessionId();
    const [random, mac] = sid.split(".");
    expect(sessionIdFrom(withCookie(`presign_sid=${sid}`))).toBe(sid);
    // Same random part and MAC, another separator: the same session under another id string.
    for (const sep of ["_", "-", "x", "%"]) expect(sessionIdFrom(withCookie(`presign_sid=${random}${sep}${mac}`)), sep).toBeNull();
  });

  it("malformed percent-encoding in a cookie is no cookie, not a server error", async () => {
    const sid = newSessionId();
    for (const bad of ["%", "%E0%A4%A", "%zz", "abc%"]) {
      expect(readCookie(withCookie(`presign_sid=${bad}`), "presign_sid"), bad).toBeNull();
      expect(sessionIdFrom(withCookie(`presign_sid=${bad}`)), bad).toBeNull();
    }
    // A well-formed cookie of the same name after a malformed one is still read.
    expect(sessionIdFrom(withCookie(`presign_sid=%E0%A4%A; presign_sid=${sid}`))).toBe(sid);

    // Was: URIError → 500, and an operator alert.
    const res = await sessionRoute(withCookie("presign_sid=%E0%A4%A; presign_wallet=%"));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ sessionActive: false, verified: null });
  });
});
