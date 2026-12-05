import type { RiskVerdict } from "@/lib/security/risk";
import type { AnalysisStatus } from "@/lib/security/types";

/**
 * Deterministic pre-sign gate for automated signers (AI agents, bots,
 * backends). It maps a verdict to an action with no judgment involved, so an
 * LLM cannot argue its way past it. Missing data never maps to "no_known_risk".
 */

export type Gate = "block" | "require_human_review" | "no_known_risk";

/**
 * LOW signals an automated signer must not act on alone: an unverified program or a trading venue whose orders are
 * not decoded or whose program is not verified, an order price limit no market price could be compared with, SOL paid
 * into new accounts,
 * authority or configuration that moves (even within the multisig or to its own guard), actions scheduled to run
 * later, upgraded program code, hidden amounts, a failed simulation. LOW tells a human "read this"; for a machine
 * it means "a human decides". Codes match by prefix (rules suffix them with an index, mint or address).
 */
export const LOW_SIGNALS_NEEDING_REVIEW = [
  "TX_UNKNOWN_PROGRAM",
  "TRADE_VENUE_NOT_DECODED",
  "TRADE_VENUE_UNVERIFIED",
  "PHOENIX_PRICE_LIMIT_UNVERIFIED",
  "TX_RENT_DEPOSIT",
  "TX_TOKEN_APPROVAL_CONSUMED",
  "TX_CLOSE_RENT_TO_FEE_PAYER",
  "TX_SIMULATION_FAILED",
  "TX_TOKEN2022_CONFIDENTIAL",
  "GUARD_SCHEDULED",
  "GUARD_CONFIG_CHANGE",
  "MS_AUTHORITY_INTERNAL",
  "MS_AUTHORITY_TO_GUARD",
  "MS_THRESHOLD_CHANGE",
  "MS_TIME_LOCK_CHANGE",
  "MS_SPENDING_LIMIT_ADDED",
  "MS_CONFIG_MINOR",
  "MS_CONFIG_AUTHORITY_REMOVED",
  "MS_SPENDING_LIMIT_USE",
  "UPGRADE_MATCHES_VERIFIED_BUILD",
] as const;

export function needsHumanReview(code: string): boolean {
  return LOW_SIGNALS_NEEDING_REVIEW.some((c) => code === c || code.startsWith(`${c}:`));
}

/**
 * `signals` (optional, for verdicts that come with them): a LOW + COMPLETE verdict whose signals include one of
 * LOW_SIGNALS_NEEDING_REVIEW is `require_human_review`, not `no_known_risk`.
 */
export function gateFor(level: RiskVerdict, status: AnalysisStatus, signals: ReadonlyArray<{ code: string }> = []): Gate {
  if (level === "CRITICAL" || level === "HIGH") return "block";
  if (level === "MEDIUM" || level === "UNKNOWN" || status !== "COMPLETE") return "require_human_review";
  if (signals.some((s) => needsHumanReview(s.code))) return "require_human_review";
  return "no_known_risk";
}

export const GATE_MEANING: Record<Gate, string> = {
  block: "Do not sign. At least one high or critical risk signal was found.",
  require_human_review: "Do not sign automatically. A human must review the signals: a medium signal, a low signal that an automated signer must not act on alone (unverified program, rent paid into new accounts, authority or configuration that moves, a scheduled or upgraded action), or an incomplete analysis.",
  no_known_risk: "Only informational low-severity signals or none, with every check complete. Read any low signal before signing; this is not a guarantee of safety.",
};
