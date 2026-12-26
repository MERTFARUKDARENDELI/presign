import "server-only";
import { AppError } from "@/lib/api/errors";
import { logger } from "@/lib/api/logger";
import { recordMetric } from "@/lib/api/metrics";
import { getRpcProviders, type RpcProvider } from "./config";

/**
 * JSON-RPC client with timeout, bounded exponential backoff and
 * capability-aware fallback. DAS methods never fall back to a provider that
 * cannot serve them; callers get an explicit error and must report the data
 * as unavailable instead of assuming "safe".
 */

export const DAS_METHODS = new Set(["getAsset", "getAssetBatch", "getAssetsByOwner", "searchAssets"]);

/**
 * Methods whose parameters carry a transaction nobody has sent yet. Such a transaction is confidential until it is on
 * chain, so when the configured provider fails it never falls back to the shared public endpoint (audit 2026-12-25,
 * AUD-02): the simulation is reported as unavailable instead. An operator's own SOLANA_FALLBACK_RPC_URL still serves
 * it, and so does the public endpoint when it is the only provider (a development setup without a Helius key).
 * sendTransaction is not listed: broadcasting publishes the transaction anyway.
 */
export const PAYLOAD_METHODS: ReadonlySet<string> = new Set(["simulateTransaction", "simulateBundle", "getFeeForMessage"]);

export interface RpcCallOptions {
  timeoutMs?: number;
  /** Retries per provider for transient failures (total attempts = retries + 1). */
  retries?: number;
}

export interface RpcCallResult<T> {
  result: T;
  source: RpcProvider["source"];
  fallbackUsed: boolean;
}

