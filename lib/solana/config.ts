import "server-only";
import { AppError } from "@/lib/api/errors";

export type Cluster = "mainnet-beta" | "devnet";

export interface RpcProvider {
  name: "helius" | "fallback";
  source: "HELIUS_RPC" | "PUBLIC_RPC";
  /** Contains the API key for Helius — never log or return to clients. */
  url: string;
  /** Helius DAS (getAsset, getAssetsByOwner) is only available on Helius. */
  supportsDas: boolean;
}

const PUBLIC_RPC: Record<Cluster, string> = {
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
};

/**
 * Why SOLANA_CLUSTER is unusable, or null. Unset means mainnet-beta (the documented default); "devnet" and
 * "mainnet-beta" are the only values. Anything else ("testnet", a typo) used to mean mainnet-beta silently, so a
 * deployment meant for a test cluster analyzed and relayed against mainnet (audit 2026-10-18, CONFIG-001).
 */
export function clusterConfigError(raw: string | undefined = process.env.SOLANA_CLUSTER): string | null {
  const v = raw?.trim().toLowerCase();
  if (!v || v === "mainnet-beta" || v === "devnet") return null;
  return `SOLANA_CLUSTER is set to an unsupported value; use "mainnet-beta" or "devnet".`;
}

export function getCluster(): Cluster {
  const problem = clusterConfigError();
  // Fail closed: no analysis or relay on a cluster that was not chosen.
  if (problem) throw new AppError("NOT_CONFIGURED", `${problem} Nothing was analyzed or sent.`, { reason: "INVALID_CLUSTER" });
  return process.env.SOLANA_CLUSTER?.trim().toLowerCase() === "devnet" ? "devnet" : "mainnet-beta";
}

export function getRpcProviders(): RpcProvider[] {
  const cluster = getCluster();
  const providers: RpcProvider[] = [];
  const key = process.env.HELIUS_API_KEY?.trim();

  if (key) {
    const host = cluster === "devnet" ? "devnet.helius-rpc.com" : "mainnet.helius-rpc.com";
    providers.push({
      name: "helius",
      source: "HELIUS_RPC",
      url: `https://${host}/?api-key=${encodeURIComponent(key)}`,
      supportsDas: true,
    });
  }

  if (process.env.SOLANA_DISABLE_PUBLIC_FALLBACK !== "true") {
    providers.push({
      name: "fallback",
      source: "PUBLIC_RPC",
      url: process.env.SOLANA_FALLBACK_RPC_URL?.trim() || PUBLIC_RPC[cluster],
      supportsDas: false,
    });
  }

  return providers;
}

export function isHeliusConfigured(): boolean {
  return Boolean(process.env.HELIUS_API_KEY?.trim());
}
