import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allNavHrefs, HEADER_LINKS, isCurrent, NAV_GROUPS } from "@/lib/navigation";

/**
 * The site's information architecture (lib/navigation.ts) feeds the header menu, the homepage and
 * the footer. These checks keep it honest: every link leads to a real page and section, every page
 * can be found, and the core tools stay one interaction away.
 */
const APP = path.resolve(import.meta.dirname, "../../app");

function pageFile(route: string): string {
  return path.join(APP, ...route.split("/").filter(Boolean), "page.tsx");
}

/** Source files that render a route's page (the page and the client component it wraps). */
function pageSources(route: string): string {
  const dir = path.dirname(pageFile(route));
  return readdirSync(dir)
    .filter((f) => f.endsWith(".tsx") && statSync(path.join(dir, f)).isFile())
    .map((f) => readFileSync(path.join(dir, f), "utf8"))
    .join("\n");
}

function allPageRoutes(dir = APP, prefix = ""): string[] {
  const routes: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== "api") routes.push(...allPageRoutes(path.join(dir, entry.name), `${prefix}/${entry.name}`));
    if (entry.isFile() && entry.name === "page.tsx") routes.push(prefix || "/");
  }
  return routes;
}

/** Pages deliberately reached another way than the menus, and how. */
const REACHED_OTHERWISE: Record<string, string> = {
  "/": "the logo and every breadcrumb",
  "/connect": "the Connect wallet button in the header",
  "/extension/review": "opened by the browser extension for a captured request; never navigated to",
  // Plans A4-03, A4-04: linked from the footer once published (status: final); a 404 while a draft.
  "/terms": "the footer's legal links, once the text is final",
  "/privacy": "the footer's legal links, once the text is final",
  "/privacy/kvkk": "the footer's legal links, once the text is final",
};

describe("information architecture", () => {
  it("every link points to an existing page, and every #section to an element on it", () => {
    for (const href of [...allNavHrefs(), "/#how-it-works", "/#start"]) {
      const [route, hash] = href.split("#");
      expect(existsSync(pageFile(route)), `${href}: no page at ${route}`).toBe(true);
      if (hash) {
        const source = route === "/" ? readFileSync(pageFile("/"), "utf8") : pageSources(route);
        expect(source, `${href}: no element with id "${hash}"`).toMatch(new RegExp(`id="${hash}"`));
      }
    }
  });

  it("every page is in the menu or reached in a known way", () => {
    const listed = new Set(allNavHrefs().map((h) => h.split("#")[0]));
    const missing = allPageRoutes().filter((r) => !listed.has(r) && !(r in REACHED_OTHERWISE));
    expect(missing).toEqual([]);
  });

  it("the core tools are direct header links, so they are one interaction away", () => {
    expect(HEADER_LINKS.map((l) => l.href)).toEqual(expect.arrayContaining(["/transaction", "/verify", "/dashboard", "/docs"]));
  });

  it("groups by problem, each with at least one tool, and labels are unique within a group", () => {
    expect(NAV_GROUPS.map((g) => g.id)).toEqual(["sign", "multisig", "tokens", "history", "build"]);
    for (const g of NAV_GROUPS) {
      expect(g.items.length).toBeGreaterThan(0);
      expect(new Set(g.items.map((i) => i.label)).size).toBe(g.items.length);
    }
  });

  it("states what needs a wallet: cleanup and the pre-sign review with your wallet do, a scan does not", () => {
    const item = (label: string) => NAV_GROUPS.flatMap((g) => g.items).find((i) => i.label === label);
    expect(item("Burn & reclaim rent")?.wallet).toBe("required");
    expect(item("Pre-sign review with your wallet")?.wallet).toBe("required");
    expect(item("Scan a wallet")?.wallet).toBe("optional");
    expect(item("Check a transaction")?.wallet).toBe("none");
    expect(item("Verify a Squads proposal")?.wallet).toBe("none");
    // Devnet-only and preview features say so.
    expect(item("Presign Guard")?.note).toMatch(/devnet/i);
    expect(item("Browser extension")?.note).toBeTruthy();
  });

  it("marks the current page, ignoring #sections and including subpages", () => {
    expect(isCurrent("/docs", "/docs#mcp")).toBe(true);
    expect(isCurrent("/demo/sign", "/demo")).toBe(true);
    expect(isCurrent("/demonstration", "/demo")).toBe(false);
    expect(isCurrent("/verify", "/")).toBe(false);
    expect(isCurrent(null, "/verify")).toBe(false);
  });
});
