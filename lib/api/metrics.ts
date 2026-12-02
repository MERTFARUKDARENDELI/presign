import { metric } from "@vercel/functions";

/**
 * Operational metrics (plan A3-13; docs/ops/observability.md), through Vercel Custom Metrics. `metric()` does nothing
 * outside a Vercel Function (development, tests, Watchtower on Railway) and never throws here.
 *
 * Tags are bounded and never identify a person or a request: a route name, an outcome, an analysis status, a risk
 * level, a provider name. Never a wallet address, a payload, a URL, a request id or an error message.
 *
 * Names:
 * - `api.requests` (count), `api.duration_ms`: tags `route`, `outcome` (ok, client_error, rate_limited, server_error).
 * - `analysis.completed` (count), `analysis.duration_ms`: tags `kind` (transaction, multisig, presign), `status`
 *   (COMPLETE, PARTIAL, INSUFFICIENT_DATA, UNAVAILABLE), `risk` (SAFE…CRITICAL, UNKNOWN).
 * - `rpc.provider_failed`, `rpc.circuit_opened` (counts): tag `provider` (helius, fallback).
 */
export type MetricTags = Record<string, string>;

const TAG_VALUE = /^[A-Za-z0-9_.-]{1,40}$/;

export function recordMetric(name: string, value: number, tags: MetricTags = {}): void {
  if (!Number.isFinite(value)) return;
  // A tag value outside the bounded form (an address-like or free-text value) is dropped, never sent.
  const safe: MetricTags = {};
  for (const [k, v] of Object.entries(tags)) if (typeof v === "string" && TAG_VALUE.test(v) && v.length <= 40 && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) safe[k] = v;
  try {
    metric(name, value, safe);
  } catch {
    // Metrics must never break a request.
  }
}

/**
 * One finished analysis: how complete it was and what it concluded (the PARTIAL rate and analysis latency SLOs).
 * `risk` is null for results that carry no verdict (a multisig's or a guard's setup overview): nothing is recorded.
 */
export function recordAnalysis(kind: "transaction" | "multisig" | "presign", startedAt: number, risk: { level: string; status: string } | null | undefined): void {
  if (!risk) return;
  const tags = { kind, status: risk.status, risk: risk.level };
  recordMetric("analysis.completed", 1, tags);
  recordMetric("analysis.duration_ms", performance.now() - startedAt, tags);
}

/** The outcome class of an HTTP status, for `api.requests`. */
export function outcomeOf(status: number): "ok" | "client_error" | "rate_limited" | "server_error" {
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  if (status >= 400) return "client_error";
  return "ok";
}
