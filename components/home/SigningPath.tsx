import { Bot, PenLine } from "lucide-react";
import { RULE_CATALOG } from "@/lib/security/catalog";

const STEPS = [
  { title: "The exact request", body: "A transaction, a message or a Squads proposal: the bytes your wallet would sign." },
  { title: "Decode", body: "Programs, transfers, approvals, authority changes, durable nonces." },
  { title: "Simulate", body: "Against current chain state: what leaves the wallet, and to whom." },
  { title: "Deterministic rules", body: `${RULE_CATALOG.length} rules set the risk level. Every finding cites its evidence.` },
  { title: "Explain", body: "When an AI model is configured, it explains those findings in plain words. It cannot change the verdict." },
];

/**
 * The hero's picture of what happens to a request: one path, then two separate decision layers —
 * the fixed gate automated signers must follow, and the person's own choice. It describes the real
 * pipeline (lib/transaction, lib/security, lib/presign/decision), not a sample result.
 */
export function SigningPath() {
  return (
    <figure className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5 sm:p-6" aria-labelledby="signing-path-caption">
      <figcaption id="signing-path-caption" className="mb-5 text-sm text-zinc-400">
        What happens between “Sign” and your wallet
      </figcaption>
      <ol className="relative space-y-4 border-l border-brand/40 pl-6">
        {STEPS.map((s) => (
          <li key={s.title} className="relative">
            <span className="absolute -left-[1.84rem] top-1.5 size-2.5 rounded-full bg-brand ring-4 ring-zinc-950" aria-hidden />
            <p className="font-medium text-zinc-100">{s.title}</p>
            <p className="text-sm text-zinc-400">{s.body}</p>
          </li>
        ))}
      </ol>
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
          <p className="flex items-center gap-2 font-medium text-zinc-100">
            <Bot className="size-4 text-zinc-400" aria-hidden /> Bots and agents
          </p>
          <p className="mt-1 text-sm text-zinc-400">
            Follow a fixed gate. High or critical means <code className="font-mono text-xs text-red-300">block</code>; incomplete checks mean{" "}
            <code className="font-mono text-xs text-amber-200">require_human_review</code>.
          </p>
        </div>
        <div className="rounded-xl border border-brand-green/40 bg-brand-green/5 p-4">
          <p className="flex items-center gap-2 font-medium text-zinc-100">
            <PenLine className="size-4 text-brand-green" aria-hidden /> You
          </p>
          <p className="mt-1 text-sm text-zinc-300">
            Presign warns and recommends. You decide, and your wallet signs. A request it cannot verify can only be cancelled.
          </p>
        </div>
      </div>
    </figure>
  );
}
