import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { ZodError } from "zod";
import { flushAlerts } from "./alerts";
import { AppError, isAppError } from "./errors";
import { logger } from "./logger";
import { checkRateLimitShared, clientKey } from "./rate-limit";
import { fail } from "./response";

export interface RouteOptions {
  name: string;
  /** Requests per window per client. */
  limit: number;
  windowMs: number;
  /**
   * A cap for all clients together, shared by every route with the same `name` (e.g. every AI route): per-client limits
   * alone let many clients run up the provider bill (audit 2026-10-18, OPS-001).
   */
  global?: { name: string; limit: number; windowMs: number };
}

/**
 * The operator's own services (Watchtower) present PRESIGN_SERVICE_TOKEN and get a separate budget of
 * SERVICE_LIMIT_FACTOR times a route's limit, so polling ten multisigs does not run into the per-IP limit the public
 * shares (audit 2026-10-18, OPS-004). A token shorter than 32 characters is ignored. It grants a budget, nothing else.
 */
export const SERVICE_LIMIT_FACTOR = 10;
export function isServiceRequest(request: Request): boolean {
  const configured = process.env.PRESIGN_SERVICE_TOKEN;
  const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!configured || configured.length < 32 || !given) return false;
  const a = createHash("sha256").update(configured).digest();
  const b = createHash("sha256").update(given).digest();
  return timingSafeEqual(a, b);
}

/** Daily cap on AI provider calls across all clients; PRESIGN_AI_DAILY_LIMIT overrides it. */
export function aiDailyCap(): { name: string; limit: number; windowMs: number } {
  const n = Number(process.env.PRESIGN_AI_DAILY_LIMIT);
  return { name: "ai", limit: Number.isInteger(n) && n > 0 ? n : 2_000, windowMs: 86_400_000 };
}

/**
 * Wraps a route handler with rate limiting, validation-error mapping and
 * safe error responses (internal details stay in server logs).
 */
export function withApi(
  options: RouteOptions,
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    const service = isServiceRequest(request);
    const rl = await checkRateLimitShared(`${options.name}:${service ? "service" : clientKey(request)}`, service ? options.limit * SERVICE_LIMIT_FACTOR : options.limit, options.windowMs);
    if (!rl.allowed) {
      logger.warn("api.rate_limited", { route: options.name });
      return fail("RATE_LIMITED", "Too many requests. Please retry shortly.", 429, undefined, {
        "Retry-After": String(rl.retryAfterSeconds),
      });
    }
    if (options.global) {
      const g = await checkRateLimitShared(`global:${options.global.name}`, options.global.limit, options.global.windowMs);
      if (!g.allowed) {
        logger.warn("api.global_cap", { route: options.name, cap: options.global.name });
        return fail("RATE_LIMITED", "This service's daily capacity is used up. Please retry later.", 429, undefined, { "Retry-After": String(g.retryAfterSeconds) });
      }
    }

    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof ZodError) {
        return fail("INVALID_INPUT", "Request validation failed.", 400, {
          issues: error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message })),
        });
      }
      if (isAppError(error)) {
        if (error.status >= 500) {
          logger.warn("api.upstream_error", { route: options.name, code: error.code, error });
          await flushAlerts();
        }
        return fail(error.code, error.message, error.status, error.details);
      }
      logger.error("api.unhandled_error", { route: options.name, error });
      // A serverless function may stop once it has answered: let a queued alert leave first.
      await flushAlerts();
      return fail("UNKNOWN_ERROR", "An unexpected error occurred.", 500);
    }
  };
}

/**
 * Reads at most maxBytes of the body: a declared Content-Length above the limit
 * is refused before anything is read, and a body without one (or lying about
 * it) is cut off as soon as it passes the limit, never buffered whole.
 */
export async function readJsonBody(request: Request, maxBytes = 256_000): Promise<unknown> {
  const tooLarge = () => new AppError("INVALID_INPUT", "Request body is too large.");
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  let text = "";
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("INVALID_INPUT", "Request body must be valid JSON.");
  }
}
