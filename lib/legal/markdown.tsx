import type { ReactNode } from "react";

/**
 * A small Markdown renderer for the legal texts (docs/legal/*.md): headings, paragraphs, lists, simple tables, bold,
 * inline code and links. Every piece of text becomes a React text node, so HTML in a document is shown as text, never
 * run. A link is kept only for https:// or a site-relative path; any other target is shown as plain text.
 */

const safeHref = (url: string) => (/^https:\/\/[^\s"'<>]+$/.test(url) || /^\/(?!\/)[^\s"'<>]*$/.test(url) ? url : null);

/** **bold**, `code` and [text](url), in that order of precedence; anything else is text. */
export function inline(text: string, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyPrefix}-${k++}`;
    if (m[1] !== undefined) out.push(<strong key={key}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={key} className="rounded bg-zinc-900 px-1 text-zinc-200">{m[2]}</code>);
    else {
      const href = safeHref(m[4]);
      out.push(href ? <a key={key} href={href} className="underline underline-offset-4 hover:text-zinc-100" {...(href.startsWith("https://") ? { rel: "noreferrer", target: "_blank" } : {})}>{m[3]}</a> : m[3]);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function renderMarkdown(source: string): ReactNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = `b${k++}`;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,3}) (.+)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const cls = level === 1 ? "text-3xl font-bold" : level === 2 ? "mt-8 text-xl font-semibold" : "mt-6 text-lg font-semibold";
      // One level down: the site header holds the page's h1, and pages title themselves with h2.
      blocks.push(level === 1 ? <h2 key={key} className={cls}>{inline(h[2], key)}</h2> : level === 2 ? <h3 key={key} className={cls}>{inline(h[2], key)}</h3> : <h4 key={key} className={cls}>{inline(h[2], key)}</h4>);
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr>{head.map((c, j) => <th key={j} className="border-b border-zinc-700 p-2 font-medium">{inline(c, `${key}h${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((c, j) => <td key={j} className="border-b border-zinc-800 p-2 align-top">{inline(c, `${key}r${ri}c${j}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const listItem = /^(\s*)(-|\d+\.) (.+)$/;
    if (listItem.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && (listItem.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = listItem.exec(lines[i]);
        if (m) items.push(m[3]);
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i++;
      }
      const lis = items.map((t, j) => <li key={j}>{inline(t, `${key}l${j}`)}</li>);
      blocks.push(ordered ? <ol key={key} className="list-decimal space-y-1 pl-6">{lis}</ol> : <ul key={key} className="list-disc space-y-1 pl-6">{lis}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3} |\s*\||\s*(-|\d+\.) )/.test(lines[i])) para.push(lines[i++].trim());
    blocks.push(<p key={key}>{inline(para.join(" "), key)}</p>);
  }
  return blocks;
}
