"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { FileSearch, Loader2 } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { AiChat } from "@/components/ai/AiChat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GuardActionReport, GuardOverviewView } from "@/components/guard/GuardViews";
import { PolicyEditor } from "@/components/policy/PolicyEditor";
import { PageIntro } from "@/components/layout/PageIntro";
import { EmptyState, LoadingState, Notice } from "@/components/layout/Panel";
import { keepInAddress, onPageLink } from "@/lib/client/page-link";
import { currentStoredPolicy } from "@/lib/client/policy-store";
import type { TeamPolicy } from "@/lib/policy/schema";
import { MultisigOverview } from "@/components/multisig/MultisigOverview";
import { ProposalReport } from "@/components/multisig/ProposalReport";
import { api, ApiClientError } from "@/lib/client/api";
import type { InspectResult } from "@/lib/multisig/types";
import { isValidPublicKey } from "@/lib/validation/schemas";

/** Real, public mainnet examples (read-only). */
const EXAMPLES = [
  { label: "Drift exploit — proposal #7 (admin takeover)", q: "2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88 #7" },
  { label: "Drift Security Council multisig", q: "2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88" },
];

export default function VerifyClient() {
  const { publicKey } = useWallet();
  const [input, setInput] = useState("");
  const [signer, setSigner] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [request, setRequest] = useState<{ q: string; signer: string; policy: TeamPolicy | null; id: number } | null>(null);
  const [result, setResult] = useState<{ id: number; data: InspectResult | null; error: string | null } | null>(null);

  const connected = publicKey?.toBase58() ?? null;
  const [prevConnected, setPrevConnected] = useState<string | null>(null);
  if (connected !== prevConnected) {
    setPrevConnected(connected);
    if (connected && !signer) setSigner(connected);
  }

  function run(q: string, s: string) {
    if (!q.trim()) return;
    if (s.trim() && !isValidPublicKey(s.trim())) {
      setInputError("Your member address is not a valid Solana address.");
      return;
    }
    setInputError(null);
    setInput(q);
    keepInAddress("q", q.trim()); // not the member address: a shared link must not say who looked
    setRequest((r) => ({ q: q.trim(), signer: s.trim(), policy: currentStoredPolicy(), id: (r?.id ?? 0) + 1 }));
  }

  // A link like /verify#q=<multisig>%20%237 is inspected immediately.
  const openLink = useEffectEvent((link: URLSearchParams) => {
    const q = link.get("q") ?? "";
    const member = link.get("signer");
    if (member) setSigner(member);
    else if (q === request?.q) return keepInAddress("q", q); // Back, to the address run() wrote
    run(q, member ?? signer);
  });
  useEffect(() => onPageLink(["q", "signer"], openLink), []);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    api<InspectResult>("/api/multisig/inspect", { json: { input: request.q, signer: request.signer || undefined, policy: request.policy ?? undefined } })
      .then((data) => !cancelled && setResult({ id: request.id, data, error: null }))
      .catch((e) => !cancelled && setResult({ id: request.id, data: null, error: e instanceof ApiClientError ? e.message : "Inspection failed." }));
    return () => {
      cancelled = true;
    };
  }, [request]);

  const loading = request !== null && result?.id !== request.id;
  const data = !loading ? (result?.data ?? null) : null;
  const error = inputError ?? (!loading ? (result?.error ?? null) : null);

  return (
    <div className="space-y-6">
      <PageIntro group="multisig" title="Verify a multisig proposal" needs="none">
        Paste a Squads link, a proposal or multisig address, or <span className="font-mono text-zinc-300">&lt;multisig&gt; #&lt;number&gt;</span>. Presign loads the proposal from chain, decodes every instruction the vault would run,
        simulates it, and tells you who controls what afterwards — before you approve.
      </PageIntro>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(input, signer);
        }}
      >
        <div className="space-y-1.5">
          <label htmlFor="verify-input" className="text-sm font-medium text-zinc-200">Squads link or address</label>
          <Input id="verify-input" value={input} onChange={(e) => setInput(e.target.value)} maxLength={500} spellCheck={false} placeholder="https://app.squads.so/…  or  <multisig address> #12" className="h-11 border-zinc-800 bg-zinc-900 font-mono text-xs" />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label htmlFor="verify-signer" className="text-sm font-medium text-zinc-200">Your member address <span className="font-normal text-zinc-500">(optional)</span></label>
            <Input id="verify-signer" value={signer} onChange={(e) => setSigner(e.target.value)} placeholder="Your member address (optional)" className="h-10 border-zinc-800 bg-zinc-900 font-mono text-xs" spellCheck={false} />
          </div>
          <Button type="submit" size="lg" disabled={loading || !input.trim()}>
            {loading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <FileSearch />} Verify
          </Button>
        </div>
        <PolicyEditor onApplied={() => input.trim() && run(input, signer)} />
        <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-500">
          <span>Try a real example:</span>
          {EXAMPLES.map((x) => (
            <button key={x.q} type="button" onClick={() => run(x.q, signer)} className="rounded-lg border border-zinc-800 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-brand">
              {x.label}
            </button>
          ))}
        </div>
      </form>

      {error && <Notice tone="danger" title="The inspection did not finish.">{error}</Notice>}
      {loading && <LoadingState steps="Loading from chain → decoding → simulating → checking who controls what…" />}
      {data?.kind === "proposal" && <ProposalReport inspection={data.inspection} />}
      {data?.kind === "multisig" && <MultisigOverview overview={data.overview} onInspect={(index) => run(`${data.overview.multisig} #${index}`, signer)} />}
      {data?.kind === "guard" && <GuardOverviewView overview={data.overview} onInspect={(address) => run(address, signer)} />}
      {data?.kind === "guard-action" && <GuardActionReport inspection={data.inspection} onChanged={() => run(data.inspection.address, signer)} />}
      {data && request && (
        <div id="ai-explanation" className="h-[520px] scroll-mt-24">
          {/* Same input, signer and policy as the report above, so the explanation quotes the same verdict. */}
          <AiChat key={request.id} walletAddress={null} inspectInput={request.q} signer={request.signer || undefined} policy={request.policy} />
        </div>
      )}
      {!data && !loading && !error && (
        <EmptyState title="Nothing inspected yet. Paste one of these, or try a real example above.">
          <ul className="grid gap-2 sm:grid-cols-2">
            <li><span className="text-zinc-200">A proposal</span> (Squads link, proposal address or multisig #number): what it does, who controls what afterwards, time lock, durable nonce, simulation.</li>
            <li><span className="text-zinc-200">A multisig address</span>: its threshold, members and time lock, and its pending proposals to inspect one by one.</li>
            <li><span className="text-zinc-200">A Presign Guard or scheduled action address</span>: the countdown, and veto or execute with your wallet when you are a guardian (devnet).</li>
            <li><span className="text-zinc-200">Your member address</span> (optional): checks run from your seat, such as whether your approval completes the threshold, and the simulation can use you as the fee payer.</li>
          </ul>
          <p className="mt-4 text-zinc-500">Presign never asks for keys. Reading a proposal needs no wallet; only a Guard veto or execution asks your wallet to sign.</p>
        </EmptyState>
      )}
    </div>
  );
}
