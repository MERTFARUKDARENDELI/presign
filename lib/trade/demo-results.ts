import type { Gate } from "@/lib/agent/gate";
import type { RiskVerdict } from "@/lib/security/risk";
import type { AnalysisStatus } from "@/lib/security/types";
import results from "./demo-results.json";

/** One verdict as the engine gave it: level, completeness, the automated gate and the signals. */
export interface DemoVerdict {
  level: RiskVerdict;
  status: AnalysisStatus;
  gate: Gate;
  signals: Array<{ code: string; severity: string; title: string }>;
}

/** A Trade Guard demo scenario as the /trade-guard page shows it. */
export interface DemoScenarioView {
  id: string;
  title: string;
  story: string;
  source: string;
  /** A mainnet signature the reader can analyze live in /transaction; null for an unsigned order. */
  signature: string | null;
  /** The operator's policy in words, for the agent scenario. */
  policy: string | null;
  /** What the engine said before Trade Guard, recorded on an older commit. */
  before: DemoVerdict & { engine: string; note: string | null };
  /** The risk rules alone, when a policy is applied too. */
  withoutPolicy: DemoVerdict | null;
  after: DemoVerdict;
}

/**
 * Generated from scripts/demo/trade-guard-scenarios.ts (toDemoView) by tests/unit/trade-guard-results.test.ts, which fails
 * when this file and the engine disagree. Never edit the JSON by hand.
 */
export const TRADE_GUARD_DEMO = results as DemoScenarioView[];
