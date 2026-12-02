import { describe, expect, it, vi } from "vitest";
import { handleMessage, type BotDeps, type IncomingMessage } from "@/watchtower/bot";
import { HELP_TEXT, parseCommand } from "@/watchtower/core";
import { createRateLimiter } from "@/watchtower/limits";
import { WatchStore } from "@/watchtower/store";

// Plan A4-06: a chat can delete everything Watchtower holds for it, and nothing about a target outlives its last
// subscription (docs/legal/retention.md).
const A = "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu";
const B = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const state = (target: string) => ({ proposals: { [target]: { "1": "Active" } }, posture: { [target]: "HIGH" }, nonceVotes: {} });
const msg = (text: string, chat = "-100", chatType: IncomingMessage["chatType"] = "group"): IncomingMessage => ({ chat, chatType, user: "7", text });
const deps = (store: WatchStore, admin = true): BotDeps => ({ store, inspect: vi.fn(), isAdmin: vi.fn(async () => admin), baseUrl: "https://presign.example", now: () => 0, limiter: createRateLimiter() });

function seeded() {
  const store = new WatchStore(":memory:");
  store.subscribe("-100", A, "multisig");
  store.subscribe("-100", B, "multisig");
  store.subscribe("-200", B, "multisig");
  store.saveTarget(A, state(A) as never);
  store.saveTarget(B, state(B) as never);
  return store;
}

describe("Watchtower /forget (plan A4-06)", () => {
  it("is a command, listed in /help", () => {
    expect(parseCommand("/forget")).toEqual({ cmd: "forget" });
    expect(parseCommand("/forget@PresignBot")).toEqual({ cmd: "forget" });
    expect(HELP_TEXT).toContain("/forget");
  });

  it("deletes the chat's subscriptions and the states of targets nobody else watches; other chats keep theirs", async () => {
    const store = seeded();
    expect(await handleMessage(msg("/forget"), deps(store))).toMatch(/no longer watches anything \(2 targets\)/);
    expect(store.subscriptions("-100")).toEqual([]);
    expect(store.subscriptions("-200").map((s) => s.target)).toEqual([B]);
    expect(store.hasBaseline(A)).toBe(false);
    expect(store.state().proposals[A]).toBeUndefined();
    expect(store.hasBaseline(B)).toBe(true);
    expect(store.state().proposals[B]).toEqual({ "1": "Active" });
    expect(await handleMessage(msg("/forget"), deps(store))).toBe("Watchtower holds nothing for this chat.");
    store.close();
  });

  it("in a group only an administrator can; in a private chat the person can", async () => {
    const store = seeded();
    expect(await handleMessage(msg("/forget"), deps(store, false))).toMatch(/Only group administrators/);
    expect(store.subscriptions("-100")).toHaveLength(2);
    store.subscribe("42", A, "multisig");
    expect(await handleMessage(msg("/forget", "42", "private"), deps(store, false))).toMatch(/1 target\)/);
    store.close();
  });

  it("/unwatch of a target's last subscription also drops what was kept about it", () => {
    const store = seeded();
    store.unsubscribe("-100", A);
    expect(store.hasBaseline(A)).toBe(false);
    store.unsubscribe("-100", B);
    expect(store.hasBaseline(B)).toBe(true);
    store.close();
  });
});
