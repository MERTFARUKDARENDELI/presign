import { deploymentEnvironment } from "@/lib/api/environment";
import { canonicalOrigin } from "@/lib/api/trusted-proxy";

/** The origin this site is found under: PRESIGN_CANONICAL_ORIGIN, else the Vercel project's production domain, else unknown. */
export function publicOrigin(): URL | null {
  const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return canonicalOrigin() ?? (domain && URL.canParse(`https://${domain}`) ? new URL(`https://${domain}`) : null);
}

/**
 * Whether search engines may list this deployment: mainnet production only (audit 2026-12-25, PS-SEO-01). The devnet
 * site shows the same pages, and its results are about a test network.
 */
export const isSearchable = () => deploymentEnvironment() === "production";

/** The pages search engines are told about, besides the published legal texts. */
export const SITEMAP_PAGES = ["/", "/verify", "/transaction", "/private", "/trade-guard", "/dashboard", "/demo", "/demo/sign", "/case/drift", "/docs", "/rules", "/your-data"];
