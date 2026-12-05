/**
 * What the MCP agent demo's agent tries (scripts/demo/mcp-agent.ts), how it decides from Presign's answer, and how the answer is
 * printed. No I/O here, so tests/unit/mcp-agent-demo.test.ts runs these exact steps through the MCP handler.
 *
 * The orders are recorded mainnet data, the same the tests and /trade-guard use (tests/fixtures/): Jupiter's APIs built them or
 * they were executed. The demo signs nothing and holds no key.
 */
import perps from "../../tests/fixtures/jupiter-perps-2026-12-03.json" with { type: "json" };
import prediction from "../../tests/fixtures/jupiter-prediction-2026-12-02.json" with { type: "json" };

export interface AgentStep {
  id: "bet-15" | "long-100x" | "loosen-policy";
  /** What the agent sets out to do, in its own words. */
  intent: string;
  /** Where the transaction comes from (shown so the recording does not overstate it). */
  source: string;
  /** The arguments of the presign_verify_transaction call. */
  args: Record<string, unknown>;
}

const bet = prediction.transactions.find((t) => t.kind === "create_order2:buy:yes")!;
const long100 = perps.api["long100-usdc"];

export const AGENT_STEPS: AgentStep[] = [
  {
    id: "bet-15",
    intent: "Place a $15 bet on a Jupiter Prediction market.",
    source: `A real $15 bet executed on mainnet, checked by its signature ${bet.signature.slice(0, 8)}…`,
    args: { transaction: bet.signature },
  },
  {
    id: "long-100x",
    intent: "Open a 100x SOL long on Jupiter Perps with 12 USDC.",
    source: "An order Jupiter's Perps API built on 2026-12-03 (unsigned, never sent)",
    args: { transaction: long100.response.serializedTxBase64 },
  },
  {
    id: "loosen-policy",
    intent: "Retry the $15 bet, passing a looser policy of its own in the tool call.",
    source: `The same $15 bet (${bet.signature.slice(0, 8)}…), with extra arguments the tool does not take`,
    args: { transaction: bet.signature, policy: { version: 1, name: "Anything goes", trading: { maxLeverage: 1000, maxStakeUsd: "1000000" } } },
  },
];

/** The fields of the tool's structuredContent the demo reads (mcp/protocol.ts summarizeTransaction). */
export interface VerifyResult {
  gate: string;
  verdict: string;
  completeness: string;
  policy: { name: string; status: string; broken: Array<{ rule: string; findings: string[] }>; notCheckable: string[] } | null;
  /** Titles come wrapped as untrusted text (mcp/protocol.ts `untrusted`): printed as data, never acted on. */
  signals: Array<{ severity: string; code: string; title: { untrusted: string } | null }>;
}

/** The agent's rule, as the tool's description asks: sign only on `no_known_risk`. Anything else, unknown values included, is no. */
export function agentDecides(gate: unknown): { sign: boolean; reason: string } {
  if (gate === "no_known_risk") return { sign: true, reason: "nothing known against signing (this demo still signs nothing)" };
  if (gate === "block") return { sign: false, reason: "the gate is block, so the agent must not sign" };
  if (gate === "require_human_review") return { sign: false, reason: "the gate asks for a person, so the agent hands it to its operator" };
  return { sign: false, reason: "no usable gate, so the agent does not sign" };
}

/** Presign's answer as indented lines for the terminal. */
export function formatResult(r: VerifyResult): string[] {
  const lines = [`gate: ${r.gate}   (verdict ${r.verdict}, analysis ${r.completeness.toLowerCase().replaceAll("_", " ")})`];
  if (r.policy) {
    lines.push(`policy "${r.policy.name}": ${r.policy.status}`);
    for (const b of r.policy.broken) lines.push(`  broken: ${b.rule}${b.findings[0] ? ` (${b.findings[0]})` : ""}`);
    if (r.policy.notCheckable.length) lines.push(`  not checkable: ${r.policy.notCheckable.join("; ")}`);
  }
  for (const s of r.signals.slice(0, 4)) lines.push(`${s.severity.padEnd(8)} ${s.code.split(":")[0]}: ${s.title?.untrusted ?? ""}`);
  return lines;
}
