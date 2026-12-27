import { isSharedPublicEndpoint } from "@/lib/solana/cluster";

/**
 * PRESIGN_ONLY_RPC_URL (plan 2.3), for an organization that runs its own Presign: one setting, and the server connects
 * to that Solana RPC address and to nothing else. Helius, the public RPC, RugCheck, OtterSec, Claude, Gemini, operator
 * alerts and the shared store are then off, also when their own settings are filled in. What they would have checked is
 * reported as missing, as in any other deployment without them.
 *
 * A value that cannot be used keeps all of that off and leaves no RPC: a typo must not open the other addresses again.
 */
export type OnlyRpc = { state: "OFF" } | { state: "OK"; url: string } | { state: "INVALID" };

export function onlyRpc(raw: string | undefined = process.env.PRESIGN_ONLY_RPC_URL): OnlyRpc {
  const value = raw?.trim();
  if (!value) return { state: "OFF" };
  if (!URL.canParse(value)) return { state: "INVALID" };
  const url = new URL(value);
  // http is accepted: a node inside the organization's own network often has no certificate. Requests to an address
  // with a user name and password in it always fail. Solana's shared public endpoint is not the organization's own.
  const usable = (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !isSharedPublicEndpoint(url.href);
  return usable ? { state: "OK", url: url.href } : { state: "INVALID" };
}

/** True when nothing but the organization's RPC may be contacted. Every other outbound call checks this first. */
export const onlyRpcMode = () => onlyRpc().state !== "OFF";
