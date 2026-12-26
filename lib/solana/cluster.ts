/**
 * Cluster names, shared by the server (SOLANA_CLUSTER) and the browser (NEXT_PUBLIC_SOLANA_CLUSTER). Pure: safe for
 * client and server.
 *
 * Solana dropped the "mainnet beta" label on 2026-11-16 (Solana 1.0): the cluster is now "mainnet" and its public
 * endpoint api.mainnet.solana.com (the old host still answers, with the same genesis hash). Configuration accepts both
 * names (plan A5-01). The identifier in API responses and stored data stays "mainnet-beta": it is a public contract
 * (OpenAPI, MCP, Watchtower, cleanup intents) and changing it would break callers for no gain. People are shown the
 * current name through `clusterLabel`.
 */
export type Cluster = "mainnet-beta" | "devnet";

/** Public RPC endpoints, used when Helius is not configured or fails (server) and by the wallet context (browser). */
export const PUBLIC_RPC: Readonly<Record<Cluster, string>> = {
  "mainnet-beta": "https://api.mainnet.solana.com",
  devnet: "https://api.devnet.solana.com",
};

/**
 * The cluster a configured value names, or null when it names none. Unset (or blank) is the documented default,
 * mainnet; "mainnet" and "mainnet-beta" both mean it; "devnet" is the only other value. Case and surrounding spaces
 * are ignored. Anything else ("testnet", a typo) is null and must stop the caller, never quietly mean mainnet
 * (audit 2026-10-18, CONFIG-001).
 */
export function parseClusterName(raw: string | undefined | null): Cluster | null {
  const v = raw?.trim().toLowerCase();
  if (!v || v === "mainnet" || v === "mainnet-beta") return "mainnet-beta";
  if (v === "devnet") return "devnet";
  return null;
}

/** How a cluster is named to people: Solana's current name ("mainnet", "devnet"). Other values pass through. */
export function clusterLabel(cluster: string): string {
  return cluster === "mainnet-beta" ? "mainnet" : cluster;
}

/** The first block's hash names the cluster an RPC endpoint serves, whatever its address says. */
export const GENESIS_HASH: Readonly<Record<Cluster, string>> = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

/** True for any *.solana.com host, also when an operator names it in SOLANA_FALLBACK_RPC_URL; an unreadable URL counts as public. */
export function isSharedPublicEndpoint(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "solana.com" || host.endsWith(".solana.com");
  } catch {
    return true;
  }
}
