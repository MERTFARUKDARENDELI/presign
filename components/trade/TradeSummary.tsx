import { TriangleAlert } from "lucide-react";
import type { TradeSummaryItem } from "@/lib/trade/summary";
import { cn } from "@/lib/utils";

/**
 * Trade Guard's order summary: each order the transaction places, as the venue will read it. Facts only (lib/trade/
 * summary.ts); the verdict stays with the risk signals and the policy. A fact that needs the signer's attention is
 * marked with an icon and the word "Check", never by color alone.
 */
export function TradeSummary({ items, className }: { items: TradeSummaryItem[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <div className={cn("space-y-3", className)}>
      <ul className="space-y-3" aria-label="Trading orders in this transaction">
        {items.map((item) => (
          <li key={item.key} className="rounded-xl border border-zinc-800 bg-black/20 p-3">
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">{item.venue}</span>
              <span className="text-sm font-semibold text-zinc-100">{item.title}</span>
              <span className="text-xs text-zinc-500">instruction #{item.instruction}{item.viaProgram ? ", placed by a program it calls" : ""}</span>
            </p>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr] [overflow-wrap:anywhere]">
              {item.facts.map((f, i) => (
                <div key={`${f.label}-${i}`} className="contents">
                  <dt className="text-xs uppercase tracking-wide text-zinc-500 sm:pt-0.5">{f.label}</dt>
                  <dd className={cn("min-w-0", f.attention ? "text-amber-100" : "text-zinc-200")}>
                    {f.attention && (
                      <span className="mr-1.5 inline-flex items-center gap-1 rounded border border-amber-500/40 px-1 text-[11px] font-semibold uppercase text-amber-200">
                        <TriangleAlert className="size-3" aria-hidden /> Check
                      </span>
                    )}
                    {f.value}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <p className="text-xs text-zinc-500">Read from the orders&apos; own bytes, with the market price the analysis compared a limit with. This summary rates nothing: Presign&apos;s verdict is the risk level and the signals.</p>
    </div>
  );
}
