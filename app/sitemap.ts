import type { MetadataRoute } from "next";
import { publishedLegalLinks } from "@/lib/legal/documents";
import { isSearchable, publicOrigin, SITEMAP_PAGES } from "@/lib/site";

// The environment is read at run time: the self-host image is built without it.
export const dynamic = "force-dynamic";

/** Empty where search engines must not list the site, or when its own address is unknown. */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = isSearchable() ? publicOrigin() : null;
  if (!origin) return [];
  return [...SITEMAP_PAGES, ...publishedLegalLinks().map((l) => l.href)].map((p) => ({ url: new URL(p, origin).href }));
}
