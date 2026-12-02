import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TermsPage from "@/app/terms/page";
import { LEGAL_DOCUMENTS, parseLegalText, publishedLegalLinks, publishedLegalText, type LegalSlug, type LegalText } from "@/lib/legal/documents";
import { renderMarkdown } from "@/lib/legal/markdown";
import { LEGAL_TEXTS } from "@/lib/legal/texts.generated";

// Plans A4-03, A4-04: legal texts are edited as Markdown, published only when final, and rendered without running
// anything a document contains. Regenerate the bundled copy after editing the Markdown:
//   UPDATE_LEGAL=1 npx vitest run tests/unit/legal.test.tsx
const ROOT = path.resolve(import.meta.dirname, "../..");
const GENERATED = path.join(ROOT, "lib", "legal", "texts.generated.ts");
const html = (nodes: React.ReactNode) => renderToStaticMarkup(<>{nodes}</>);

function generated(): string {
  const texts: Record<string, LegalText> = {};
  for (const [slug, d] of Object.entries(LEGAL_DOCUMENTS)) {
    const t = parseLegalText(readFileSync(path.join(ROOT, d.file), "utf8"));
    if (!t) throw new Error(`${d.file}: missing front matter or a status other than draft/final`);
    texts[slug] = t;
  }
  return [
    "// Generated from docs/legal/*.md by tests/unit/legal.test.tsx (UPDATE_LEGAL=1). Edit the Markdown, not this file.",
    'import type { LegalText } from "./documents";',
    "",
    `export const LEGAL_TEXTS: Partial<Record<"terms" | "privacy" | "kvkk", LegalText>> = ${JSON.stringify(texts, null, 2)};`,
    "",
  ].join("\n");
}

describe("legal texts (plans A4-03, A4-04)", () => {
  it("the bundled copy is exactly the Markdown sources", () => {
    const want = generated();
    if (process.env.UPDATE_LEGAL === "1") writeFileSync(GENERATED, want);
    expect(readFileSync(GENERATED, "utf8").replace(/\r\n/g, "\n")).toBe(want);
  });

  it("front matter decides the status; anything but draft or final is refused", () => {
    expect(parseLegalText("---\nstatus: final\nupdated: 2026-12-02\n---\n\n# Terms\n\nText")).toEqual({ status: "final", title: "Terms", updated: "2026-12-02", body: "# Terms\n\nText" });
    expect(parseLegalText("---\r\nstatus: draft\r\ntitle: T\r\n---\r\nx")?.status).toBe("draft");
    for (const bad of ["# No front matter", "---\nstatus: published\n---\nx", "---\nupdated: x\n---\nx"]) expect(parseLegalText(bad)).toBeNull();
  });

  it("a draft has no page and no footer link; a final text has both", () => {
    const draft = { status: "draft", title: "Terms", updated: "", body: "# Terms" } as const;
    const final = { ...draft, status: "final" } as const;
    expect(publishedLegalText("terms", { terms: draft })).toBeNull();
    expect(publishedLegalLinks({ terms: draft, privacy: draft, kvkk: draft })).toEqual([]);
    expect(publishedLegalText("terms", { terms: final })).toEqual(final);
    expect(publishedLegalLinks({ terms: final, privacy: draft })).toEqual([{ href: "/terms", label: "Terms of Use" }]);
  });

  it("while the texts are drafts, their pages answer 404", () => {
    for (const slug of Object.keys(LEGAL_DOCUMENTS) as LegalSlug[]) if (LEGAL_TEXTS[slug]?.status === "draft") expect(publishedLegalText(slug)).toBeNull();
    if (LEGAL_TEXTS.terms?.status === "draft") expect(() => TermsPage()).toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });

  it("renders headings, lists, tables, bold, code and safe links", () => {
    const out = html(renderMarkdown("# Title\n\n## Part\n\nSome **bold** and `code`, a [link](https://example.com/x) and a [page](/privacy).\n\n- one\n- two\n\n1. first\n2. second\n\n| A | B |\n|---|---|\n| a1 | b1 |"));
    // One level down: the site header holds the page's h1.
    expect(out).not.toContain("<h1");
    expect(out).toMatch(/<h2[^>]*>Title<\/h2>/);
    expect(out).toMatch(/<h3[^>]*>Part<\/h3>/);
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toMatch(/<code[^>]*>code<\/code>/);
    expect(out).toMatch(/<a href="https:\/\/example.com\/x"[^>]*rel="noreferrer"/);
    expect(out).toMatch(/<a href="\/privacy"/);
    expect(out).toMatch(/<ul[^>]*><li>one<\/li><li>two<\/li><\/ul>/);
    expect(out).toMatch(/<ol[^>]*><li>first<\/li><li>second<\/li><\/ol>/);
    expect(out).toMatch(/<th[^>]*>A<\/th>[\s\S]*<td[^>]*>b1<\/td>/);
  });

  it("nothing in a document runs: HTML is text, and only https or site links are links", () => {
    const out = html(renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [y](//evil.example) [z](http://plain.example) [w](data:text/html,1)'));
    expect(out).not.toMatch(/<script|<img|href="javascript|href="\/\/|href="http:|href="data:/);
    expect(out).toContain("&lt;script&gt;");
  });

  it("every legal text renders without error", () => {
    for (const d of Object.values(LEGAL_DOCUMENTS)) {
      const t = parseLegalText(readFileSync(path.join(ROOT, d.file), "utf8"))!;
      expect(html(renderMarkdown(t.body)).length, d.file).toBeGreaterThan(500);
    }
  });
});
