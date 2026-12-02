import { gateFor, type Gate } from "@/lib/agent/gate";
import type { RiskVerdict } from "@/lib/security/risk";
import { deriveDecision } from "./decision";
import type { SigningDecision } from "./types";

export interface DecisionOverviewRow {
  key: string;
  level: RiskVerdict | null;
  label?: string;
  /** null: the gate follows whatever the findings give (a request can be unreadable and still carry a HIGH signal). */
  gate: Gate | null;
  decision: SigningDecision;
}

const LEVELS: RiskVerdict[] = ["SAFE", "LOW", "MEDIUM", "HIGH", "CRITICAL", "UNKNOWN"];

/**
 * The two decision layers for the homepage's "How it works" table, computed with the engine's own
 * functions (gateFor, deriveDecision) for a completed analysis of each level, an incomplete LOW
 * one, and a request that cannot be verified. Nothing is typed by hand, so the page cannot drift
 * from what the review actually offers.
 */
export function decisionOverview(): DecisionOverviewRow[] {
  const rows: DecisionOverviewRow[] = LEVELS.map((level) => {
    const gate = gateFor(level, "COMPLETE");
    return { key: level, level, gate, decision: deriveDecision({ level, score: null, status: "COMPLETE" }, gate, []) };
  });
  const incompleteGate = gateFor("LOW", "PARTIAL");
  rows.push({ key: "incomplete", level: null, label: "Low, but some checks could not run", gate: incompleteGate, decision: deriveDecision({ level: "LOW", score: null, status: "PARTIAL" }, incompleteGate, []) });
  const unverifiable = deriveDecision({ level: "UNKNOWN", score: null, status: "UNAVAILABLE" }, gateFor("UNKNOWN", "UNAVAILABLE"), [{ code: "UNVERIFIABLE_EXAMPLE", kind: "UNVERIFIABLE", message: "" }]);
  rows.push({ key: "unverifiable", level: null, label: "Cannot be verified", gate: null, decision: unverifiable });
  return rows;
}
