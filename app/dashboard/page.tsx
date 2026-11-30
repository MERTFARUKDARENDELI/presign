"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { RefreshCw, ScanSearch } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import Link from "next/link";
import { PageIntro } from "@/components/layout/PageIntro";
import { EmptyState, Notice } from "@/components/layout/Panel";
import { SecurityTimeline } from "@/components/dashboard/SecurityTimeline";
import { PresignConnectionCard } from "@/components/presign/PresignConnectionCard";
import { WalletDashboard } from "@/components/dashboard/WalletDashboard";
import { api, ApiClientError } from "@/lib/client/api";
import { isValidPublicKey } from "@/lib/validation/schemas";
import type { WalletSecurityScan } from "@/lib/wallet/scan-core";

interface ScanRequest {
  address: string;
  id: number;
}

interface ScanResult {
  id: number;
  scan: WalletSecurityScan | null;
  error: string | null;
}

export default function DashboardPage() {
  const { publicKey } = useWallet();
  const connected = publicKey?.toBase58() ?? null;
  const [address, setAddress] = useState("");
  const [request, setRequest] = useState<ScanRequest | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [lastScan, setLastScan] = useState<WalletSecurityScan | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [prevConnected, setPrevConnected] = useState<string | null>(null);

  function scan(addr: string) {
    if (!isValidPublicKey(addr)) {
      setInputError("Enter a valid Solana address.");
      return;
    }
    setInputError(null);
    setRequest((r) => ({ address: addr, id: (r?.id ?? 0) + 1 }));
  }

  // Auto-scan when a wallet connects (state adjusted during render, not in an effect).
  if (connected !== prevConnected) {
    setPrevConnected(connected);
    if (connected) {
      setAddress(connected);
      setInputError(null);
      setRequest((r) => ({ address: connected, id: (r?.id ?? 0) + 1 }));
    }
  }

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    api<WalletSecurityScan>(`/api/wallet/scan?address=${encodeURIComponent(request.address)}`)
      .then((s) => {
        if (cancelled) return;
        setResult({ id: request.id, scan: s, error: null });
        setLastScan(s);
      })
      .catch((e) => !cancelled && setResult({ id: request.id, scan: null, error: e instanceof ApiClientError ? e.message : "Scan failed." }));
    return () => {
      cancelled = true;
    };
  }, [request]);

  const loading = request !== null && result?.id !== request.id;
  const error = !loading ? (result?.error ?? inputError) : inputError;
  // Never show a previous wallet's results under a new request.
  const shown = lastScan && (!request || lastScan.snapshot.address === request.address) ? lastScan : null;

  return (
    <div className="space-y-6">
      <PageIntro group="tokens" title="Wallet scan & cleanup" needs="optional">
        Paste any address to scan it read-only, or connect your wallet (public address only) to also clean it up. The scan covers tokens, open delegations, NFTs and recent
        transactions; cleanup works only on accounts the connected wallet owns, and your wallet signs each one.
      </PageIntro>

      {connected && <PresignConnectionCard wallet={connected} scan={shown} />}

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          scan(address.trim());
        }}
      >
        <div className="min-w-0 flex-1 space-y-1.5">
          <label htmlFor="scan-address" className="text-sm font-medium text-zinc-200">Wallet address</label>
          <Input id="scan-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Solana wallet address" className="h-10 border-zinc-800 bg-zinc-900 font-mono" spellCheck={false} autoComplete="off" />
        </div>
        <Button type="submit" size="lg" disabled={loading}>
          {loading ? <RefreshCw className="animate-spin motion-reduce:animate-none" /> : <ScanSearch />} {shown ? "Rescan" : "Scan"}
        </Button>
      </form>

      {error && <Notice tone="danger" title="The scan did not finish.">{error}</Notice>}

      {loading && !shown && (
        <div className="space-y-3" aria-live="polite" aria-busy="true">
          <p className="text-sm text-zinc-400">Reading the wallet&apos;s tokens, delegations and NFTs (public data only)…</p>
          <Skeleton className="h-32 w-full" />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>
          <Skeleton className="h-64 w-full" />
        </div>
      )}

      {!loading && !shown && !error && (
        <EmptyState title="No wallet scanned yet. Enter an address above, or connect your wallet to scan it automatically.">
          <ul className="grid gap-2 sm:grid-cols-2">
            <li><span className="text-zinc-200">Scam &amp; junk token center</span>: each token&apos;s risk, authorities, liquidity and holders, with the evidence.</li>
            <li><span className="text-zinc-200">Burn &amp; reclaim</span>: close empty accounts, burn junk and revoke delegates, with an estimate of the rent you would get back. Needs the owner wallet.</li>
            <li><span className="text-zinc-200">Recent transactions</span>: the wallet&apos;s latest signatures, each one a click from a full analysis.</li>
            <li><span className="text-zinc-200">NFTs &amp; compressed NFTs</span>, and an optional AI explanation of the findings.</li>
          </ul>
          <p className="mt-4 text-zinc-500">
            {connected ? null : <><Link href="/connect?next=/dashboard" className="text-brand-soft underline underline-offset-4">Connect a wallet</Link> or </>}
            try the <Link href="/demo" className="text-brand-soft underline underline-offset-4">guided demo</Link> with a sample wallet.
          </p>
        </EmptyState>
      )}

      {shown && (
        <div className={loading ? "pointer-events-none opacity-60" : undefined} aria-busy={loading}>
          <WalletDashboard
            scan={shown}
            mode={{ kind: "live", connectedWallet: connected, onChanged: () => scan(shown.snapshot.address) }}
            extra={
              <section className="space-y-3">
                <h3 id="recent-transactions" className="scroll-mt-24 text-lg font-semibold text-zinc-100">Recent transactions</h3>
                <SecurityTimeline key={shown.snapshot.address} address={shown.snapshot.address} />
              </section>
            }
          />
        </div>
      )}
    </div>
  );
}
