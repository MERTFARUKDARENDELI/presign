"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { Activity, Loader2 } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AiChat } from "@/components/ai/AiChat";
import { SignPanel } from "@/components/transaction/SignPanel";
import { TransactionReport } from "@/components/transaction/TransactionReport";
import { PolicyEditor } from "@/components/policy/PolicyEditor";
import { PageIntro } from "@/components/layout/PageIntro";
import { EmptyState, LoadingState, Notice } from "@/components/layout/Panel";
import { NextSteps } from "@/components/transaction/NextSteps";
import { CLIENT_CLUSTER } from "@/components/providers/WalletProviders";
import { DRIFT_EXPLOIT_TXS } from "@/lib/demo/drift";
import { keepInAddress, onPageLink } from "@/lib/client/page-link";
import { currentStoredPolicy } from "@/lib/client/policy-store";
import type { TeamPolicy } from "@/lib/policy/schema";
import { api, ApiClientError } from "@/lib/client/api";
import { DATA_ITEM } from "@/lib/navigation";
import { MAX_TX_INPUT_LENGTH } from "@/lib/transaction/limits";
import type { TransactionAnalysis } from "@/lib/transaction/types";
import { isValidPublicKey, isValidSignature } from "@/lib/validation/schemas";

/** Only the signature of a public transaction stays in the address, never one that is not on chain, or the wallet. */
const showInAddress = (tx: string) => keepInAddress("input", isValidSignature(tx) ? tx : null);

export default function TransactionClient() {
  const { publicKey } = useWallet();
  const [input, setInput] = useState("");
  const [wallet, setWallet] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [request, setRequest] = useState<{ input: string; wallet: string; policy: TeamPolicy | null; id: number } | null>(null);
  const [result, setResult] = useState<{ id: number; analysis: TransactionAnalysis | null; error: string | null } | null>(null);

  // Prefill the perspective wallet with the connected wallet (render-time adjustment).
  const connected = publicKey?.toBase58() ?? null;
  const [prevConnected, setPrevConnected] = useState<string | null>(null);
  if (connected !== prevConnected) {
    setPrevConnected(connected);
    if (connected && !wallet) setWallet(connected);
  }

  function analyze(tx: string, w: string) {
    if (!tx.trim()) return;
    if (w.trim() && !isValidPublicKey(w.trim())) {
      setInputError("Perspective wallet is not a valid address.");
      return;
    }
    setInputError(null);
    showInAddress(tx.trim());
    setRequest((r) => ({ input: tx.trim(), wallet: w.trim(), policy: currentStoredPolicy(), id: (r?.id ?? 0) + 1 }));
  }

  // A link like /transaction#input=<sig> is analyzed immediately.
  const openLink = useEffectEvent((link: URLSearchParams) => {
    const tx = link.get("input") ?? "";
    const from = link.get("wallet");
    if (from) setWallet(from);
    else if (tx === request?.input) return showInAddress(tx); // Back, to the address analyze() wrote
    setInput(tx);
    analyze(tx, from ?? wallet);
  });
  useEffect(() => onPageLink(["input", "wallet"], openLink), []);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    api<TransactionAnalysis>("/api/transaction/analyze", { json: { input: request.input, walletAddress: request.wallet || undefined, policy: request.policy ?? undefined } })
      .then((a) => !cancelled && setResult({ id: request.id, analysis: a, error: null }))
      .catch((e) => !cancelled && setResult({ id: request.id, analysis: null, error: e instanceof ApiClientError ? e.message : "Analysis failed." }));
    return () => {
      cancelled = true;
    };
  }, [request]);

  const loading = request !== null && result?.id !== request.id;
  const analysis = !loading ? (result?.analysis ?? null) : null;
  const error = inputError ?? (!loading ? (result?.error ?? null) : null);

  return (
    <div className="space-y-6">
      <PageIntro group="sign" title="Check a transaction" needs="none">
        Paste a transaction signature, or a serialized legacy or versioned (v0 / v1) transaction in base64 or base58. We decode it, simulate it against current chain state and
        explain what would happen — before you sign.
      </PageIntro>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          analyze(input, wallet);
        }}
      >
        <div className="space-y-1.5">
          <label htmlFor="tx-input" className="text-sm font-medium text-zinc-200">Transaction or signature</label>
          <Textarea id="tx-input" value={input} onChange={(e) => setInput(e.target.value)} rows={5} maxLength={MAX_TX_INPUT_LENGTH} spellCheck={false} placeholder="Signature or base64/base58 serialized transaction" className="border-zinc-800 bg-zinc-900 font-mono text-xs" />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label htmlFor="tx-wallet" className="text-sm font-medium text-zinc-200">Seen from wallet <span className="font-normal text-zinc-500">(optional)</span></label>
            <Input id="tx-wallet" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Your wallet (optional — defaults to the fee payer)" className="h-10 border-zinc-800 bg-zinc-900 font-mono text-xs" spellCheck={false} />
          </div>
          <Button type="submit" size="lg" disabled={loading || !input.trim()}>
            {loading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Activity />} Analyze
          </Button>
        </div>
        <PolicyEditor onApplied={() => input.trim() && analyze(input, wallet)} />
        <p className="text-xs text-zinc-500">Never paste a private key or seed phrase anywhere. A transaction does not contain your keys. <a href={DATA_ITEM.href} className="text-brand-soft underline underline-offset-4">{DATA_ITEM.label}</a></p>
      </form>

      {error && <Notice tone="danger" title="The analysis did not finish.">{error}</Notice>}
      {loading && <LoadingState steps="Decoding → simulating → analyzing risk…" />}
      {analysis && request && (
        <>
          <TransactionReport analysis={analysis} />
          <NextSteps analysis={analysis} signAnchor={analysis.inputKind === "signature" ? null : "sign"} aiAnchor="ai-explanation" />
          <div id="sign" className="scroll-mt-24">
            <SignPanel key={`${request.id}`} analysis={analysis} input={request.input} />
          </div>
          <div id="ai-explanation" className="h-[420px] scroll-mt-24">
            <AiChat walletAddress={null} transactionInput={request.input} />
          </div>
        </>
      )}
      {!analysis && !loading && !error && (
        <EmptyState title="No transaction analyzed yet. What can you paste?">
          <ul className="space-y-2">
            <li><span className="text-zinc-200">An unsigned transaction</span> (base64 or base58) that a dApp or wallet asks you to sign: the check before you sign.</li>
            <li><span className="text-zinc-200">A transaction signature</span> from an explorer or a wallet&apos;s history: what a past transaction did.</li>
          </ul>
          {CLIENT_CLUSTER === "mainnet-beta" && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
              <Button
                variant="outline"
                onClick={() => {
                  const tx = DRIFT_EXPLOIT_TXS[0];
                  setInput(tx.unsignedBase64);
                  setWallet(tx.signer);
                  analyze(tx.unsignedBase64, tx.signer);
                }}
              >
                <Activity /> Analyze a real example
              </Button>
              <span className="text-xs text-zinc-500">The approval a Drift Security Council member pre-signed before the April 2026 exploit, from mainnet.</span>
            </div>
          )}
          <p className="mt-4 text-zinc-500">
            Prefer sample data? The <a href="/demo" className="text-brand-soft underline underline-offset-4">guided demo</a> includes a suspicious transaction.
          </p>
        </EmptyState>
      )}
    </div>
  );
}
