import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { ZodError } from "zod";
import { flushAlerts } from "./alerts";
import { AppError, isAppError } from "./errors";
import { outcomeOf, recordMetric } from "./metrics";
import { logger } from "./logger";
import { checkRateLimitShared, clientKey } from "./rate-limit";
import { fail } from "./response";

export interface RouteOptions {
  name: string;
  /** Requests per window per client. */
  limit: number;
  windowMs: number;
  /**
   * A cap for all clients together, shared by every route with the same `name`: per-client limits alone let many
   * clients run up the provider bill (audit 2026-10-18, OPS-001). It is counted before the handler runs, so use it only
   * where every accepted request reaches the provider (ai-diagnose). Routes that validate a request first take their cap
   * with `takeGlobalCap` right before the provider call instead (security review 2026-11-30): counted here, requests
   * that would be refused anyway could use the cap up for everyone.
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

const GLOBAL_CAP_MESSAGE = "This service's daily capacity is used up. Please retry later.";

/**
 * Counts one use of a global cap and refuses (RATE_LIMITED, 429 with Retry-After through `withApi`) once it is used up.
 * Call it where a request is about to reach the paid provider — after the route's validation, origin and token checks —
 * so that requests refused anyway never count (security review 2026-11-30 of the OPS-001 fix).
 */
export async function takeGlobalCap(cap: { name: string; limit: number; windowMs: number }): Promise<void> {
  const g = await checkRateLimitShared(`global:${cap.name}`, cap.limit, cap.windowMs);
  if (!g.allowed) {
    logger.warn("api.global_cap", { cap: cap.name });
    throw new AppError("RATE_LIMITED", GLOBAL_CAP_MESSAGE, { retryAfterSeconds: g.retryAfterSeconds });
  }
}

/** A Retry-After header for a RATE_LIMITED error that says when to retry. */
function retryAfterHeader(error: AppError): HeadersInit | undefined {
  const seconds = error.details?.retryAfterSeconds;
  return error.code === "RATE_LIMITED" && typeof seconds === "number" ? { "Retry-After": String(seconds) } : undefined;
}

/**
 * Wraps a route handler with rate limiting, validation-error mapping and
 * safe error responses (internal details stay in server logs).
 */
export function withApi(
  options: RouteOptions,
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const handle = async (request: Request): Promise<Response> => {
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
        return fail("RATE_LIMITED", GLOBAL_CAP_MESSAGE, 429, undefined, { "Retry-After": String(g.retryAfterSeconds) });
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
        return fail(error.code, error.message, error.status, error.details, retryAfterHeader(error));
      }
      logger.error("api.unhandled_error", { route: options.name, error });
      // A serverless function may stop once it has answered: let a queued alert leave first.
      await flushAlerts();
      return fail("UNKNOWN_ERROR", "An unexpected error occurred.", 500);
    }
  };
  // Every route's latency and outcome (plan A3-13), except health checks, which uptime monitors call all the time.
  if (options.name === "health") return handle;
  return async (request: Request) => {
    const startedAt = performance.now();
    const response = await handle(request);
    const tags = { route: options.name, outcome: outcomeOf(response.status) };
    recordMetric("api.requests", 1, tags);
    recordMetric("api.duration_ms", performance.now() - startedAt, tags);
    return response;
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
