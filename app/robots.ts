import type { MetadataRoute } from "next";
import { isSearchable, publicOrigin } from "@/lib/site";

// The environment is read at run time: the self-host image is built without it.
export const dynamic = "force-dynamic";

/** Allows every page on every deployment: a crawler must be able to read a page to see its noindex (proxy.ts). */
export default function robots(): MetadataRoute.Robots {
  const origin = isSearchable() ? publicOrigin() : null;
  return { rules: { userAgent: "*", allow: "/" }, ...(origin && { sitemap: new URL("/sitemap.xml", origin).href }) };
}
