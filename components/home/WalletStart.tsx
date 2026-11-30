"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { BadgeCheck, ShieldQuestion, Wallet } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { shortAddr } from "@/components/security/badges";
import { fetchSession } from "@/lib/presign/client";
import { cn } from "@/lib/utils";

const ACTION = "inline-flex items-center rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-brand";

/**
 * The homepage's two honest starting points. Without a wallet: everything that needs only pasted
 * input, and what connecting adds. With one: its address, whether ownership was verified in this
 * session (from the server, never assumed) and the tools that use it.
 */
export function WalletStart() {
  const { wallet, publicKey, connected, connecting } = useWallet();
  const address = publicKey?.toBase58() ?? null;
  const [verified, setVerified] = useState<{ wallet: string; checkedFor: string } | null>(null);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const load = () =>
      fetchSession()
        .then((s) => !cancelled && setVerified({ wallet: s.verified?.wallet ?? "", checkedFor: address }))
        .catch(() => !cancelled && setVerified({ wallet: "", checkedFor: address }));
    void load();
    window.addEventListener("presign-session", load);
    return () => {
      cancelled = true;
      window.removeEventListener("presign-session", load);
    };
  }, [address]);

  if (connected && address) {
    const checked = verified?.checkedFor === address;
    const isVerified = checked && verified.wallet === address;
    return (
      <section aria-labelledby="wallet-start" className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1">
            <h3 id="wallet-start" className="flex flex-wrap items-center gap-2 font-semibold">
              <Wallet className="size-4 text-brand-green" aria-hidden />
              {wallet?.adapter.name ?? "Wallet"} connected
              <span className="font-mono text-sm font-normal text-zinc-400" title={address}>{shortAddr(address, 6)}</span>
            </h3>
            {!checked ? (
              <p className="text-sm text-zinc-500">Checking whether ownership was verified in this session…</p>
            ) : isVerified ? (
              <p className="flex items-center gap-1.5 text-sm text-emerald-300"><BadgeCheck className="size-4" aria-hidden /> Ownership verified in this session.</p>
            ) : (
              <p className="flex flex-wrap items-center gap-1.5 text-sm text-amber-200">
                <ShieldQuestion className="size-4" aria-hidden /> Ownership not verified yet. The pre-sign review needs it.{" "}
                <Link href="/connect?next=/" className="underline underline-offset-4">Verify ownership</Link>
              </p>
            )}
            <p className="text-xs text-zinc-500">Presign reads only the public address. Cleanups and signatures always open your wallet for its own confirmation.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/dashboard" className={ACTION}>Scan this wallet</Link>
            <Link href="/demo/sign" className={ACTION}>Try the pre-sign review</Link>
            <Link href="/transaction" className={ACTION}>Check a transaction</Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="wallet-start" className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="max-w-3xl space-y-1">
          <h3 id="wallet-start" className="font-semibold">You can start without a wallet</h3>
          <p className="text-sm text-zinc-400">
            Paste a transaction, a Squads proposal or any address. Connect a wallet when you want to clean up its tokens, run the pre-sign review on your own wallet or
            veto a Guard action as a guardian (devnet). Presign reads only its public address and never asks for a seed phrase.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/connect" aria-disabled={connecting} className={cn(buttonVariants({ variant: "outline" }), "h-9 px-3")}>
            <Wallet /> {connecting ? "Connecting…" : "Connect wallet"}
          </Link>
          <Link href="/demo" className={ACTION}>Take the guided demo</Link>
        </div>
      </div>
    </section>
  );
}
