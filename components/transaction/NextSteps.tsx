import { ArrowDown, Bot, PenLine } from "lucide-react";
import { Notice, Panel } from "@/components/layout/Panel";
import { RiskBadge } from "@/components/security/badges";
import { deriveDecision } from "@/lib/presign/decision";
import type { TransactionAnalysis } from "@/lib/transaction/types";

const LINK = "inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-100 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-brand";

/**
 * "What to do next" after an analysis on /transaction. The recommendation is the engine's own
 * (deriveDecision on this verdict and gate, the function the pre-sign review uses), never a new
 * judgment; signing itself still goes through that review for the wallet that signs.
 */
export function NextSteps({ analysis, signAnchor, aiAnchor }: { analysis: TransactionAnalysis; signAnchor: string | null; aiAnchor: string }) {
  if (analysis.demo) return null;

  if (analysis.inputKind === "signature") {
    return (
      <Panel title="What to do next" description="This transaction already ran on chain, so there is nothing to sign.">
        <p className="text-sm text-zinc-400">Use the report to see what it did and where assets went. If something looks wrong, scan the wallet for open delegations and risky tokens.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a href="/dashboard" className={LINK}>Scan a wallet</a>
          <a href={`#${aiAnchor}`} className={LINK}><Bot className="size-4" aria-hidden /> Ask the AI to explain</a>
        </div>
      </Panel>
    );
  }

  const d = deriveDecision(analysis.risk, analysis.gate, []);
  const tone = d.recommendedAction === "DO_NOT_SIGN" ? "danger" : d.recommendedAction === "CAUTION" ? "warning" : "info";
  return (
    <Panel title="What to do next" description="Presign advises; you decide. Your wallet always asks for its own confirmation.">
      <Notice tone={tone} title={<span className="flex flex-wrap items-center gap-2"><RiskBadge level={analysis.risk.level} /> {d.headline}</span>}>
        Based on this analysis. Automated signers get the gate <code className="font-mono text-xs">{analysis.gate}</code>.
      </Notice>
      <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-sm text-zinc-300">
        <li>Read every warning above and check the evidence behind it.</li>
        <li>
          To sign anyway, use <span className="font-medium text-zinc-100">Review &amp; sign</span>: Presign reviews these exact bytes for the wallet that signs, and the wallet opens only
          after your decision.
        </li>
        <li>Unsure what a finding means? Ask the AI. It explains the findings and cannot change the verdict.</li>
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        {signAnchor && <a href={`#${signAnchor}`} className={LINK}><PenLine className="size-4" aria-hidden /> Go to Review &amp; sign <ArrowDown className="size-3.5" aria-hidden /></a>}
        <a href={`#${aiAnchor}`} className={LINK}><Bot className="size-4" aria-hidden /> Ask the AI to explain</a>
      </div>
    </Panel>
  );
}
