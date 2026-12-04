import type { Metadata } from "next";
import Link from "next/link";
import { PageIntro } from "@/components/layout/PageIntro";
import { Panel } from "@/components/layout/Panel";
import { RiskBadge } from "@/components/security/badges";
import type { Gate } from "@/lib/agent/gate";
import { JUPITER_PERPS_PROGRAM_ID, JUPITER_PREDICTION_PROGRAM_ID, KNOWN_PROGRAMS, UNDECODED_TRADING_VENUES } from "@/lib/solana/constants";
import { TRADE_GUARD_DEMO, type DemoVerdict } from "@/lib/trade/demo-results";
import { SignatureBox } from "./SignatureBox";

const TITLE = "Trade Guard: perps and prediction orders · Presign";
const DESCRIPTION = "Four real perps and prediction-market signing requests, rated before and after Trade Guard, and a box for your own transaction. No wallet needed.";

const SHARE_IMAGE = { width: 1200, height: 630, alt: "Presign — Know exactly what you sign." };
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: "Presign", type: "article", images: [{ url: "/opengraph-image.png", ...SHARE_IMAGE }] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [{ url: "/twitter-image.png", ...SHARE_IMAGE }] },
};

/** The automated gate in words: what a bot or AI agent may do with the request. */
const GATE_TEXT: Record<Gate, string> = {
  block: "Automation blocked",
  require_human_review: "A person must review",
  no_known_risk: "No known risk: an agent may sign",
};

const STATUS_TEXT: Record<DemoVerdict["status"], string | null> = {
  COMPLETE: null,
  PARTIAL: "partial analysis",
  INSUFFICIENT_DATA: "not simulated: rated from the bytes",
  UNAVAILABLE: "analysis unavailable",
};

function Verdict({ label, v }: { label: string; v: DemoVerdict }) {
  const status = STATUS_TEXT[v.status];
  return (
    <div className="min-w-0 space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <RiskBadge level={v.level} />
        <span className="text-sm text-zinc-200">{GATE_TEXT[v.gate]}</span>
      </div>
      {status && <p className="text-xs text-zinc-500">{status}</p>}
      {v.signals.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {v.signals.map((s) => (
            <li key={s.code} className="flex flex-wrap gap-x-2">
              <span className="w-20 shrink-0 font-mono text-xs uppercase text-zinc-500">{s.severity}</span>
              <span className="text-zinc-300">{s.title}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-zinc-500">No signals.</p>
      )}
    </div>
  );
}

export default function TradeGuardPage() {
  const decoded = [KNOWN_PROGRAMS[JUPITER_PERPS_PROGRAM_ID].name, KNOWN_PROGRAMS[JUPITER_PREDICTION_PROGRAM_ID].name];
  const recognized = [...new Set(Object.values(UNDECODED_TRADING_VENUES).map((v) => v.name))];
  return (
    <div className="space-y-8">
      <PageIntro group="sign" title="Trade Guard: perps and prediction-market orders" needs="none">
        <p>
          A perps or prediction-market order is a transaction like any other: a wallet shows a program call and a balance change, not the leverage, the worst price the
          order accepts or where the proceeds go. Trade Guard reads those from the order&apos;s own bytes, before it is signed, for people and for AI agents that trade.
          The verdict comes from deterministic rules; the gate tells an agent whether it may sign alone.
        </p>
      </PageIntro>

      <Panel id="try" as="h2" title="Check your own trade" description="Paste the signature of a mainnet transaction. Presign decodes and rates it in the transaction checker.">
        <SignatureBox />
        <p className="mt-3 text-xs text-zinc-500">
          Orders are decoded for {decoded.join(" and ")}. {recognized.join(", ")} are recognized by address but not decoded yet: their calls are named and need a
          person&apos;s review, and their leverage, price limits and payout accounts are not checked. To check a transaction before you sign it, paste the unsigned
          transaction in the <Link href="/transaction" className="underline underline-offset-4 hover:text-zinc-200">transaction checker</Link>.
        </p>
      </Panel>

      <section aria-labelledby="scenarios-title" className="space-y-4">
        <div>
          <h2 id="scenarios-title" className="text-xl font-semibold">Four real requests, before and after</h2>
          <p className="mt-1 max-w-3xl text-sm text-zinc-400">
            Built from recorded mainnet data: transactions executed on mainnet and orders Jupiter&apos;s APIs built. &quot;Now&quot; is what this version of the engine says;
            &quot;Before&quot; is what the engine said about the same bytes before Trade Guard, recorded on {TRADE_GUARD_DEMO[0]?.before.engine ?? "an earlier commit"}.
          </p>
        </div>
        {TRADE_GUARD_DEMO.map((s, i) => (
          <Panel key={s.id} id={s.id} title={`${i + 1}. ${s.title}`} description={s.story}>
            <div className="grid gap-3 md:grid-cols-2">
              <Verdict label="Before Trade Guard" v={s.before} />
              <Verdict label={s.withoutPolicy ? "Now, with the operator's policy" : "Now"} v={s.after} />
            </div>
            {s.before.note && <p className="mt-3 text-sm text-zinc-400">Before: {s.before.note}</p>}
            {s.withoutPolicy && (
              <p className="mt-2 text-sm text-zinc-400">
                The risk rules alone: {s.withoutPolicy.level}, {GATE_TEXT[s.withoutPolicy.gate].toLowerCase()}. The policy ({s.policy}) is what stops it.
              </p>
            )}
            <p className="mt-3 text-xs text-zinc-500">{s.source}</p>
            {s.signature && (
              <Link href={`/transaction?input=${encodeURIComponent(s.signature)}`} className="mt-2 inline-block text-sm text-violet-300 underline underline-offset-4 hover:text-violet-200">
                Analyze this transaction live{s.withoutPolicy ? " (the risk rules; your device's policy, if you set one)" : ""}
              </Link>
            )}
          </Panel>
        ))}
      </section>
    </div>
  );
}
