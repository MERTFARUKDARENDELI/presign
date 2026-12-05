import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { describeTransactionError } from "@/lib/cleanup/reclaim";
import { formatRawAmount } from "@/lib/token/amount";
import { formatTxVersion } from "@/lib/transaction/decoder";
import { explainTransaction, type TransactionExplanation } from "@/lib/transaction/explain";
import type { TransactionAnalysis } from "@/lib/transaction/types";
import { cn } from "@/lib/utils";
import { Notice, Panel } from "@/components/layout/Panel";
import { Address, DemoBadge, RiskBadge, RISK_STYLES, StatusBadge } from "@/components/security/badges";
import { RiskDetails } from "@/components/security/RiskDetails";
import { SignerBrief } from "@/components/multisig/SignerBrief";
import { PolicyReportCard } from "@/components/policy/PolicyReportCard";
import { TradeSummary } from "@/components/trade/TradeSummary";
import { summarizeTrades } from "@/lib/trade/summary";
import { InnerInstructionList, InstructionList } from "./InstructionList";
import { clusterLabel } from "@/lib/solana/cluster";
import { tradingVenueRead, undecodedTradingVenue } from "@/lib/solana/constants";

/** A titled report section. Kept under this name for the multisig and Guard reports that import it. */
export function Card({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <Panel title={title} className={className}>
      {children}
    </Panel>
  );
}

function Delta({ raw, decimals, unit }: { raw: string; decimals: number; unit: string }) {
  const negative = raw.startsWith("-");
  return (
    <span className={cn("inline-flex items-center gap-1 font-mono tabular-nums", negative ? "text-red-300" : "text-emerald-300")}>
      {negative ? <ArrowUpRight className="size-3.5" aria-label="out" /> : <ArrowDownLeft className="size-3.5" aria-label="in" />}
      {negative ? "" : "+"}
      {formatRawAmount(raw, decimals)} {unit}
    </span>
  );
}

const SECTIONS = [
  ["risk", "Risk & warnings"],
  ["what", "What happens"],
  ["assets", "Asset changes"],
  ["operations", "Decoded operations"],
  ["technical", "Technical details"],
] as const;

/**
 * The transaction analysis, in the order someone deciding whether to sign needs it: the verdict and
 * every warning with its evidence, what the transaction does, which assets move, the decoded
 * operations, then the technical details. Everything the engine returns is shown; only the raw
 * program logs start folded.
 */
