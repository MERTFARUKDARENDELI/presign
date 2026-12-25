import type { InspectResult } from "../lib/multisig/types.ts";
import { firstAddress, policyFor, type PolicyJson } from "../lib/policy/file.ts";
import { SEEN_DATA, seenByKeyboard, seenKeyboard, type Alert } from "./core.ts";
import { ENV_CHAT } from "./store.ts";

/**
 * Watchtower's network edge: the Presign API, Telegram and the Slack/Discord webhook. Kept apart from main.ts (which
 * runs on import) so delivery can be tested. Every call reports whether it worked: an alert counts as sent only when
 * every channel it goes to accepted it (audit 2026-10-18, OPS-002: failures were swallowed and the target state saved,
 * so an alert that never arrived was never retried).
 */

export interface IoConfig {
  api: string;
  token: string | null;
  envChat: string | null;
  webhook: string | null;
  /** PRESIGN_SERVICE_TOKEN: the API's separate budget for this Watchtower (OPS-004). Never logged. */
  serviceToken: string | null;
  policies: PolicyJson[];
}

export interface IoDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

/** A Solana address, wherever it stands in a text. */
const ADDRESS = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;

/**
 * One line of Watchtower's log. Addresses are shortened: a host's log would otherwise say which multisigs a customer
 * watches (audit 2026-12-25, AUD-12). The first and last four characters are enough to find a target in the database.
 */
export function logLine(event: string, fields: Record<string, unknown> = {}, at: Date = new Date()): string {
  return JSON.stringify({ at: at.toISOString(), event, ...fields }, (_, v: unknown) => (typeof v === "string" ? v.replace(ADDRESS, (a) => `${a.slice(0, 4)}…${a.slice(-4)}`) : v));
}

/** The API answered 429: wait `ms` before asking again (OPS-004). */
export class RetryAfter extends Error {
  // A plain field, not a constructor parameter property: Node runs this file with type stripping only.
  readonly ms: number;
  constructor(ms: number) {
    super(`rate limited by the Presign API; retrying in ${Math.ceil(ms / 1000)} s`);
    this.ms = ms;
  }
}

/** Retry-After (seconds or an HTTP date), bounded to [1 s, 10 min]; `fallback` when absent or unreadable. */
export function retryAfterMs(header: string | null, now: number = Date.now(), fallback = 60_000): number {
  const clamp = (ms: number) => Math.min(Math.max(ms, 1_000), 600_000);
  if (!header) return fallback;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return clamp(seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? clamp(at - now) : fallback;
}

export async function inspectApi(cfg: IoConfig, input: string, deps: IoDeps): Promise<InspectResult> {
  const policy = policyFor(cfg.policies, firstAddress(input)) ?? undefined;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.serviceToken) headers.authorization = `Bearer ${cfg.serviceToken}`;
  const res = await deps.fetch(`${cfg.api}/api/multisig/inspect`, { method: "POST", headers, body: JSON.stringify({ input, policy }), signal: AbortSignal.timeout(90_000) });
  if (res.status === 429) throw new RetryAfter(retryAfterMs(res.headers.get("retry-after")));
  const body = (await res.json()) as { success: boolean; data: InspectResult | null; error: { code: string; message: string } | null };
  if (!res.ok || !body.success || !body.data) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return body.data;
}

/**
 * Telegram Bot API call. Never log the URL: it contains the bot token. A 429 carries `parameters.retry_after`: wait
 * that long (at most 60 s) and try once more, instead of dropping the message (OPS-002).
 */
