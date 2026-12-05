import { defangLinks } from "@/lib/security/text-signals";
import { undecodedTradingVenue } from "@/lib/solana/constants";
import type { DecodedInstruction } from "@/lib/transaction/types";
import { Address } from "@/components/security/badges";

/** Instruction fields for display. Memo text is untrusted: its links are shown only as defanged hosts. */
function infoValue(key: string, value: string | null): string {
  if (value === null) return "null";
  return key === "memo" ? defangLinks(value) : value;
}

/** Decoder metadata (keys starting with "_") is not an instruction field. */
const visibleInfo = (info: Record<string, string | null>) => Object.entries(info).filter(([k]) => !k.startsWith("_"));

const IDL_HINT = "Names come from the program's own published IDL: they state intent, not verified behavior.";

export function InstructionList({ instructions }: { instructions: DecodedInstruction[] }) {
  return (
    <>
    {instructions.some((i) => i.info._decodedBy) && <p className="mb-2 text-xs text-zinc-500">“Named via on-chain IDL”: {IDL_HINT}</p>}
    <ol className="space-y-2">
      {instructions.map((i) => (
        <li key={i.index} className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-300">#{i.index}</span>
            <span className="font-mono text-sm text-zinc-100">{i.type}</span>
            <span className="text-zinc-500">{i.programName}</span>
            {!i.parsed && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">not decoded — intent unknown ({i.dataLength} bytes)</span>}
            {i.info._decodedBy && <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-200" title={IDL_HINT}>named via on-chain IDL</span>}
          </div>
          {visibleInfo(i.info).length > 0 && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-xs">
              {visibleInfo(i.info).map(([k, v]) => (
                <div key={k} className="contents"><dt className="text-zinc-500">{k}</dt><dd className="break-all text-zinc-300">{infoValue(k, v)}</dd></div>
              ))}
            </dl>
          )}
          <div className="mt-2 flex flex-wrap gap-1">
            {i.accounts.map((a, idx) => (
              <span key={idx} className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-400">
                {a.name}: <Address value={a.address} />
                {a.writable && <span className="ml-1 text-amber-200/90">writable</span>}
                {a.signer && <span className="ml-1 text-brand-soft">signer</span>}
              </span>
            ))}
          </div>
        </li>
      ))}
    </ol>
    </>
  );
}

/** How many calls below its top-level instruction a CPI runs (1–8 with SIMD-0268), or null when RPC did not say. */
export function cpiDepth(i: DecodedInstruction): number | null {
  return typeof i.stackHeight === "number" && Number.isInteger(i.stackHeight) && i.stackHeight >= 2 ? i.stackHeight - 1 : null;
}

export function InnerInstructionList({ instructions }: { instructions: DecodedInstruction[] }) {
  return (
    <ol className="space-y-1 text-xs">
      {instructions.map((i) => {
        const depth = cpiDepth(i);
        // Indented by call depth (plan A5-02), capped so eight levels still fit a phone; the depth is also in the text.
        return (
          <li key={i.index} className="rounded-md bg-zinc-950 px-2 py-1.5" style={depth !== null && depth > 1 ? { marginLeft: `${Math.min(depth - 1, 7) * 0.75}rem` } : undefined}>
            <span className="text-zinc-500">under #{i.parentIndex}{depth !== null && ` · depth ${depth}`} →</span> <span className="font-mono text-zinc-200">{i.type}</span>{" "}
            <span className="text-zinc-500">{i.programName}</span>
            {i.programTrust === "unknown" && !i.info._decodedBy && <span className="ml-1 rounded bg-amber-500/15 px-1 text-amber-200">{undecodedTradingVenue(i.programId) ? (i.parsed ? "venue · not verified" : "not decoded") : "unverified"}</span>}
            {i.info._decodedBy && <span className="ml-1 rounded bg-sky-500/15 px-1 text-sky-200" title={IDL_HINT}>via on-chain IDL</span>}
            {visibleInfo(i.info).length > 0 && (
              <div className="mt-0.5 break-all font-mono text-xs text-zinc-400">{visibleInfo(i.info).map(([k, v]) => `${k}=${infoValue(k, v)}`).join("  ")}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
