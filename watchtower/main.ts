/**
 * Presign Watchtower — watches Squads multisigs and Presign Guards through the
 * Presign API and explains every new proposal / scheduled action to the chats
 * that watch it (Telegram, Slack/Discord webhook, console). Teams onboard
 * themselves: add the bot to the signers' group and send /watch <multisig>.
 * Read-only: it never holds keys and never signs.
 *
 * Each cycle polls the environment's targets first, then bot-added targets in
 * turns (at most LIMITS.botPerCycle per cycle), at most LIMITS.concurrency at
 * once; the bot limits targets per chat and in all, and inspections per person
 * (./limits.ts), so subscriptions cannot delay the operator's own alerts.
 *
 *   npm run watchtower               run continuously
 *   npm run watchtower -- --once     one cycle (cron / testing)
 *
 * Configuration (environment, or .env.local via npm run watchtower):
 *   PRESIGN_API_URL      Presign base URL (default http://localhost:3000)
 *   PRESIGN_PUBLIC_URL   base URL used in links (default PRESIGN_API_URL)
 *   TELEGRAM_BOT_TOKEN   enables the bot (/watch, /unwatch, /list, /check) and Telegram delivery
 *   TELEGRAM_CHAT_ID     chat that receives alerts for WATCH_* targets (optional)
 *   WATCH_MULTISIGS, WATCH_GUARDS   comma-separated targets watched from the environment (optional)
 *   ALERT_WEBHOOK_URL    Slack/Discord-compatible webhook for WATCH_* targets (optional)
 *   POLL_SECONDS         >= 10 (default 30)
 *   WATCH_DB             SQLite file (default .watchtower.db)
 *   ALERT_EXISTING=true  alert WATCH_* targets' already-pending items on first start
 *   PRESIGN_POLICY_FILE  team policy JSON (one policy, or an array keyed by `multisig`) checked on every proposal
 *   PRESIGN_SERVICE_TOKEN  the Presign API's separate rate-limit budget for this Watchtower (same value on both sides)
 *
 * Delivery is at least once: a target's new state is saved only after every alert for it was accepted by every
 * channel; otherwise the next cycle finds the same events and sends them again (a duplicate beats a lost alert).
 * Polling is not real time: a proposal can be approved and executed between two polls (POLL_SECONDS), so Watchtower
 * explains proposals to the signers; it does not stop anyone from signing.
 */
import type { InspectResult, ProposalInspection } from "../lib/multisig/types.ts";
import type { GuardActionInspection } from "../lib/guard/types.ts";
import { readFileSync } from "node:fs";
import { parsePolicyFile, type PolicyJson } from "../lib/policy/file.ts";
import { handleMessage, type IncomingMessage } from "./bot.ts";
import { diffGuard, diffOverview, formatAlert, formatGuardAlert } from "./core.ts";
import { deliver, handleSeenPress, inspectApi, RetryAfter, sendTelegram, telegram, type IoDeps, type SeenPress } from "./io.ts";
import { createRateLimiter, cycleTargets, LIMITS, runLimited, type RateLimiter } from "./limits.ts";
import { ENV_CHAT, WatchStore, type TargetKind } from "./store.ts";

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function list(name: string): string[] {
  const items = (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = items.filter((m) => !BASE58_ADDRESS.test(m));
  if (bad.length) throw new Error(`${name}: not a Solana address: ${bad.join(", ")}`);
  return items;
}

function policies(): PolicyJson[] {
  const path = process.env.PRESIGN_POLICY_FILE;
  if (!path) return [];
  try {
    return parsePolicyFile(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`PRESIGN_POLICY_FILE: ${error instanceof Error ? error.message : "unreadable"}`);
  }
}

function config() {
  const api = (process.env.PRESIGN_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const cfg = {
    api,
    publicUrl: (process.env.PRESIGN_PUBLIC_URL || api).replace(/\/$/, ""),
    pollMs: Math.max(10, Number(process.env.POLL_SECONDS ?? 30) || 30) * 1000,
    token: process.env.TELEGRAM_BOT_TOKEN || null,
    envChat: process.env.TELEGRAM_CHAT_ID || null,
    webhook: process.env.ALERT_WEBHOOK_URL || null,
    serviceToken: process.env.PRESIGN_SERVICE_TOKEN || null,
    db: process.env.WATCH_DB || ".watchtower.db",
    alertExisting: process.env.ALERT_EXISTING === "true",
    once: process.argv.includes("--once"),
    multisigs: list("WATCH_MULTISIGS"),
    guards: list("WATCH_GUARDS"),
    policies: policies(),
  };
  if (!cfg.token && cfg.multisigs.length + cfg.guards.length === 0) throw new Error("Set TELEGRAM_BOT_TOKEN (self-service bot) and/or WATCH_MULTISIGS / WATCH_GUARDS.");
  return cfg;
}

type Config = ReturnType<typeof config>;

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

const deps: IoDeps = { fetch: (url, init) => fetch(url, init), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log };
const inspect = (cfg: Config, input: string): Promise<InspectResult> => inspectApi(cfg, input, deps);

/** Set by a 429 from the Presign API: no polling until then (OPS-004). */
let backoffUntil = 0;

async function pollTarget(cfg: Config, store: WatchStore, target: string, kind: TargetKind) {
  if (Date.now() < backoffUntil) return;
  let r: InspectResult;
  try {
    r = await inspect(cfg, target);
  } catch (error) {
    if (error instanceof RetryAfter) backoffUntil = Math.max(backoffUntil, Date.now() + error.ms);
    log("poll.failed", { target, error: error instanceof Error ? error.message : "unknown" });
    return;
  }
  const chats = store.chatsFor(target);
  const alertExisting = cfg.alertExisting && chats.includes(ENV_CHAT);
  const now = Math.floor(Date.now() / 1000);
  let delivered = true;
  if (r.kind === "multisig") {
    const { events, next } = diffOverview(store.state(), r.overview, alertExisting);
    for (const event of events) {
      let inspection: ProposalInspection | null = null;
      if (event.kind === "new-proposal") {
        const d = await inspect(cfg, `${event.multisig} #${event.index}`).catch(() => null);
        inspection = d?.kind === "proposal" ? d.inspection : null;
      }
      if (!(await deliver(cfg, chats, formatAlert(event, cfg.publicUrl, inspection), deps))) delivered = false;
    }
    if (delivered) store.saveTarget(target, next);
    log(delivered ? "poll.ok" : "delivery.failed_will_retry", { target, kind, events: events.length });
  } else if (r.kind === "guard") {
    const { events, next } = diffGuard(store.state(), r.overview, alertExisting);
    for (const event of events) {
      let inspection: GuardActionInspection | null = null;
      if (event.kind === "guard-action") {
        const d = await inspect(cfg, event.action).catch(() => null);
        inspection = d?.kind === "guard-action" ? d.inspection : null;
      }
      if (!(await deliver(cfg, chats, formatGuardAlert(event, cfg.publicUrl, now, inspection), deps))) delivered = false;
    }
    if (delivered) store.saveTarget(target, next);
    log(delivered ? "poll.ok" : "delivery.failed_will_retry", { target, kind, events: events.length });
  } else {
    log("poll.unexpected_kind", { target, kind: r.kind });
  }
}

interface TgUpdate {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: IncomingMessage["chatType"] }; from?: { id: number } };
  /** A press on a button of the bot's own message: the "Seen" button of a critical alert (plan A3-17). */
  callback_query?: SeenPress;
}

