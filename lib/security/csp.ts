/**
 * Content Security Policy for every page. Presign's own origin is what the
 * browser extension trusts to approve a signing request, so script injection
 * there must be blocked, not only framing.
 *
 * Scripts run only with this response's nonce ('strict-dynamic' lets them load
 * their own chunks); Next.js puts the nonce on its scripts during dynamic
 * rendering (proxy.ts sets it, app/layout.tsx renders per request). No inline
 * script without it, no eval outside development. Styles may be inline (UI
 * components set style attributes; a nonce would disable that, and styles
 * cannot run code). The only other hosts are the public Solana RPC endpoints
 * the wallet adapter uses for cluster detection, and the local websocket of the
 * Android Mobile Wallet Adapter.
 *
 * `ownRpc` is for PRIVATE_PATH alone, where the person connects an RPC provider of their own: any https host, or a node on
 * this computer. That page narrows it to the one provider before it takes a transaction (lib/client/private-lock.ts).
 *
 * `onlyOwnServer` is for a self-hosted Presign that connects to its own RPC only (PRESIGN_ONLY_RPC_URL): its pages may
 * not reach Solana's public endpoints either. The wallet adapter reads the cluster from their name, without a request.
 */
export const PRIVATE_PATH = "/private";

export function buildCsp(nonce: string, isDev: boolean, ownRpc = false, onlyOwnServer = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${onlyOwnServer ? "" : " https://api.mainnet.solana.com https://api.devnet.solana.com wss://api.mainnet.solana.com wss://api.devnet.solana.com"} ws://localhost:*` + (ownRpc ? " https: http://localhost:* http://127.0.0.1:*" : ""),
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** 128 random bits, base64 — unpredictable and new for every response. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