export class RpcRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly rpcCode?: number,
    /** This provider cannot serve the request (rejected key, plan, routing); the next provider may. Not retried on the same provider. */
    readonly providerSpecific = false,
    /**
     * What the failure says about the provider, for its circuit breaker: "down" (network failure, rejected key or plan:
     * no request causes these), "slow" (timeout, HTTP 5xx, malformed answer: a heavy request can cause these, so they
     * count only on cheap methods), "answered" (a rate limit or a JSON-RPC error: the provider is up), "none".
     */
    readonly health: "down" | "slow" | "answered" | "none" = "none",
  ) {
    super(message);
    this.name = "RpcRequestError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * At most this many requests in flight per provider in one server instance
 * (CLAUDE.md rule 2: Helius answers 429 beyond it). Every RPC call goes through
 * here, so callers that fan out (recipient history, multisig history, token
 * scans, several users at once) queue instead of each needing a limit of its
 * own. A request's timeout starts when it is sent, not while it waits; a retry
 * waits out its back-off without holding a slot.
 */
export const RPC_CONCURRENCY = 4;
/** Requests that may wait for a slot per provider; beyond that the call fails (retryable) instead of queueing without end. */
export const RPC_QUEUE_LIMIT = 500;

interface Slots {
  active: number;
  waiting: Array<() => void>;
}
const slots = new Map<RpcProvider["name"], Slots>();

/** Runs `task` in one of the provider's slots. A freed slot passes straight to the next waiter, so the count never goes above the limit. */
async function inSlot<T>(provider: RpcProvider["name"], task: () => Promise<T>): Promise<T> {
  let s = slots.get(provider);
  if (!s) slots.set(provider, (s = { active: 0, waiting: [] }));
  if (s.active < RPC_CONCURRENCY) s.active++;
  else {
    if (s.waiting.length >= RPC_QUEUE_LIMIT) throw new RpcRequestError("RPC queue full", true);
    await new Promise<void>((resolve) => s.waiting.push(resolve));
  }
  try {
    return await task();
  } finally {
    const next = s.waiting.shift();
    if (next) next();
    else s.active--;
  }
}

/** Requests in flight and waiting, per provider (tests and diagnostics). */
export function rpcSlotUsage(): Record<string, { active: number; waiting: number }> {
  return Object.fromEntries([...slots].map(([name, s]) => [name, { active: s.active, waiting: s.waiting.length }]));
}

/**
 * Circuit breaker per provider and server instance (plan A3-11). After RPC_FAILURES_TO_OPEN failures in a row that say
 * the provider is down, it is skipped for RPC_OPEN_MS. Those failures are a network failure or a rejected key or plan,
 * on any method, and a timeout, HTTP 5xx or malformed answer only on BREAKER_CHEAP_METHODS, which take no
 * caller-chosen parameters. A heavy query a caller can steer (large accounts, simulation, history) must not let anyone
 * switch a provider off for everyone (commit security review 2026-12-01). While open, the provider is skipped:
 * calls go straight to the next provider, or fail at once when none is left, instead of each spending its timeout and
 * retries on a provider that is down. Then one call is let through as a probe: an answer closes the circuit, another
 * transport failure opens it again. Any answer from the provider (a rate limit, a rejected request, a missing method)
 * means it is up and does not count. Failing fast changes nothing about results: data that could not be read is still
 * reported as unavailable, never as safe.
 */
/**
 * Methods no caller can make slow: they take no caller-chosen parameters (at most a commitment level), so a timeout or
 * 5xx on them means the provider is struggling, not the request. Every analysis asks for a blockhash, so a real outage
 * still opens the circuit. Methods with caller-chosen parameters are left out, even ones that are usually cheap:
 * getSignatureStatuses with searchTransactionHistory searches the ledger, and an account or message can be heavy
 * (commit security reviews, 2026-12-01).
 */
export const BREAKER_CHEAP_METHODS: ReadonlySet<string> = new Set(["getLatestBlockhash", "getSlot", "getBlockHeight", "getEpochInfo", "getHealth", "getVersion"]);
export const RPC_FAILURES_TO_OPEN = 5;
export const RPC_OPEN_MS = 30_000;

interface Circuit {
  failures: number;
  openUntil: number;
  probing: boolean;
}
const circuits = new Map<RpcProvider["name"], Circuit>();
const circuitOf = (name: RpcProvider["name"]) => {
  let c = circuits.get(name);
  if (!c) circuits.set(name, (c = { failures: 0, openUntil: 0, probing: false }));
  return c;
};

/** Whether a call may use the provider now; after the open period, only one probe at a time. */
function admitted(name: RpcProvider["name"], now: number): boolean {
  const c = circuitOf(name);
  if (c.openUntil === 0) return true;
  if (now < c.openUntil || c.probing) return false;
  c.probing = true;
  return true;
}

function providerAnswered(name: RpcProvider["name"]) {
  circuits.set(name, { failures: 0, openUntil: 0, probing: false });
}

function providerFailed(name: RpcProvider["name"], now: number) {
  const c = circuitOf(name);
  c.failures++;
  if (c.probing || c.failures >= RPC_FAILURES_TO_OPEN) {
    if (c.openUntil === 0 || c.probing) {
      logger.warn("rpc.circuit_open", { provider: name, failures: c.failures });
      recordMetric("rpc.circuit_opened", 1, { provider: name });
    }
    c.openUntil = now + RPC_OPEN_MS;
  }
  c.probing = false;
}

/** Providers whose circuit is open in this instance (for /api/health; names only). */
export function openRpcCircuits(now: number = Date.now()): string[] {
  return [...circuits].filter(([, c]) => c.openUntil !== 0 && (now < c.openUntil || c.probing)).map(([name]) => name);
}

export function resetRpcCircuits(): void {
  circuits.clear();
}

let requestId = 0;

async function callProvider<T>(
  provider: RpcProvider,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(provider.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new RpcRequestError(timedOut ? "RPC request timed out" : "RPC network error", true, undefined, false, timedOut ? "slow" : "down");
  }

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    // Any other HTTP rejection is about this provider, not the request: 401/403 for an invalid, expired or revoked
    // key, 402/404/405 for a plan or URL problem. A request with bad params comes back as a JSON-RPC error instead.
    // A rate limit (429) means the provider is up: it does not count toward the breaker.
    throw new RpcRequestError(`RPC HTTP ${response.status}`, retryable, undefined, !retryable, response.status === 429 ? "answered" : retryable ? "slow" : "down");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new RpcRequestError("RPC returned malformed JSON", true, undefined, false, "slow");
  }

  if (!body || typeof body !== "object") {
    throw new RpcRequestError("RPC returned malformed response", true, undefined, false, "slow");
  }
  const obj = body as { result?: unknown; error?: { code?: number; message?: string } };
  if (obj.error) {
    const code = typeof obj.error.code === "number" ? obj.error.code : undefined;
    // -32005 node behind / -32004 block not available / -32016 min context slot not reached / -32603 internal are transient.
    const retryable = code === -32005 || code === -32004 || code === -32016 || code === -32603 || code === 429;
    // -32601 method not found: this provider (or its plan) lacks the method; another provider may have it (audit SOL-014).
    throw new RpcRequestError(`RPC error ${code ?? "?"}: ${String(obj.error.message ?? "").slice(0, 200)}`, retryable, code, code === -32601, "answered");
  }
  if (!("result" in obj)) {
    throw new RpcRequestError("RPC response missing result", true, undefined, false, "slow");
  }
  return obj.result as T;
}

