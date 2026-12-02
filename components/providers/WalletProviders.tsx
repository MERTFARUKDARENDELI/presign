"use client";

import { Buffer } from "buffer";
import type { WalletError } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { useCallback, type ReactNode } from "react";
import { PUBLIC_RPC, parseClusterName } from "@/lib/solana/cluster";

// @solana/web3.js expects a global Buffer in the browser.
if (typeof window !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

/** Cluster the browser-side wallet context uses; must equal the server's SOLANA_CLUSTER (same names, same parser). */
const PARSED_CLIENT_CLUSTER = parseClusterName(process.env.NEXT_PUBLIC_SOLANA_CLUSTER);
/** False when NEXT_PUBLIC_SOLANA_CLUSTER names no supported cluster (mainnet, mainnet-beta, devnet): the header then says so (CONFIG-001). */
export const CLIENT_CLUSTER_VALID = PARSED_CLIENT_CLUSTER !== null;
export const CLIENT_CLUSTER = PARSED_CLIENT_CLUSTER ?? "mainnet-beta";

const PUBLIC_ENDPOINT = PUBLIC_RPC[CLIENT_CLUSTER];

export const WALLET_ERROR_EVENT = "wallet-adapter-error";

/**
 * Client-only wallet context. Phantom, Solflare, Backpack… register through
 * the Wallet Standard (and the Mobile Wallet Adapter on Android), so no
 * adapter list is bundled. `autoConnect` connects the wallet the user just
 * selected (and restores the last selection on reload); only the PUBLIC key
 * is ever read. The connection endpoint is public and used by the adapter for
 * mobile cluster detection — app data goes through the server API.
 */
export default function WalletProviders({ children }: { children: ReactNode }) {
  const onError = useCallback((error: WalletError) => {
    window.dispatchEvent(new CustomEvent(WALLET_ERROR_EVENT, { detail: error.message || error.name || "Wallet error" }));
  }, []);

  return (
    <ConnectionProvider endpoint={PUBLIC_ENDPOINT}>
      <WalletProvider wallets={[]} autoConnect onError={onError}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
