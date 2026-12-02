import { ArrowRight, Bot, Clock, FileSearch, Hourglass, KeyRound, Landmark, ListChecks, Scale, ShieldAlert, SlidersHorizontal, WalletCards } from "lucide-react";
import Link from "next/link";
import { DecisionTable } from "@/components/home/DecisionTable";
import { SigningPath } from "@/components/home/SigningPath";
import { WalletStart } from "@/components/home/WalletStart";
import { WalletNeedTag } from "@/components/layout/WalletNeedTag";
import { BRAND } from "@/lib/brand";
import { DEMO_ITEM, NAV_GROUPS } from "@/lib/navigation";
import { RULE_CATALOG } from "@/lib/security/catalog";
import census from "@/docs/research/multisig-census.json";

const CATCHES = [
  { icon: KeyRound, title: "Control leaving the multisig", body: "Admin, upgrade and token authorities handed to an address the multisig does not control — decoded from the program's own IDL." },
  { icon: Clock, title: "Approvals that never expire", body: "Durable-nonce signatures that can be held for weeks and replayed at the attacker's chosen moment." },
  { icon: Landmark, title: "Treasury drains", body: "Every proposal simulated as the vault executing it now: exactly which assets leave, and to whom." },
  { icon: SlidersHorizontal, title: "Weakened governance", body: "Lower thresholds, removed time locks, new members, single-key config authorities." },
];

const PRINCIPLES = [
  { icon: Scale, title: "Never \"safe\" by default", body: "Missing data is never read as safety. Incomplete checks say so, and the verdict stays unrated." },
  { icon: ListChecks, title: "Evidence, not scores", body: "Each finding links to the exact on-chain fact it comes from, so a co-signer can check it independently." },
  { icon: Bot, title: "AI explains, never decides", body: "The risk verdict comes from deterministic rules. An AI layer may explain it; it cannot change it." },
  { icon: ShieldAlert, title: "No keys, no signing", body: "Presign never asks for keys or seed phrases and never signs for your wallet. It relays only what your wallet signed after your review, and sends findings to an AI model only when you ask." },
];

