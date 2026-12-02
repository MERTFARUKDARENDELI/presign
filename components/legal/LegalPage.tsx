import type { LegalText } from "@/lib/legal/documents";
import { renderMarkdown } from "@/lib/legal/markdown";

/** A published legal text (plans A4-03, A4-04), rendered from its Markdown source. */
export function LegalPage({ text, lang }: { text: LegalText; lang?: string }) {
  return (
    <article lang={lang} className="max-w-3xl space-y-4 leading-7 text-zinc-300">
      {renderMarkdown(text.body)}
      {text.updated ? <p className="pt-4 text-xs text-zinc-500">Last updated: {text.updated}</p> : null}
    </article>
  );
}
