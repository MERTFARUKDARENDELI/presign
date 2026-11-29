import "server-only";
import { presignHost } from "@/lib/presign/tokens";
import { AppError } from "./errors";

/**
 * Request-forgery check for routes that act on the browser session's cookies (audit 2026-10-18, SEC-003).
 *
 * The cookies are SameSite=Strict, so a cross-site page never sends them. What SameSite does not cover is a page on
 * the same site but another origin (a hostile subdomain of a custom domain), and nothing stopped a "simple" form or
 * text/plain POST from being parsed as JSON. So:
 * - a request with a body must declare `application/json`: another origin cannot send that without a CORS preflight,
 *   which these routes never grant;
 * - an Origin header, when the browser sends one, must be this Presign host, and `Sec-Fetch-Site: cross-site` is refused.
 * Clients that are not browsers (curl, the MCP server) send no Origin and hold no session cookie; they are unaffected.
 */
export function assertSameOriginRequest(request: Request, opts: { body?: boolean } = {}): void {
  if (opts.body !== false) {
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new AppError("INVALID_INPUT", "Content-Type must be application/json.");
  }
  const origin = request.headers.get("origin");
  let sameHost = origin === null;
  if (origin !== null) {
    try {
      sameHost = new URL(origin).host.toLowerCase() === presignHost(request);
    } catch {
      sameHost = false;
    }
  }
  if (!sameHost || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new AppError("SECURITY_BLOCK", "This request did not come from Presign's own page.", { reason: "CROSS_ORIGIN" });
  }
}
