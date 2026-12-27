import type { Cluster } from "@/lib/solana/cluster";
import type { RpcProvider } from "@/lib/solana/config";

export type { Cluster, RpcProvider };

/**
 * lib/solana/config.ts for private mode: one provider, the RPC endpoint the person typed, and the cluster that endpoint
 * serves. No Helius key, no public fallback, no environment. Kept in this page's memory only.
 */
let current: { url: string; cluster: Cluster } | null = null;

export function setRpc(url: string, cluster: Cluster): void {
  current = { url, cluster };
}

export function getCluster(): Cluster {
  if (!current) throw new Error("Private mode has no RPC endpoint yet.");
  return current.cluster;
}

export function getRpcProviders(): RpcProvider[] {
  if (!current) return [];
  // Token names (getAssetBatch) are asked for: many providers answer. One that does not makes that check a missing one.
  return [{ name: "fallback", source: "PUBLIC_RPC", url: current.url, supportsDas: true, sharedPublicEndpoint: false }];
}

export const isHeliusConfigured = () => false;
export const isDasConfigured = () => true;
