import { answerFor } from "./lib/protocol";

/**
 * Isolated-world bridge between the page hook and the extension.
 *
 * Handshake (at document_start, before site scripts run): the page hook keeps
 * its random secret in a closed shadow root of a <presign-channel> element.
 * Page scripts cannot open it; this script can, with
 * chrome.dom.openOrClosedShadowRoot. It reads the secret once — right away if
 * the hook started first, or when the hook says "presign:hook-ready" — and
 * acknowledges with an event named with it. Messages then travel as DOM
 * events named with that secret. No event ever carries the secret itself.
 */

(() => {
  let secret: string | null = null;

  const toPage = (msg: unknown) => {
    if (secret) document.dispatchEvent(new CustomEvent(`presign:${secret}:to-page`, { detail: JSON.stringify(msg) }));
  };

  const readChannel = (): string | null => {
    for (const el of Array.from(document.documentElement?.children ?? [])) {
      if (el.localName !== "presign-channel" || !(el instanceof HTMLElement)) continue;
      let root: ShadowRoot | null = null;
      try {
        root = chrome.dom.openOrClosedShadowRoot(el);
      } catch {
        root = null;
      }
      const s = root?.textContent ?? "";
      if (/^[0-9a-f]{32}$/.test(s)) return s;
    }
    return null;
  };
  const tryHandshake = () => {
    if (secret) return;
    const s = readChannel();
    if (!s) return;
    secret = s;
    document.removeEventListener("presign:hook-ready", tryHandshake);
    document.addEventListener(`presign:${secret}:to-content`, onHookMessage);
    document.dispatchEvent(new CustomEvent(`presign:${secret}:ack`));
  };
  document.addEventListener("presign:hook-ready", tryHandshake);
  tryHandshake(); // the hook may have started first
  if (!secret) document.dispatchEvent(new CustomEvent("presign:content-ready"));
  // Only during start-up, like the hook (and as long as it keeps its channel: EXT-006).
  setTimeout(() => document.removeEventListener("presign:hook-ready", tryHandshake), 3_000);

  /**
   * A decision for the page hook. An approval from a review carries the payload hash Presign's server
   * confirmed (the hook sends the wallet only bytes with that hash); `pass` marks the toolbar's own
   * switches (protection off, or off for this site), where nothing was reviewed.
   */
  function decide(id: string, d: { approved: boolean; reason?: string; rid?: string; payloadHash?: string; pass?: true }) {
    toPage({ kind: "decision", id, ...d });
  }

  function onHookMessage(e: Event) {
    let m: { kind?: string; id?: string; request?: unknown; rid?: string | null; outcome?: unknown } | null = null;
    try {
      m = JSON.parse((e as CustomEvent).detail as string);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (m.kind === "review" && typeof m.id === "string") {
      const id = m.id;
      // Protection on never fails open: if Presign cannot review, the request is refused (answerFor).
      const apply = (a: ReturnType<typeof answerFor>) => {
        if (a.kind === "approve") decide(id, { approved: true, pass: true });
        else if (a.kind === "deny") decide(id, { approved: false, reason: a.reason });
        // "wait": the decision arrives later from the background.
      };
      try {
        chrome.runtime.sendMessage({ kind: "presign:review", id, request: m.request }, (res?: { ok?: boolean; mode?: string; error?: string }) => {
          apply(answerFor(res, Boolean(chrome.runtime.lastError)));
        });
      } catch {
        apply(answerFor(undefined, true));
      }
    } else if (m.kind === "outcome") {
      // The outcome only feeds the extension's own log. A callback that reads lastError keeps a missing receiver
      // (extension reloaded) from surfacing as an uncaught rejection in the site's console; try/catch alone does not.
      try {
        chrome.runtime.sendMessage({ kind: "presign:outcome", rid: m.rid ?? null, outcome: m.outcome }, () => void chrome.runtime.lastError);
      } catch {
        // extension reloaded: nothing to report to
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg: { kind?: string; id?: string; approved?: boolean; reason?: string; rid?: string; payloadHash?: string }) => {
    if (msg?.kind === "presign:decision" && typeof msg.id === "string") {
      decide(msg.id, { approved: msg.approved === true, reason: msg.reason, rid: msg.rid, payloadHash: typeof msg.payloadHash === "string" ? msg.payloadHash : undefined });
    }
    return false;
  });
})();
