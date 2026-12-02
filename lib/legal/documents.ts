import { LEGAL_TEXTS } from "./texts.generated";

/**
 * Presign's legal texts (plans A4-03, A4-04). The source is `docs/legal/*.md`, plain Markdown for legal review; their
 * text reaches the app through `texts.generated.ts`, which tests/unit/legal.test.tsx keeps identical to them
 * (regenerate: UPDATE_LEGAL=1 npx vitest run tests/unit/legal.test.tsx).
 *
 * A text is published only when its front matter says `status: final`: its page renders and the footer links it. A
 * draft is a 404, so no draft goes live through a merge. The owner sets `final` after the lawyer's review.
 */
export const LEGAL_DOCUMENTS = {
  terms: { file: "docs/legal/terms.md", href: "/terms", label: "Terms of Use" },
  privacy: { file: "docs/legal/privacy.md", href: "/privacy", label: "Privacy and cookies" },
  kvkk: { file: "docs/legal/kvkk-aydinlatma.md", href: "/privacy/kvkk", label: "KVKK aydınlatma metni" },
} as const;

export type LegalSlug = keyof typeof LEGAL_DOCUMENTS;

export interface LegalText {
  status: "draft" | "final";
  title: string;
  updated: string;
  body: string;
}

/** Front matter (`---` / `key: value` lines / `---`) and the Markdown after it; null when the front matter is missing or its status is not draft/final. */
export function parseLegalText(source: string): LegalText | null {
  const text = source.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  if (meta.status !== "draft" && meta.status !== "final") return null;
  const body = text.slice(m[0].length).trim();
  const title = meta.title || /^# (.+)$/m.exec(body)?.[1] || "";
  return { status: meta.status, title, updated: meta.updated ?? "", body };
}

type Texts = Partial<Record<LegalSlug, LegalText>>;

/** The text of a published document, or null while it is a draft (or missing). */
export function publishedLegalText(slug: LegalSlug, texts: Texts = LEGAL_TEXTS): LegalText | null {
  const t = texts[slug];
  return t && t.status === "final" ? t : null;
}

/** Footer links: only the documents that are published. */
export function publishedLegalLinks(texts: Texts = LEGAL_TEXTS): Array<{ href: string; label: string }> {
  return (Object.keys(LEGAL_DOCUMENTS) as LegalSlug[]).filter((s) => publishedLegalText(s, texts)).map((s) => ({ href: LEGAL_DOCUMENTS[s].href, label: LEGAL_DOCUMENTS[s].label }));
}
