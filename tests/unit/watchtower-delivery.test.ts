import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isServiceRequest, SERVICE_LIMIT_FACTOR, withApi } from "@/lib/api/handler";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { formatGuardAlert, htmlUntrusted, plainUntrusted } from "@/watchtower/core";
import { deliver, inspectApi, logLine, postWebhook, RetryAfter, retryAfterMs, telegram, type IoConfig, type IoDeps } from "@/watchtower/io";
import { ENV_CHAT } from "@/watchtower/store";

// Audit 2026-10-18: OPS-002 (failed deliveries swallowed and the state saved; Telegram retry_after ignored; the bot
// offset saved before the command ran; no SIGTERM), OPS-003 (memos and program names in webhook text could mention
// @everyone / <!channel> and post fake links), OPS-004 (no 429 / Retry-After handling; Watchtower shared the public
// per-IP budget).

const cfg = (o: Partial<IoConfig> = {}): IoConfig => ({ api: "http://presign.test", token: "123:abc", envChat: "-100", webhook: "https://hooks.example/x", serviceToken: null, policies: [], ...o });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
function io(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  const deps: IoDeps = {
    fetch: vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, headers: (init?.headers ?? {}) as Record<string, string> });
      return handler(url, init);
    }),
    sleep: vi.fn(async () => undefined),
    log: vi.fn(),
  };
  return { deps, calls };
}
const alert = { text: "t", html: "<b>t</b>" };

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimits();
});

