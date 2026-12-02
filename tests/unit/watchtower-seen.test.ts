import { describe, expect, it, vi } from "vitest";
import { formatAlert, plainUntrusted, SEEN_DATA, seenByKeyboard } from "@/watchtower/core";
import { deliver, handleSeenPress, type IoConfig, type IoDeps } from "@/watchtower/io";
import { ENV_CHAT } from "@/watchtower/store";
import type { ProposalInspection } from "@/lib/multisig/types";

// Plan A3-17: a critical alert carries a "Seen" button in Telegram; pressing it shows the whole group who is on it.
const cfg: IoConfig = { api: "http://presign.test", token: "123:abc", envChat: "-100", webhook: "https://hooks.example/x", serviceToken: null, policies: [] };
function io(handler: (url: string) => unknown = () => ({ ok: true, result: {} })) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const deps: IoDeps = {
    fetch: vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify(handler(url)));
    }),
    sleep: vi.fn(async () => undefined),
    log: vi.fn(),
  };
  return { deps, calls };
}
// The shape tests/unit/watchtower.test.ts uses for formatAlert.
const inspection = (level: string) =>
  ({
    risk: { level, status: "COMPLETE", signals: [{ severity: level, title: "Admin moves outside the multisig" }] },
    analysis: { payloads: [{ privileged: [{ programName: "Drift Protocol v2", action: "updateAdmin", newAuthority: "H7PiGqqUaanBovwKgEtreJbKmQe6dbq6VTrw6guy7ZgL", control: "outside" }] }] },
  }) as unknown as ProposalInspection;
const MS = "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu";

describe("the \"Seen\" button on critical alerts (plan A3-17)", () => {
  it("only critical alerts are marked: a CRITICAL proposal or a setup that became CRITICAL", () => {
    expect(formatAlert({ kind: "new-proposal", multisig: MS, index: "7", status: "Active" }, "https://presign-app.vercel.app", inspection("CRITICAL")).critical).toBe(true);
    expect(formatAlert({ kind: "new-proposal", multisig: MS, index: "8", status: "Active" }, "https://presign-app.vercel.app", inspection("HIGH")).critical).toBe(false);
    expect(formatAlert({ kind: "posture-change", multisig: MS, from: "LOW", to: "CRITICAL" }, "https://presign-app.vercel.app").critical).toBe(true);
    expect(formatAlert({ kind: "posture-change", multisig: MS, from: "CRITICAL", to: "LOW" }, "https://presign-app.vercel.app").critical).toBe(false);
  });

  it("Telegram gets the button with a critical alert only; the webhook text is unchanged", async () => {
    const { deps, calls } = io();
    await deliver(cfg, [ENV_CHAT, "42"], { text: "t", html: "<b>t</b>", critical: true }, deps);
    const sends = calls.filter((c) => c.url.endsWith("/sendMessage"));
    expect(sends).toHaveLength(2);
    for (const s of sends) expect(s.body.reply_markup).toEqual({ inline_keyboard: [[{ text: expect.stringMatching(/Seen/), callback_data: SEEN_DATA }]] });
    const hook = calls.find((c) => c.url === cfg.webhook);
    expect(hook?.body).not.toHaveProperty("reply_markup");
    const plain = io();
    await deliver(cfg, ["42"], { text: "t", html: "<b>t</b>" }, plain.deps);
    expect(plain.calls[0].body).not.toHaveProperty("reply_markup");
  });

  it("pressing it replaces the button with who saw it and when, and answers the press", async () => {
    const { deps, calls } = io();
    const recorded = await handleSeenPress(cfg, { id: "cb1", data: SEEN_DATA, from: { first_name: "Mert" }, message: { message_id: 55, chat: { id: -100 } } }, deps, new Date("2026-12-02T09:41:30Z"));
    expect(recorded).toBe(true);
    const edit = calls.find((c) => c.url.endsWith("/editMessageReplyMarkup"));
    expect(edit?.body).toEqual({ chat_id: -100, message_id: 55, reply_markup: { inline_keyboard: [[{ text: "✅ Seen by Mert · 09:41 UTC", callback_data: `${SEEN_DATA}:done` }]] } });
    expect(calls.find((c) => c.url.endsWith("/answerCallbackQuery"))?.body).toMatchObject({ callback_query_id: "cb1", text: expect.stringMatching(/Recorded/) });
  });

  it("any other press (including the done button) is only answered; nothing is edited", async () => {
    const { deps, calls } = io();
    expect(await handleSeenPress(cfg, { id: "cb2", data: `${SEEN_DATA}:done`, message: { message_id: 1, chat: { id: 1 } } }, deps)).toBe(false);
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["answerCallbackQuery"]);
  });

  it("a name cannot spoof the label: control, zero-width and bidi characters are removed, length is capped", () => {
    const sneaky = `Ali${String.fromCharCode(0x202e)}ecilop${String.fromCharCode(0x200b)}${String.fromCharCode(0x07)}`;
    expect(seenByKeyboard(sneaky, new Date("2026-12-02T00:00:00Z")).inline_keyboard[0][0].text).toBe("✅ Seen by Aliecilop · 00:00 UTC");
    expect(seenByKeyboard("x".repeat(100), new Date("2026-12-02T00:00:00Z")).inline_keyboard[0][0].text).toBe(`✅ Seen by ${"x".repeat(32)} · 00:00 UTC`);
    expect(seenByKeyboard(undefined, new Date("2026-12-02T00:00:00Z")).inline_keyboard[0][0].text).toMatch(/Seen by someone/);
  });

  it("untrusted alert text still loses its hidden characters (the class is built from code points now)", () => {
    expect(plainUntrusted(`a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x2066)}c${String.fromCharCode(0x85)}d`)).toBe("a b c d");
  });
});
