import { parseClusterName } from "@/lib/solana/cluster";

/**
 * Which deployment answered (plan A3-01; docs/ops/environments.md). Production and staging are separate Vercel
 * projects with separate secrets; the network (mainnet-beta or devnet) is also reported separately, as `cluster`.
 *
 * - "production": a Vercel production deployment (or a server that declares itself one) on mainnet.
 * - "devnet": the same on devnet (presign-devnet), so it is never taken for the mainnet site (audit PS-ENV-01).
 * - "staging": a production deployment of the staging project (PRESIGN_ENVIRONMENT=staging, set on that project).
 * - "preview": a Vercel preview deployment (a branch or pull request), whatever PRESIGN_ENVIRONMENT says.
 * - "development": anything else (`next dev`, tests, a self-hosted server that declares nothing).
 *
 * Reporting only: every deployment built for production behaves as production (fail closed); this never relaxes a check.
 */
export type DeploymentEnvironment = "production" | "devnet" | "staging" | "preview" | "development";

export function deploymentEnvironment(): DeploymentEnvironment {
  const vercel = process.env.VERCEL_ENV;
  const declared = process.env.PRESIGN_ENVIRONMENT?.trim().toLowerCase();
  if (vercel === "preview") return "preview";
  if (declared === "staging") return "staging";
  if (vercel === "production" || declared === "production") return parseClusterName(process.env.SOLANA_CLUSTER) === "devnet" ? "devnet" : "production";
  return "development";
}
