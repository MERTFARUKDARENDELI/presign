"use client";

import { Activity, Loader2, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { PageIntro } from "@/components/layout/PageIntro";
import { LoadingState, Notice, Panel } from "@/components/layout/Panel";
import { TransactionReport } from "@/components/transaction/TransactionReport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { currentStoredPolicy } from "@/lib/client/policy-store";
import { lockPage, openedFromAnotherPage, parseRpcAddress } from "@/lib/client/private-lock";
import { DATA_ITEM } from "@/lib/navigation";
import { type Cluster, clusterLabel } from "@/lib/solana/cluster";
import { MAX_TX_INPUT_LENGTH } from "@/lib/transaction/limits";
import type { TransactionAnalysis } from "@/lib/transaction/types";

type Engine = Pick<typeof import("@/lib/private/engine"), "connect" | "analyze">;

/** Built by scripts/build-private-engine.mjs; not part of the page's own bundle, so other pages never load it. */
const ENGINE = "/private-engine.js";
const loadBuiltEngine = (): Promise<Engine> => import(/* turbopackIgnore: true */ ENGINE);

const CONNECT_ERROR = {
  NO_ANSWER: "No usable answer from this address. Check the address and its key, and that the provider allows requests from web pages (CORS) on this site.",
  UNKNOWN_CLUSTER: "This endpoint serves neither Solana mainnet nor devnet, so the checks would not apply.",
};
const LINK = "text-brand-soft underline underline-offset-4";
const SELF_HOST = "https://github.com/MERTFARUKDARENDELI/presign/blob/main/docs/self-host.md";

type Phase = { name: "open"; busy: boolean; error: string | null } | { name: "locked"; engine: Engine; host: string; cluster: Cluster } | { name: "refused" };
type Result = { state: "running" } | { state: "done"; analysis: TransactionAnalysis } | { state: "failed"; message: string };

export default function PrivateClient({ loadEngine = loadBuiltEngine }: { loadEngine?: () => Promise<Engine> }) {
  const [phase, setPhase] = useState<Phase>({ name: "open", busy: false, error: null });
  const [address, setAddress] = useState("");

  useEffect(() => {
    if (openedFromAnotherPage()) window.location.reload();
  }, []);

  /** Everything that needs the network happens here, before there is a transaction to protect. */
  async function connectAndLock() {
    const rpc = parseRpcAddress(address, window.location.origin);
    if (!rpc.ok) return setPhase({ name: "open", busy: false, error: rpc.reason });
    setPhase({ name: "open", busy: true, error: null });
    let engine: Engine;
    try {
      engine = await loadEngine();
    } catch {
      return setPhase({ name: "open", busy: false, error: "The checks could not be loaded into your browser. Reload the page and try again." });
    }
    const connected = await engine.connect(rpc.url);
    if (!connected.ok) return setPhase({ name: "open", busy: false, error: CONNECT_ERROR[connected.reason] });
    setAddress("");
    setPhase((await lockPage(rpc.origin)) ? { name: "locked", engine, host: rpc.host, cluster: connected.cluster } : { name: "refused" });
  }

  return (
    <div className="space-y-6">
      <PageIntro group="sign" title="Private check" needs="none">
        Check a transaction without sending it to Presign. Your browser runs the checks and talks only to the Solana RPC provider you choose.
      </PageIntro>

      {phase.name === "open" && (
        <Panel as="h2" title="1. Connect your RPC provider" description="Your own node, or a provider you have an account with.">
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void connectAndLock();
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="rpc-address" className="text-sm font-medium text-zinc-200">RPC address</label>
              <Input
                id="rpc-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="https://"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-describedby="rpc-help"
                className="h-10 border-zinc-800 bg-zinc-900 font-mono text-xs"
              />
              <p id="rpc-help" className="text-xs text-zinc-500">Stays in this tab&apos;s memory. Presign does not receive or store it, or the key in it.</p>
            </div>
            <Button type="submit" size="lg" disabled={phase.busy || !address.trim()}>
              {phase.busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Lock />} Connect and lock this page
            </Button>
          </form>
          {phase.error && <Notice tone="danger" title="Not connected." className="mt-4">{phase.error}</Notice>}
        </Panel>
      )}

      {phase.name === "refused" && (
        <Notice tone="danger" title="This page could not be locked, so it will not take a transaction.">
          Your browser let a test request reach Presign, or did not report blocking it. Update the browser or try another one.
        </Notice>
      )}

      {phase.name === "locked" && <LockedCheck engine={phase.engine} host={phase.host} cluster={phase.cluster} />}

      <Panel as="h2" title="What private means here">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-300 marker:text-zinc-500">
          <li>
            <strong className="font-medium text-zinc-100">Presign does not get the transaction.</strong> The page locks itself before it shows the box for it: your browser then blocks requests to every
            address except your provider&apos;s. You can watch this in your browser&apos;s network tools.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Your RPC provider does.</strong> It simulates the transaction and looks up its addresses, so it sees them and your IP address.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Some checks do not run.</strong> RugCheck, OtterSec and the AI explanation are off. When a missing check matters, the result says PARTIAL.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Presign still delivers this page&apos;s code.</strong> If you cannot rely on that, <a href={SELF_HOST} target="_blank" rel="noopener noreferrer" className={LINK}>run your own copy</a>.
          </li>
          <li>This first version checks one transaction at a time and does not sign. <a href={DATA_ITEM.href} className={LINK}>{DATA_ITEM.label}</a></li>
        </ul>
      </Panel>
    </div>
  );
}

/** Shown only once the lock was tested. Nothing here is written to the address bar or stored. */
function LockedCheck({ engine, host, cluster }: { engine: Engine; host: string; cluster: Cluster }) {
  const [input, setInput] = useState("");
  const [wallet, setWallet] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const running = result?.state === "running";

  async function check() {
    setResult({ state: "running" });
    const r = await engine.analyze({ input: input.trim(), walletAddress: wallet.trim() || undefined, policy: currentStoredPolicy() ?? undefined });
    setResult(r.ok ? { state: "done", analysis: r.analysis } : { state: "failed", message: r.message });
  }

  return (
    <>
      <Notice tone="success" title={`This page is locked to ${host} (Solana ${clusterLabel(cluster)}).`}>
        <p>Your browser now blocks requests to any other address. A test request to Presign was blocked.</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-1 underline underline-offset-4">Reload to use another provider</button>
      </Notice>
      <Panel as="h2" title="2. Check a transaction">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor="private-tx" className="text-sm font-medium text-zinc-200">Transaction or signature</label>
            <Textarea id="private-tx" value={input} onChange={(e) => setInput(e.target.value)} rows={5} maxLength={MAX_TX_INPUT_LENGTH} autoComplete="off" spellCheck={false} placeholder="Signature or base64/base58 serialized transaction" className="border-zinc-800 bg-zinc-900 font-mono text-xs" />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-1.5">
              <label htmlFor="private-wallet" className="text-sm font-medium text-zinc-200">Seen from wallet <span className="font-normal text-zinc-500">(optional)</span></label>
              <Input id="private-wallet" value={wallet} onChange={(e) => setWallet(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Your wallet (defaults to the fee payer)" className="h-10 border-zinc-800 bg-zinc-900 font-mono text-xs" />
            </div>
            <Button type="submit" size="lg" disabled={running || !input.trim()}>
              {running ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Activity />} Check in this browser
            </Button>
          </div>
          <p className="text-xs text-zinc-500">Never paste a private key or seed phrase anywhere. If this browser has a saved team policy, it is applied too.</p>
        </form>
      </Panel>
      {result?.state === "running" && <LoadingState steps="Decoding → simulating at your provider → analyzing risk…" />}
      {result?.state === "failed" && <Notice tone="danger" title="The check did not finish.">{result.message}</Notice>}
      {result?.state === "done" && <TransactionReport analysis={result.analysis} />}
    </>
  );
}
