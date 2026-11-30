import { RiskBadge } from "@/components/security/badges";
import { decisionOverview } from "@/lib/presign/decision-overview";
import type { SigningDecision } from "@/lib/presign/types";

function youGet(d: SigningDecision): string {
  if (!d.primaryActionLabel) return "Cancel only. No “sign anyway” for a request Presign cannot verify.";
  if (d.requiredConfirmation === "EXPLICIT_OVERRIDE") return `“${d.primaryActionLabel}”, then one explicit confirmation. Cancel is the focused default.`;
  return `“${d.primaryActionLabel}”, or Cancel.`;
}

const RECOMMENDATION: Record<SigningDecision["recommendedAction"], string> = {
  SIGN: "Sign",
  REVIEW: "Read, then sign",
  CAUTION: "Proceed with caution",
  DO_NOT_SIGN: "Do not sign",
  CANNOT_VERIFY: "Unable to verify",
};

/** "How it works": per risk level, what the automated gate does and what a person is offered (lib/presign/decision-overview.ts). */
export function DecisionTable() {
  const rows = decisionOverview();
  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-800">
      <div className="hidden grid-cols-[minmax(0,13rem)_minmax(0,12rem)_minmax(0,10rem)_minmax(0,1fr)] gap-4 border-b border-zinc-800 bg-zinc-900/70 px-4 py-2.5 text-xs font-medium text-zinc-400 md:grid">
        <span>Risk found</span>
        <span>Bots and agents (gate)</span>
        <span>Presign recommends</span>
        <span>You can choose</span>
      </div>
      <ul className="divide-y divide-zinc-800">
        {rows.map((r) => (
          <li key={r.key} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,13rem)_minmax(0,12rem)_minmax(0,10rem)_minmax(0,1fr)] md:items-center md:gap-4">
            <span>{r.level ? <RiskBadge level={r.level} /> : <span className="font-medium text-zinc-200">{r.label}</span>}</span>
            <span className="flex items-baseline gap-2 md:block">
              <span className="text-xs text-zinc-500 md:hidden">Bots and agents:</span>
              {r.gate ? (
                <code className={r.gate === "block" ? "font-mono text-xs text-red-300" : r.gate === "require_human_review" ? "font-mono text-xs text-amber-200" : "font-mono text-xs text-zinc-300"}>{r.gate}</code>
              ) : (
                <span className="text-zinc-400">Follows the risk found</span>
              )}
            </span>
            <span className="flex items-baseline gap-2 md:block">
              <span className="text-xs text-zinc-500 md:hidden">Presign recommends:</span>
              <span className="text-zinc-300">{RECOMMENDATION[r.decision.recommendedAction]}</span>
            </span>
            <span className="flex items-baseline gap-2 md:block">
              <span className="shrink-0 text-xs text-zinc-500 md:hidden">You:</span>
              <span className="text-zinc-300">{youGet(r.decision)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
