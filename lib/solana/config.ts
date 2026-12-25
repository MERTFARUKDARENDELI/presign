import "server-only";
import { AppError } from "@/lib/api/errors";
import { type Cluster, PUBLIC_RPC, parseClusterName } from "@/lib/solana/cluster";

export type { Cluster } from "@/lib/solana/cluster";

export interface RpcProvider {
  name: "helius" | "fallback";
  source: "HELIUS_RPC" | "PUBLIC_RPC";
  /** Contains the API key for Helius — never log or return to clients. */
  url: string;
  /** Helius DAS (getAsset, getAssetsByOwner) is only available on Helius. */
  supportsDas: boolean;
  /** Solana's own shared endpoint: no contract covers what it does with a request (see PAYLOAD_METHODS in client.ts). */
  sharedPublicEndpoint: boolean;
}

/** True for any *.solana.com host, also when an operator names it in SOLANA_FALLBACK_RPC_URL; an unreadable URL counts as public. */
function isSharedPublicEndpoint(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "solana.com" || host.endsWith(".solana.com");
  } catch {
    return true;
  }
}

/**
 * Why SOLANA_CLUSTER is unusable, or null. Unset means mainnet (the documented default); "mainnet", "mainnet-beta"
 * (Solana's name before 2026-11-16) and "devnet" are the only values. Anything else ("testnet", a typo) used to mean
 * mainnet silently, so a deployment meant for a test cluster analyzed and relayed against mainnet (audit 2026-10-18,
 * CONFIG-001).
 */
export function clusterConfigError(raw: string | undefined = process.env.SOLANA_CLUSTER): string | null {
  if (parseClusterName(raw) !== null) return null;
  return `SOLANA_CLUSTER is set to an unsupported value; use "mainnet" (or "mainnet-beta") or "devnet".`;
}

/** The configured cluster; "mainnet-beta" stands for mainnet under either name (see lib/solana/cluster.ts). */
export function getCluster(): Cluster {
  const cluster = parseClusterName(process.env.SOLANA_CLUSTER);
  // Fail closed: no analysis or relay on a cluster that was not chosen.
  if (cluster === null) throw new AppError("NOT_CONFIGURED", `${clusterConfigError()} Nothing was analyzed or sent.`, { reason: "INVALID_CLUSTER" });
  return cluster;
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
      sharedPublicEndpoint: false,
    });
  }

  if (process.env.SOLANA_DISABLE_PUBLIC_FALLBACK !== "true") {
    const url = process.env.SOLANA_FALLBACK_RPC_URL?.trim() || PUBLIC_RPC[cluster];
    providers.push({
      name: "fallback",
      source: "PUBLIC_RPC",
      url,
      supportsDas: false,
      sharedPublicEndpoint: isSharedPublicEndpoint(url),
    });
  }

  return providers;
}

export function isHeliusConfigured(): boolean {
  return Boolean(process.env.HELIUS_API_KEY?.trim());
}