async function pollBot(cfg: Config, store: WatchStore, limiter: RateLimiter, waitSeconds: number) {
  const offset = Number(store.getMeta("telegram_offset") ?? 0);
  const updates = (await telegram<TgUpdate[]>(cfg, "getUpdates", { offset, timeout: waitSeconds, allowed_updates: ["message", "callback_query"] }, deps, (waitSeconds + 10) * 1000)).result ?? [];
  for (const u of updates) {
    // The offset moves past an update only once it was handled (OPS-002: it was saved first, so a crash lost the
    // command); a command that throws is logged and skipped, not retried forever.
    try {
      if (u.callback_query) {
        await handleSeenPress(cfg, u.callback_query, deps);
        continue;
      }
      const m = u.message;
      if (!m?.text || !m.from) continue;
      const msg: IncomingMessage = { chat: String(m.chat.id), chatType: m.chat.type, user: String(m.from.id), text: m.text };
      const reply = await handleMessage(msg, {
        store,
        inspect: (input) => inspect(cfg, input),
        isAdmin: async (chat, user) => {
          const member = (await telegram<{ status: string }>(cfg, "getChatMember", { chat_id: chat, user_id: Number(user) }, deps)).result;
          return member?.status === "creator" || member?.status === "administrator";
        },
        baseUrl: cfg.publicUrl,
        now: () => Math.floor(Date.now() / 1000),
        limiter,
      });
      if (reply) await sendTelegram(cfg, msg.chat, reply, deps);
      log("bot.command", { chatType: msg.chatType, handled: reply !== null });
    } catch (error) {
      log("bot.command_failed", { error: error instanceof Error ? error.name : "unknown" });
    } finally {
      store.setMeta("telegram_offset", String(u.update_id + 1));
    }
  }
}

async function main() {
  const cfg = config();
  const store = new WatchStore(cfg.db);
  const limiter = createRateLimiter();
  for (const m of cfg.multisigs) store.subscribe(ENV_CHAT, m, "multisig");
  for (const g of cfg.guards) store.subscribe(ENV_CHAT, g, "guard");
  log("watchtower.start", { api: cfg.api, pollSeconds: cfg.pollMs / 1000, bot: Boolean(cfg.token), envTargets: cfg.multisigs.length + cfg.guards.length, webhook: Boolean(cfg.webhook), policies: cfg.policies.length });

  let stopping = false;
  // SIGTERM is what Railway / Docker send on redeploy: stop after the current cycle, with the store closed cleanly.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopping = true;
      log("watchtower.stop", { signal });
    });
  }
  let lastPoll = 0;
  let cursor = 0;
  do {
    if (Date.now() - lastPoll >= cfg.pollMs || cfg.once) {
      lastPoll = Date.now();
      const all = store.pollTargets();
      const { batch, nextCursor } = cycleTargets(all, cursor);
      cursor = nextCursor;
      await runLimited(batch, LIMITS.concurrency, (t) => pollTarget(cfg, store, t.target, t.kind), (t, error) => log("poll.failed", { target: t.target, error: error instanceof Error ? error.message : "unknown" }));
      log("cycle.done", { targets: all.length, polled: batch.length, ms: Date.now() - lastPoll });
    }
    if (cfg.once || stopping) break;
    // The bot's long poll doubles as the loop's wait; without a bot, sleep until the next poll.
    if (cfg.token) await pollBot(cfg, store, limiter, Math.min(25, Math.ceil(cfg.pollMs / 1000)));
    else await new Promise((r) => setTimeout(r, cfg.pollMs));
  } while (!stopping);
  if (cfg.token && cfg.once) await pollBot(cfg, store, limiter, 0);
  store.close();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