const LINK = "text-brand-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-brand";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col gap-16 pb-12 sm:gap-20">
      {/* Hero: what Presign is, one action that runs the real analysis, and the path every request takes. */}
      <section className="grid items-center gap-10 pt-6 sm:pt-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-14">
        <div>
          <p className="mb-5 inline-flex rounded-full border border-brand/40 bg-brand/10 px-3 py-1 text-sm text-brand-soft">Pre-sign security for Solana</p>
          <h2 className="text-4xl font-bold tracking-tight text-balance sm:text-5xl lg:text-6xl">{BRAND.tagline}</h2>
          <p className="mt-5 max-w-xl text-base leading-7 text-zinc-400 sm:text-lg sm:leading-8">
            {BRAND.name} shows what a Solana transaction, message or multisig proposal will do before you sign it: decoded, simulated and checked by deterministic rules,
            with the evidence behind every warning. You make the call; your wallet signs.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/transaction"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-6 py-3 font-semibold text-white transition-colors hover:bg-[#8733f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-soft"
            >
              <FileSearch className="size-4" aria-hidden /> Check a transaction
            </Link>
            <a
              href="#how-it-works"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 px-6 py-3 font-semibold text-zinc-100 transition-colors hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              See how it works
            </a>
          </div>
          <ul className="mt-6 flex flex-col gap-2 text-sm text-zinc-400 sm:flex-row sm:flex-wrap sm:gap-x-5">
            <li className="flex items-center gap-2"><WalletCards className="size-4 text-zinc-500" aria-hidden /> No wallet needed to start</li>
            <li className="flex items-center gap-2"><KeyRound className="size-4 text-zinc-500" aria-hidden /> Never asks for a seed phrase</li>
            <li className="flex items-center gap-2"><ShieldAlert className="size-4 text-zinc-500" aria-hidden /> Never signs for you</li>
          </ul>
        </div>
        <SigningPath />
      </section>

      <WalletStart />

      {/* Every feature, by the problem it solves: the same list as the header menu (lib/navigation.ts). */}
      <section aria-labelledby="start">
        <div className="mb-6 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h3 id="start" className="text-2xl font-semibold tracking-tight">What do you want to check?</h3>
            <p className="mt-1 text-zinc-400">Pick the problem you have. Each tool says whether it needs your wallet.</p>
          </div>
          <p className="text-sm text-zinc-400">
            Not sure yet? <Link href={DEMO_ITEM.href} className={LINK}>Take the guided demo</Link> with a sample wallet.
          </p>
        </div>
        <div className="divide-y divide-zinc-800 border-y border-zinc-800">
          {NAV_GROUPS.map((g) => (
            <div key={g.id} className="grid gap-4 py-6 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] lg:gap-10">
              <div>
                <h4 className="text-lg font-semibold">{g.title}</h4>
                <p className="mt-1 text-sm text-zinc-400">{g.summary}</p>
              </div>
              <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
                {g.items.map((item) => (
                  <li key={`${g.id}-${item.label}`}>
                    <Link href={item.href} className="group -m-2 block rounded-xl p-2 hover:bg-zinc-900/70 focus-visible:outline-2 focus-visible:outline-brand">
                      <span className="flex items-center gap-1.5 font-medium text-zinc-100">
                        {item.label}
                        <ArrowRight className="size-3.5 text-zinc-500 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
                      </span>
                      <span className="mt-1 block text-sm text-zinc-400">{item.description}</span>
                      <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                        {item.wallet && <WalletNeedTag need={item.wallet} />}
                        {item.note && <span className="text-xs leading-4 text-amber-200/90">{item.note}</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* How it works: the two decision layers, computed from the engine itself. */}
      <section id="how-it-works" aria-labelledby="how" className="scroll-mt-6">
        <div className="mb-6 max-w-3xl">
          <h3 id="how" className="text-2xl font-semibold tracking-tight">How it works</h3>
          <p className="mt-2 text-zinc-400">
            This site, the API, the MCP server and the browser extension run the same pipeline: decode, simulate, then {RULE_CATALOG.length} deterministic rules set the risk level.
            What happens next depends on who is about to sign. Automated signers follow a fixed gate. A person gets a recommendation and the final say, except for a request
            {" "}{BRAND.name} cannot verify.
          </p>
        </div>
        <DecisionTable />
        <p className="mt-3 text-sm text-zinc-500">
          The table is generated from the same functions the review uses. Details: <Link href="/docs#gate" className={LINK}>the gate</Link>,{" "}
          <Link href="/docs#presign-flow" className={LINK}>the pre-sign review</Link>, <Link href="/rules" className={LINK}>all {RULE_CATALOG.length} rules</Link>.
        </p>
      </section>

      <section aria-labelledby="catches">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="catches" className="text-2xl font-semibold tracking-tight">What {BRAND.name} catches in multisig proposals</h3>
          <Link href="/rules" className={LINK}>Browse the rule catalog</Link>
        </div>
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
          {CATCHES.map((c) => (
            <div key={c.title}>
              <c.icon className="mb-3 size-5 text-brand-soft" aria-hidden />
              <p className="font-semibold">{c.title}</p>
              <p className="mt-1 text-sm text-zinc-400">{c.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="drift" className="grid gap-8 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5 sm:p-8 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div>
          <h3 id="drift" className="text-2xl font-semibold tracking-tight">Why it matters: the Drift exploit</h3>
          <p className="mt-3 text-zinc-400">
            On April 1, 2026, about $285M was drained from Drift&apos;s users (Drift later put the loss at $295M). No contract bug, no stolen private key: after months of social
            engineering, two of its five Security Council members had pre-signed approvals they did not fully understand.
          </p>
          <Link
            href="/case/drift"
            className="mt-5 inline-flex items-center gap-2 rounded-xl border border-red-500/40 px-5 py-2.5 font-semibold text-red-200 transition-colors hover:bg-red-500/10 focus-visible:outline-2 focus-visible:outline-brand"
          >
            Replay the exact transactions <ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
        <div>
          <p className="text-sm text-zinc-400">Solana multisigs today</p>
          <dl className="mt-3 grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
            <div>
              <dt className="text-sm text-zinc-400">Squads v4 multisigs on mainnet</dt>
              <dd className="text-2xl font-bold tabular-nums">{census.multisigs.all.count.toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt className="text-sm text-zinc-400">of them with no time lock</dt>
              <dd className="text-2xl font-bold tabular-nums text-red-300">{census.multisigs.all.noTimeLockPct}%</dd>
            </div>
            <div>
              <dt className="text-sm text-zinc-400">major programs upgradeable through a Squads multisig without a time lock</dt>
              <dd className="text-2xl font-bold tabular-nums text-orange-300">{census.programs.squadsV4Config.noTimeLock} of {census.programs.squadsV4}</dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-zinc-500">
            Read-only mainnet census, {census.generatedAt.slice(0, 10)}: every Squads v4 multisig account, and the upgrade authority of {census.programs.checked} widely used programs. Aggregates only.
            No time lock means an approved proposal executes the moment its threshold is reached, as Drift&apos;s did.
          </p>
        </div>
      </section>

      <section aria-labelledby="guard" className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <Hourglass className="size-6 shrink-0 text-brand-soft" aria-hidden />
        <div className="max-w-3xl space-y-2">
          <h3 id="guard" className="text-xl font-semibold">
            Presign Guard <span className="ml-1 rounded border border-sky-500/40 px-1.5 align-middle text-xs font-normal text-sky-200">on devnet</span>
          </h3>
          <p className="text-zinc-400">
            A warning helps only if someone can act on it. Presign Guard is an on-chain program that holds a protocol&apos;s critical authorities: anything done with them is
            scheduled, waits a fixed delay, and any single guardian can veto it. Routine operations stay fast.
          </p>
          <p className="text-sm text-zinc-500">
            Live on devnet with a real Squads multisig: a Drift-style takeover was scheduled, flagged CRITICAL, and vetoed by one guardian. Unaudited — devnet only.{" "}
            <Link href="/docs#presign-guard" className={LINK}>How Guard works</Link>
          </p>
        </div>
      </section>

      <section aria-labelledby="principles">
        <h3 id="principles" className="mb-5 text-2xl font-semibold tracking-tight">Principles</h3>
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
          {PRINCIPLES.map((p) => (
            <div key={p.title} className="flex gap-3">
              <p.icon className="mt-0.5 size-5 shrink-0 text-zinc-300" aria-hidden />
              <div>
                <p className="font-semibold">{p.title}</p>
                <p className="mt-1 text-sm text-zinc-400">{p.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
