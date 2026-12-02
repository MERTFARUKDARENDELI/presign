import { describe, expect, it } from "vitest";
import { redact, redactString } from "@/lib/api/logger";

// Plan A1-16: the logger already redacted Anthropic-style keys, api-key URL parameters, bearer tokens and fields named
// like secrets. It did not catch Google API keys (the Gemini backup), Telegram bot tokens or Bot API paths, sealed
// review/session tokens in fields such as findingsToken, or cookies. Fake values only.

const GOOGLE = `AIza${"S".repeat(35)}`;
const BOT = `1234567890:AA${"b".repeat(33)}`;

describe("log redaction", () => {
  it("Google API keys in messages and URLs", () => {
    const out = redactString(`GoogleGenerativeAI error for key ${GOOGLE} at https://generativelanguage.googleapis.com/x?key=${GOOGLE}`);
    expect(out).not.toContain(GOOGLE);
    expect(out).toContain("[REDACTED]");
  });

  it("Telegram bot tokens, bare or inside a Bot API URL", () => {
    expect(redactString(`token ${BOT} rejected`)).not.toContain(BOT);
    const url = redactString(`fetch failed: https://api.telegram.org/bot${BOT}/sendMessage`);
    expect(url).not.toContain(BOT);
    expect(url).toContain("https://api.telegram.org/bot[REDACTED]/sendMessage");
  });

  it("sealed tokens and cookies by field name, at any depth", () => {
    const out = JSON.stringify(
      redact({
        findingsToken: "sealed-findings",
        preparedToken: "sealed-prepared",
        cleanupToken: "sealed-cleanup",
        token: "sealed",
        request: { headers: { cookie: "presign_session=abc", "set-cookie": "presign_session=def" }, sessionToken: "s" },
      }),
    );
    for (const secret of ["sealed-findings", "sealed-prepared", "sealed-cleanup", '"sealed"', "presign_session=abc", "presign_session=def", '"s"']) expect(out, secret).not.toContain(secret);
  });

  it("keeps what is not secret: mints, signatures, counts, ordinary text", () => {
    const fields = {
      tokenMint: "So11111111111111111111111111111111111111112",
      tokens: 3,
      signature: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW",
      message: "Simulation failed: InvalidAccountForFee",
      slot: 1_234_567,
    };
    expect(redact(fields)).toEqual(fields);
  });
});