export async function rpcCall<T>(
  method: string,
  params: unknown,
  options: RpcCallOptions = {},
): Promise<RpcCallResult<T>> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retries = Math.min(options.retries ?? 2, 4);
  const needsDas = DAS_METHODS.has(method);

  const configured = getRpcProviders().filter((p) => !needsDas || p.supportsDas);
  const providers = PAYLOAD_METHODS.has(method) && configured.length > 1 ? configured.filter((p) => !p.sharedPublicEndpoint) : configured;
  if (providers.length === 0) {
    throw new AppError(
      "NOT_CONFIGURED",
      needsDas
        ? "Enhanced asset data (Helius DAS) is not available: HELIUS_API_KEY is not configured."
        : "No Solana RPC provider is configured.",
    );
  }

  let lastError: RpcRequestError | null = null;
  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index];
    for (let attempt = 0; attempt <= retries; attempt++) {
      // A provider that is down is skipped without spending this call's timeout and retries on it.
      if (!admitted(provider.name, Date.now())) {
        lastError = new RpcRequestError("RPC provider circuit open", true);
        break;
      }
      try {
        const result = await inSlot(provider.name, () => callProvider<T>(provider, method, params, timeoutMs));
        providerAnswered(provider.name);
        if (index > 0) {
          logger.warn("rpc.fallback_used", { method, provider: provider.name });
        }
        return { result, source: provider.source, fallbackUsed: index > 0 };
      } catch (error) {
        lastError = error instanceof RpcRequestError ? error : new RpcRequestError("RPC failure", true);
        if (lastError.health === "down" || (lastError.health === "slow" && BREAKER_CHEAP_METHODS.has(method))) providerFailed(provider.name, Date.now());
        else if (lastError.health === "answered") providerAnswered(provider.name);
        // A slow heavy request or a full local queue says nothing about the provider: a probe is released, not counted.
        else circuitOf(provider.name).probing = false;
        if (lastError.providerSpecific) break;
        if (!lastError.retryable) {
          // Deterministic error (bad params, not found): another provider will answer the same.
          throw new AppError("RPC_ERROR", "The Solana RPC rejected the request.", {
            method,
            rpcCode: lastError.rpcCode,
          });
        }
        // A rate limit needs a real pause; other transient errors retry quickly.
        const rateLimited = lastError.rpcCode === 429 || /HTTP 429/.test(lastError.message);
        if (attempt < retries) await sleep(rateLimited ? Math.min(1_000 * (attempt + 1), 3_000) : Math.min(200 * 2 ** attempt, 2_000));
      }
    }
    // A provider skipped by its open circuit was not asked: nothing new to log or count.
    if (lastError?.message !== "RPC provider circuit open") {
      logger.warn("rpc.provider_failed", { method, provider: provider.name, reason: lastError?.message });
      recordMetric("rpc.provider_failed", 1, { provider: provider.name });
    }
  }

  throw new AppError("RPC_ERROR", "Solana RPC providers are currently unavailable.", { method });
}
