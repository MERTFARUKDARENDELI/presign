import { isSharedPublicEndpoint } from "@/lib/solana/cluster";

/**
 * Private mode's lock (plan 2.1). Before a transaction can be typed, the page adds a second Content-Security-Policy to
 * itself. The browser then enforces both, and a page can only add a policy, never remove one: from there on nothing in
 * this document can reach Presign or anyone but the chosen RPC provider, until it is closed or reloaded.
 */

export type RpcAddress = { ok: true; url: string; origin: string; host: string } | { ok: false; reason: string };

/** The RPC address as typed, checked before anything is sent to it. `here` is this page's own origin. */
export function parseRpcAddress(raw: string, here: string): RpcAddress {
  const text = raw.trim();
  if (!URL.canParse(text)) return { ok: false, reason: "Enter the full address, starting with https://" };
  const url = new URL(text);
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return { ok: false, reason: "The address must start with https://. Plain http works only for a node on this computer." };
  if (url.username || url.password) return { ok: false, reason: "Browsers refuse addresses with a user name and password. Use the address with the key in its path or after the ?" };
  if (url.origin === here) return { ok: false, reason: "This is Presign's own address. Enter your RPC provider's." };
  if (isSharedPublicEndpoint(url.href)) return { ok: false, reason: "This is Solana's shared public endpoint: anyone can use it, and no contract covers what happens to your transaction there. Use your own node or a provider you have an account with." };
  return { ok: true, url: url.href, origin: url.origin, host: url.host };
}

/** No request to anyone but the RPC provider, no form, no new script, frame, worker or remote image. */
export function lockPolicy(rpcOrigin: string): string {
  return ["default-src 'none'", `connect-src ${rpcOrigin}`, "style-src 'unsafe-inline'", "img-src data: blob:", "base-uri 'none'", "form-action 'none'"].join("; ");
}

/**
 * Locks this document to `rpcOrigin` and tests the lock: a request to Presign must be stopped by the browser itself.
 * A request that fails for another reason (no network) proves nothing, so only the browser's own violation report
 * counts. False means "not locked": the caller must not ask for a transaction.
 */
export async function lockPage(rpcOrigin: string, probe = "/api/health"): Promise<boolean> {
  const meta = document.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = lockPolicy(rpcOrigin);
  document.head.append(meta);

  const target = new URL(probe, window.location.href).href;
  let reported = false;
  const onViolation = (e: SecurityPolicyViolationEvent) => {
    if (e.effectiveDirective === "connect-src" && e.disposition === "enforce" && target.startsWith(e.blockedURI)) reported = true;
  };
  document.addEventListener("securitypolicyviolation", onViolation);
  try {
    const answered = await fetch(target, { cache: "no-store" }).then(() => true, () => false);
    // The report is a separate event and may come just after the failure.
    for (let i = 0; i < 20 && !answered && !reported; i++) await new Promise((r) => setTimeout(r, 50));
    return reported && !answered;
  } finally {
    document.removeEventListener("securitypolicyviolation", onViolation);
  }
}

/**
 * True when this document was first loaded for another page: its address changed without a new load, so it still has
 * that page's Content-Security-Policy, which does not allow an RPC provider of the person's own.
 */
export function openedFromAnotherPage(): boolean {
  const entry = performance.getEntriesByType("navigation")[0];
  return Boolean(entry && URL.canParse(entry.name) && new URL(entry.name).pathname !== window.location.pathname);
}
