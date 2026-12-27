import { geminiKey, geminiKeyHeldBack } from "@/lib/ai/gemini";
import { getAiStatus } from "@/lib/ai/status";
import { withApi } from "@/lib/api/handler";
import { alertWebhook } from "@/lib/api/alerts";
import { deploymentEnvironment } from "@/lib/api/environment";
import { ok } from "@/lib/api/response";
import { sharedStoreStatus, singleUseMode } from "@/lib/api/shared-store";
import { canonicalOrigin, proxyTrust } from "@/lib/api/trusted-proxy";
import { onlyRpc, onlyRpcMode } from "@/lib/outbound";
import { approvalSigningStatus } from "@/lib/presign/approval-signer";
import { sessionSecretConfigured } from "@/lib/presign/tokens";
import { openRpcCircuits } from "@/lib/solana/client";
import { clusterConfigError, getCluster, isHeliusConfigured } from "@/lib/solana/config";
import { verifiedBuildsEnabled } from "@/lib/verify/upgrade";

/** Capability status for the UI. Reports only booleans and status enums — never secrets, and never calls the AI provider. */
export const GET = withApi({ name: "health", limit: 60, windowMs: 60_000 }, async () => {
  // A misconfigured cluster is reported, not thrown: health must still answer (CONFIG-001).
  const clusterError = clusterConfigError();
  const cluster = clusterError ? "INVALID" : getCluster();
  return ok({
    // Which deployment answered: production, staging, preview or development (plan A3-01).
    environment: deploymentEnvironment(),
    // The deployed commit (public in this repository), so a post-deploy check knows the new deployment answers (A3-14).
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.trim().slice(0, 12) || null,
    cluster,
    clusterError,
    helius: isHeliusConfigured(),
    // RPC providers this instance is skipping after repeated failures (plan A3-11): names only, never a URL or key.
    rpcCircuitsOpen: openRpcCircuits(),
    publicRpcFallback: process.env.SOLANA_DISABLE_PUBLIC_FALLBACK !== "true" && !onlyRpcMode(),
    // PRESIGN_ONLY_RPC_URL (plan 2.3): "OK" when the server connects to that RPC address and nothing else; "INVALID" when
    // the value cannot be used (nothing is contacted, and nothing is analyzed); "OFF" when it is not set.
    onlyRpc: onlyRpc().state,
    // RugCheck indexes mainnet only, so it is inactive on devnet.
    rugcheck: process.env.RUGCHECK_DISABLED !== "true" && !onlyRpcMode() && cluster === "mainnet-beta",
    // Program upgrades are compared with OtterSec's verified builds unless the operator turned it off (plan 2.4).
    verifiedBuilds: verifiedBuildsEnabled(),
    ai: getAiStatus(),
    // A backup model (Gemini) explains pre-sign reviews when Claude cannot; checked on demand by /api/ai/diagnose.
    aiBackup: geminiKey() !== null,
    // A Gemini key is set but unused: production needs GEMINI_PAID_TIER=true (free-tier requests may train Google's models).
    aiBackupHeldBack: geminiKeyHeldBack(),
    // Secure connect and the pre-sign review need it in production.
    presignSessionSecret: sessionSecretConfigured(),
    // Where client addresses and the served host come from; the public origin this deployment redirects to, if any.
    proxyTrust: proxyTrust(),
    canonicalOrigin: canonicalOrigin()?.origin ?? null,
    // Errors and outages are posted to an operator webhook (PRESIGN_ALERT_WEBHOOK_URL).
    alertWebhook: alertWebhook() !== null,
    // Shared store for rate limits and single use across instances (booleans only). Configured but unreachable:
    // approvals and relays are refused until it answers.
    sharedStore: sharedStoreStatus(),
    // Where single use is held: "shared", "memory" (development or a declared single instance) or "refused"
    // (production without a store: approvals, nonces and relays are refused).
    singleUse: singleUseMode(),
    // Approval confirmations are signed for the extension (plan A2-04): "configured" (PRESIGN_APPROVAL_SIGNING_KEY),
    // "test" (the published test key: development, or set on purpose as by the local e2e; in production, replace it),
    // "missing" or "invalid" (the extension refuses every approval).
    approvalSigning: approvalSigningStatus(),
  });
});