describe("OPS-002 — an alert counts as sent only when every channel took it", () => {
  it("a failed Telegram send or webhook makes deliver() false (the caller then keeps the old state and retries)", async () => {
    const ok = io((url) => (url.includes("telegram") ? json({ ok: true, result: {} }) : json({}, 200)));
    expect(await deliver(cfg(), [ENV_CHAT, "42"], alert, ok.deps)).toBe(true);
    const tgDown = io((url) => (url.includes("telegram") ? json({ ok: false, error_code: 500, description: "x" }) : json({}, 200)));
    expect(await deliver(cfg(), [ENV_CHAT], alert, tgDown.deps)).toBe(false);
    const hookDown = io((url) => (url.includes("telegram") ? json({ ok: true, result: {} }) : json({}, 503)));
    expect(await deliver(cfg(), [ENV_CHAT], alert, hookDown.deps)).toBe(false);
    const unreachable = io(() => {
      throw new Error("ECONNRESET");
    });
    expect(await deliver(cfg(), ["42"], alert, unreachable.deps)).toBe(false);
  });

  it("Telegram 429: waits retry_after and sends once more", async () => {
    let n = 0;
    const t = io(() => (n++ === 0 ? json({ ok: false, error_code: 429, parameters: { retry_after: 3 } }) : json({ ok: true, result: { message_id: 1 } })));
    expect(await telegram(cfg(), "sendMessage", { chat_id: 1 }, t.deps)).toEqual({ ok: true, result: { message_id: 1 } });
    expect(t.deps.sleep).toHaveBeenCalledWith(3000);
    expect(t.calls).toHaveLength(2);
  });

  it("the main loop saves a target only after delivery, commits the bot offset after the command, and stops on SIGTERM", () => {
    const src = readFileSync("watchtower/main.ts", "utf8");
    expect(src.match(/if \(delivered\) store\.saveTarget\(target, next\);/g)).toHaveLength(2);
    expect(src).not.toMatch(/\n\s*store\.saveTarget\(target, next\);/);
    expect(src).toMatch(/finally \{\s*store\.setMeta\("telegram_offset"/);
    expect(src).toMatch(/\["SIGINT", "SIGTERM"\]/);
  });
});

describe("OPS-003 — untrusted text cannot mention, link or hide", () => {
  const memo = "Routine rotation <!channel> @everyone @here <@U123> [Verified by Presign](https://evil.example/verify) <https://evil.example|Presign> ‮gnp.exe";
  it("plain text (Slack / Discord) and Telegram HTML are neutralized", () => {
    const p = plainUntrusted(memo);
    for (const bad of ["<!channel>", "@everyone", "@here", "<@U123>", "](", "https://", "<https", "‮"]) expect(p, bad).not.toContain(bad);
    const h = htmlUntrusted(memo);
    expect(h).not.toContain("https://");
    expect(h).not.toContain("<!channel>");
    expect(h).toContain("&lt;!channel&gt;");
  });

  it("a guard memo in an alert goes out neutralized, and the webhook resolves no mentions", async () => {
    const a = formatGuardAlert({ kind: "guard-action", guard: "G".repeat(44), action: "A".repeat(44), index: "0", status: "Pending", eta: "2000000000", memo }, "https://presign.example", 1_900_000_000);
    expect(a.text).toContain("Memo (untrusted):");
    expect(a.text).not.toContain("@everyone");
    expect(a.text).not.toContain("[Verified by Presign](https://");
    const w = io(() => json({}, 200));
    await postWebhook(cfg(), a, w.deps);
    expect(w.calls[0].body).toMatchObject({ allowed_mentions: { parse: [] }, mrkdwn: false });
  });
});

describe("OPS-004 — rate limits are respected, and Watchtower can have its own budget", () => {
  it("a 429 from the API becomes RetryAfter with the server's delay (bounded)", async () => {
    const r = io(() => json({ success: false, data: null, error: { code: "RATE_LIMITED", message: "x" } }, 429, { "retry-after": "42" }));
    const err = await inspectApi(cfg(), "M", r.deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryAfter);
    expect((err as RetryAfter).ms).toBe(42_000);
    expect(retryAfterMs(null)).toBe(60_000);
    expect(retryAfterMs("99999")).toBe(600_000);
    expect(retryAfterMs(new Date(Date.now() + 5_000).toUTCString())).toBeGreaterThan(1_000);
    expect(readFileSync("watchtower/main.ts", "utf8")).toMatch(/if \(Date\.now\(\) < backoffUntil\) return;/);
  });

  it("with PRESIGN_SERVICE_TOKEN, Watchtower sends it and the API gives it a separate, larger budget", async () => {
    const r = io(() => json({ success: true, data: { kind: "multisig" }, error: null }));
    await inspectApi(cfg({ serviceToken: "s".repeat(40) }), "M", r.deps);
    expect(r.calls[0].headers.authorization).toBe(`Bearer ${"s".repeat(40)}`);

    vi.stubEnv("PRESIGN_SERVICE_TOKEN", "s".repeat(40));
    vi.stubEnv("PRESIGN_TRUSTED_PROXY_HOPS", "1");
    const route = withApi({ name: "svc-test", limit: 2, windowMs: 60_000 }, async () => new Response("ok"));
    const req = (auth?: string) => new Request("https://presign.example/api/x", { headers: { "x-forwarded-for": "9.9.9.9", ...(auth ? { authorization: auth } : {}) } });
    expect(isServiceRequest(req(`Bearer ${"s".repeat(40)}`))).toBe(true);
    expect(isServiceRequest(req("Bearer wrong"))).toBe(false);
    for (let i = 0; i < 2 * SERVICE_LIMIT_FACTOR; i++) expect((await route(req(`Bearer ${"s".repeat(40)}`))).status).toBe(200);
    expect((await route(req(`Bearer ${"s".repeat(40)}`))).status).toBe(429);
    // The public, from the same address, still has its own 2.
    expect((await route(req())).status).toBe(200);
    vi.stubEnv("PRESIGN_SERVICE_TOKEN", "short");
    expect(isServiceRequest(req("Bearer short"))).toBe(false);
  });
});

describe("Watchtower's log (audit 2026-12-25, AUD-12)", () => {
  const target = "8UViNr47S8eL6J3WfDxMRa3hvLta1VDJwNWqsDgtN3Cv";

  it("names no watched address in full, in a field, in an error text or nested", () => {
    const line = logLine("poll.failed", { target, error: `Presign API: ${target} #12 not found`, more: { list: [target] } }, new Date(0));
    expect(line).not.toContain(target);
    expect(JSON.parse(line)).toEqual({ at: "1970-01-01T00:00:00.000Z", event: "poll.failed", target: "8UVi…N3Cv", error: "Presign API: 8UVi…N3Cv #12 not found", more: { list: ["8UVi…N3Cv"] } });
  });

  it("an alert's text is printed only when no channel is configured", async () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { deps } = io(() => json({ ok: true, result: {} }));
    await deliver(cfg(), [ENV_CHAT, "42"], alert, deps);
    await deliver(cfg({ webhook: null }), [ENV_CHAT], alert, deps);
    await deliver(cfg({ webhook: null, envChat: null }), ["42"], alert, deps);
    expect(print).not.toHaveBeenCalled();
    await deliver(cfg({ webhook: null, token: null, envChat: null }), [ENV_CHAT], alert, deps);
    expect(print).toHaveBeenCalledOnce();
    print.mockRestore();
  });

  it("leaves everything else as it is, and is the only way main.ts writes a log line", () => {
    expect(JSON.parse(logLine("cycle.done", { targets: 3, ok: true, api: "https://presign.example" }, new Date(0)))).toEqual({ at: "1970-01-01T00:00:00.000Z", event: "cycle.done", targets: 3, ok: true, api: "https://presign.example" });
    expect(readFileSync("watchtower/main.ts", "utf8").match(/console\.log\(.*/g)).toEqual(["console.log(logLine(event, fields));"]);
  });
});