export function TransactionReport({ analysis, symbols = {} }: { analysis: TransactionAnalysis; symbols?: Record<string, string> }) {
  const { decoded, effects, risk } = analysis;
  const x = explainTransaction(analysis, symbols);
  const trades = summarizeTrades(decoded.trades, analysis.orderTimeMs ?? null);
  const ids = Object.fromEntries(SECTIONS.map(([key]) => [key, `report-${key}`])) as Record<(typeof SECTIONS)[number][0], string>;

  return (
    <div className="space-y-5">
      {/* For multisig transactions the brief is the answer; the evidence list follows it. */}
      <SignerBrief analysis={analysis} />
      {analysis.policy && <PolicyReportCard report={analysis.policy} />}

      <nav aria-label="Report sections" className="sticky top-0 z-10 -mx-4 overflow-x-auto border-y border-zinc-800 bg-zinc-950/90 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
        <ul className="flex gap-1 text-sm">
          {SECTIONS.map(([key, label]) => (
            <li key={key}>
              <a href={`#${ids[key]}`} className="block whitespace-nowrap rounded-lg px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-white focus-visible:outline-2 focus-visible:outline-brand">
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <RiskSummary id={ids.risk} analysis={analysis} headline={x.headline} />

      {trades.length > 0 && (
        <Panel id="report-trades" title={`Trading order${trades.length === 1 ? "" : "s"}`} description="What each order asks the venue to do (Jupiter Perps, Jupiter Prediction).">
          <TradeSummary items={trades} />
        </Panel>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <WhatHappens id={ids.what} x={x} />
        <AssetChanges id={ids.assets} analysis={analysis} symbols={symbols} />
      </div>

      <Panel
        id={ids.operations}
        title="Decoded operations"
        description={`${decoded.instructions.length} instruction${decoded.instructions.length === 1 ? "" : "s"}, in the order the network runs them.`}
      >
        <InstructionList instructions={decoded.instructions} />
        {decoded.innerInstructions.length > 0 && (
          <div className="mt-5 border-t border-zinc-800 pt-4">
            <h4 className="text-sm font-semibold text-zinc-200">Internal program calls (CPI)</h4>
            <p className="mb-2 text-xs text-zinc-500">
              From {decoded.innerInstructionsSource === "EXECUTED" ? "the executed transaction" : "the simulation"}.
              {decoded.cpiTree && (decoded.cpiTree.heightsReported ? ` Deepest call: ${decoded.cpiTree.maxDepth} level${decoded.cpiTree.maxDepth === 1 ? "" : "s"} below its instruction.` : " Call depth not reported.")}
            </p>
            <InnerInstructionList instructions={decoded.innerInstructions} />
          </div>
        )}
      </Panel>

      <Panel id={ids.technical} title="Technical details" description="Programs, signers and the raw logs behind the findings above.">
        <h4 className="text-sm font-semibold text-zinc-200">Programs</h4>
        <ul className="mt-2 divide-y divide-zinc-800/70 text-sm">
          {decoded.programs.map((p) => (
            <li key={p.programId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="text-zinc-200">{p.name}</span>
              <span className="flex items-center gap-2">
                <Address value={p.programId} />
                <span className={cn("rounded px-1.5 py-0.5 text-xs", p.trust === "unknown" ? "bg-amber-500/15 text-amber-200" : "bg-zinc-800 text-zinc-400")}>{p.trust !== "unknown" ? p.trust : undecodedTradingVenue(p.programId) ? (tradingVenueRead(p.programId, [...decoded.instructions, ...decoded.innerInstructions]) ? "trading venue · read, not verified" : "trading venue · not decoded") : "unverified"}</span>
              </span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 grid gap-x-6 gap-y-2 border-t border-zinc-800 pt-3 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-zinc-500">Fee payer</dt>
          <dd><Address value={decoded.feePayer} /></dd>
          <dt className="text-zinc-500">Signers</dt>
          <dd className="flex flex-wrap gap-x-2">{decoded.signers.map((s) => <Address key={s} value={s} />)}</dd>
          {decoded.usesDurableNonce && (
            <>
              <dt className="text-zinc-500">Durable nonce</dt>
              <dd className="text-amber-200">Yes: this signature does not expire with the blockhash and can be held and sent later.</dd>
            </>
          )}
          {!decoded.lookupTablesResolved && (
            <>
              <dt className="text-zinc-500">Lookup tables</dt>
              <dd className="text-amber-200">Not resolved: some accounts could not be identified.</dd>
            </>
          )}
        </dl>
        {effects && effects.logs.length > 0 && (
          <details className="group mt-4 border-t border-zinc-800 pt-3">
            <summary className="cursor-pointer text-sm font-semibold text-zinc-200 hover:text-white focus-visible:outline-2 focus-visible:outline-brand">
              Program logs <span className="font-normal text-zinc-500">({effects.logs.length} lines, written by the programs themselves: untrusted)</span>
            </summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-zinc-950 p-3 text-xs whitespace-pre-wrap text-zinc-400">{effects.logs.join("\n")}{effects.logsTruncated ? "\n…" : ""}</pre>
          </details>
        )}
      </Panel>

      <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-500">
        <RiskBadge level={risk.level} /> This report presents evidence. Whether to sign is your decision.
      </p>
    </div>
  );
}

function RiskSummary({ id, analysis, headline }: { id: string; analysis: TransactionAnalysis; headline: string }) {
  const { decoded, risk } = analysis;
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cn("scroll-mt-24 rounded-2xl border bg-zinc-900/50 p-4 ring-1 sm:p-5", RISK_STYLES[risk.level].ring, risk.level === "CRITICAL" ? "border-red-500/50" : "border-zinc-800")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${id}-title`} className="text-lg font-semibold">Risk assessment</h2>
        {analysis.demo && <DemoBadge />}
      </div>
      <p className="mt-2 max-w-3xl text-base font-medium text-zinc-100">{headline}</p>
      {risk.level === "CRITICAL" && (
        <Notice tone="danger" className="mt-3" title="Critical signals detected.">
          Review the evidence carefully. The decision to sign is yours.
        </Notice>
      )}
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
        <div>
          <dt className="text-zinc-500">Input</dt>
          <dd className="text-zinc-200">{analysis.inputKind}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Format</dt>
          <dd className="text-zinc-200">{formatTxVersion(decoded.version)}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Network</dt>
          <dd className="text-zinc-200">{clusterLabel(analysis.cluster)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-zinc-500">Seen from</dt>
          <dd className="text-zinc-200">
            <Address value={analysis.perspectiveWallet} /> <span className="text-zinc-500">({analysis.perspectiveSource === "fee-payer" ? "fee payer" : "your wallet"})</span>
          </dd>
        </div>
      </dl>
      <div className="mt-4 border-t border-zinc-800 pt-4">
        <h3 className="mb-2 text-sm font-semibold text-zinc-200">Security warnings and evidence</h3>
        <RiskDetails risk={risk} compact={analysis.multisig !== null} />
      </div>
    </section>
  );
}

function ExplanationSection({ q, items }: { q: string; items: string[] }) {
  return items.length === 0 ? null : (
    <div>
      <dt className="text-sm font-medium text-zinc-300">{q}</dt>
      <dd>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-zinc-400">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </dd>
    </div>
  );
}

function WhatHappens({ id, x }: { id: string; x: TransactionExplanation }) {
  return (
    <Panel id={id} title="What happens" description="Written by Presign's deterministic explainer from the decoded transaction and the simulation.">
      <dl className="grid gap-4 [overflow-wrap:anywhere] [&>*]:min-w-0">
        <ExplanationSection q="What will happen?" items={x.whatHappens} />
        <ExplanationSection q="Which assets move, and where?" items={x.assetMovements} />
        <ExplanationSection q="Which programs run?" items={x.programs} />
        <ExplanationSection q="Which accounts change?" items={x.accountChanges} />
        <ExplanationSection q="Why is it risky?" items={x.whyRisky} />
        <ExplanationSection q="Simulation & completeness" items={[x.simulation, x.completeness]} />
      </dl>
      <p className="mt-4 text-xs text-zinc-500">{x.decisionNote}</p>
    </Panel>
  );
}

function AssetChanges({ id, analysis, symbols }: { id: string; analysis: TransactionAnalysis; symbols: Record<string, string> }) {
  const { effects } = analysis;
  const wallet = analysis.perspectiveWallet;
  const walletSol = effects?.solChanges.filter((c) => c.address === wallet) ?? [];
  const walletTokens = effects?.tokenChanges.filter((c) => c.owner === wallet) ?? [];
  const others = effects?.tokenChanges.filter((c) => c.owner !== wallet) ?? [];

  return (
    <Panel id={id} title="Asset changes" description="What leaves or reaches the wallet this report is seen from, and where assets go.">
      {!effects ? (
        <Notice tone="warning" title="Asset movements are unknown.">
          Simulation could not be performed, so asset movements are UNKNOWN. This is not a safe result.
        </Notice>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400">{effects.source === "EXECUTED" ? "On-chain result:" : effects.source === "DEMO" ? "Demo simulation:" : "Simulation:"}</span>
            {effects.success ? <span className="text-emerald-300">succeeded</span> : <span className="text-red-300">failed {describeTransactionError(effects.error) ?? effects.error}</span>}
            <StatusBadge status={analysis.effectsStatus} />
          </div>
          {effects.source === "SIMULATION" && (
            <p className="text-xs text-zinc-500">
              Simulated at slot {effects.slot ?? "?"} against the chain state of that moment. It is not a guarantee of the future execution result (balances, prices or the blockhash can change before it lands) and a successful simulation is not a safety verdict.
            </p>
          )}
          {(walletSol.length > 0 || walletTokens.length > 0) && (
            <ul className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800 px-3">
              {walletSol.map((c) => (
                <li key={c.address} className="flex justify-between gap-2 py-2"><span className="text-zinc-400">SOL (incl. fee)</span><Delta raw={c.deltaLamports} decimals={9} unit="SOL" /></li>
              ))}
              {walletTokens.map((c) => (
                <li key={c.tokenAccount} className="flex justify-between gap-2 py-2">
                  <span className="text-zinc-400">{symbols[c.mint] ?? <Address value={c.mint} />}</span>
                  <Delta raw={c.deltaRaw} decimals={c.decimals} unit={symbols[c.mint] ?? ""} />
                </li>
              ))}
            </ul>
          )}
          {walletSol.length === 0 && walletTokens.length === 0 && effects.success && <p className="text-zinc-500">No balance change for your wallet besides possible fees.</p>}
          {others.length > 0 && (
            <div className="border-t border-zinc-800 pt-3">
              <h4 className="mb-1 text-sm font-medium text-zinc-300">Where assets go</h4>
              <ul className="space-y-1">
                {others.map((c) => (
                  <li key={c.tokenAccount} className="flex flex-wrap justify-between gap-2 text-xs">
                    <span>owner <Address value={c.owner} n={6} /> <span className="text-zinc-500">(unverified address)</span></span>
                    <Delta raw={c.deltaRaw} decimals={c.decimals} unit={symbols[c.mint] ?? ""} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {effects.feeLamports && <div className="text-xs text-zinc-500">Network fee: {formatRawAmount(effects.feeLamports, 9)} SOL</div>}
          {effects.notes.map((n) => <p key={n} className="text-xs text-amber-200/90">{n}</p>)}
        </div>
      )}
    </Panel>
  );
}