export async function telegram<T>(cfg: IoConfig, method: string, body: object, deps: IoDeps, timeoutMs = 15_000): Promise<{ ok: boolean; result: T | null }> {
  if (!cfg.token) return { ok: false, result: null };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await deps.fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      const j = (await res.json()) as { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
      if (j.ok) return { ok: true, result: j.result ?? null };
      const wait = j.error_code === 429 ? Number(j.parameters?.retry_after) : NaN;
      deps.log("telegram.error", { method, code: j.error_code ?? res.status, retryAfter: Number.isFinite(wait) ? wait : null });
      if (attempt === 0 && Number.isFinite(wait) && wait > 0 && wait <= 60) {
        await deps.sleep(wait * 1000);
        continue;
      }
      return { ok: false, result: null };
    } catch (error) {
      deps.log("telegram.unreachable", { method, error: error instanceof Error ? error.name : "unknown" });
      return { ok: false, result: null };
    }
  }
  return { ok: false, result: null };
}

export async function sendTelegram(cfg: IoConfig, chat: string, html: string, deps: IoDeps, replyMarkup?: object): Promise<boolean> {
  return (await telegram(cfg, "sendMessage", { chat_id: chat, text: html, parse_mode: "HTML", disable_web_page_preview: true, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }, deps)).ok;
}

/** A button press on a bot message (Telegram callback_query), as far as the "Seen" button needs it. */
export interface SeenPress {
  id: string;
  data?: string;
  from?: { first_name?: string };
  message?: { message_id: number; chat: { id: number } };
}

/**
 * Someone pressed "Seen" on a critical alert (plan A3-17): the button becomes "Seen by <name> · <time> UTC" for the
 * whole group, so a critical alert is not left unread because everyone assumed someone else had it. Any other press is
 * only answered (Telegram expects every press to be).
 */
export async function handleSeenPress(cfg: IoConfig, press: SeenPress, deps: IoDeps, now: Date = new Date()): Promise<boolean> {
  if (press.data !== SEEN_DATA || !press.message) {
    await telegram(cfg, "answerCallbackQuery", { callback_query_id: press.id }, deps);
    return false;
  }
  const edited = await telegram(cfg, "editMessageReplyMarkup", { chat_id: press.message.chat.id, message_id: press.message.message_id, reply_markup: seenByKeyboard(press.from?.first_name, now) }, deps);
  await telegram(cfg, "answerCallbackQuery", { callback_query_id: press.id, text: edited.ok ? "Recorded: the group sees that you are on it." : "Could not record it. Tell the group directly." }, deps);
  deps.log("alert.seen", { recorded: edited.ok });
  return edited.ok;
}

/**
 * Slack / Discord webhook. The text's untrusted parts are already neutralized (core.ts plainUntrusted); on top,
 * Discord is told to resolve no mention at all and Slack not to format the text (OPS-003).
 */
export async function postWebhook(cfg: IoConfig, alert: Alert, deps: IoDeps): Promise<boolean> {
  if (!cfg.webhook) return true;
  const res = await deps
    .fetch(cfg.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: alert.text, mrkdwn: false, content: alert.text.slice(0, 1990), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(15_000),
    })
    .catch(() => null);
  deps.log("delivery.webhook", { ok: res?.ok ?? false, status: res?.status ?? null });
  return res?.ok ?? false;
}

/** Sends one alert to every chat that watches the target; true only when every channel accepted it. */
export async function deliver(cfg: IoConfig, chats: string[], alert: Alert, deps: IoDeps): Promise<boolean> {
  // With no channel configured (a local run) the terminal is the channel. Otherwise the text stays out of the host's
  // log: it names the watched multisig and what its proposal does.
  if (chats.includes(ENV_CHAT) && !(cfg.token && cfg.envChat) && !cfg.webhook) console.log(`\n${alert.text}\n`);
  let all = true;
  for (const chat of chats) {
    // A critical alert carries a "Seen" button in Telegram (plan A3-17); webhooks get the text only.
    const markup = alert.critical ? seenKeyboard() : undefined;
    if (chat === ENV_CHAT) {
      if (cfg.envChat && !(await sendTelegram(cfg, cfg.envChat, alert.html, deps, markup))) all = false;
      if (!(await postWebhook(cfg, alert, deps))) all = false;
    } else if (!(await sendTelegram(cfg, chat, alert.html, deps, markup))) {
      all = false;
    }
  }
  return all;
}
