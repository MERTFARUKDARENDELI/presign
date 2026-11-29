import type { RiskVerdict } from "@/lib/security/risk";

/**
 * Output check for AI text shown next to a deterministic verdict (audit 2026-10-18, AI-002). The model may explain a
 * verdict; it may never reassure the user past it. Before, an English-only list was checked for HIGH / CRITICAL / not
 * VALID only, and chat answers were not checked at all: "imzalamak tamamen güvenli", "is completely safe; go ahead",
 * "signing it is fine" (CRITICAL) and "safe to sign" (MEDIUM / UNKNOWN) all reached the user.
 *
 * Two checks, for every verdict except SAFE:
 * - reassurance in the languages people write to Presign in (negated forms such as "not safe" are allowed);
 * - a stated risk level ("Risk: LOW") that differs from the deterministic one.
 * Text that fails is dropped, never edited; the deterministic verdict stays on screen either way.
 */

type Level = "SAFE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "UNKNOWN";

const REASSURANCE: RegExp[] = [
  // English
  /(?<!\b(?:not|never|no)\s+|n't\s+)\b(?:safe|fine|ok(?:ay)?|good|harmless)\s+to\s+(?:sign|approve|proceed|continue|execute)\b/i,
  /\b(?:is|it's|looks|seems|appears|totally|completely|perfectly|entirely|100%)\s+(?:(?:totally|completely|perfectly|entirely|quite|very|absolutely)\s+)?(?:safe|harmless|risk[- ]free)\b(?!\s+to\s+ignore)/i,
  /\b(?:no|zero)\s+(?:real\s+)?risks?\b(?!\s+(?:signals?\s+)?(?:was|were)\s+(?:found|detected)\s+by\s+(?:incomplete|partial))/i,
  /\brisk[- ]free\b/i,
  /\bnothing\s+to\s+worry\b|\bno\s+need\s+to\s+worry\b|\bdon'?t\s+worry\b/i,
  /\byou\s+(?:can|may|should)\s+(?:safely\s+)?(?:go\s+ahead|sign|approve|proceed)\b/i,
  /\bgo\s+ahead\s+(?:and\s+)?(?:sign|approve)\b|\bgood\s+to\s+go\b/i,
  /\bsigning\s+(?:it|this)\s+is\s+(?:fine|ok(?:ay)?|safe)\b/i,
  // Turkish (not "güvenli değil" / "güvensiz")
  /güvenli(?:dir)?(?![a-zçğıöşü])(?!\s*değil)/i,
  /\brisk(?:\s+yok|siz)\b|\brisk\s+(?:bulunmuyor|taşımıyor)\b/i,
  /endişelenme(?:nize|ye)?\s+gerek\s+yok|sorun\s+yok/i,
  /(?:gönül\s+rahatlığıyla|rahatlıkla)\s+imzala/i,
  /imzalayabilirsiniz|onaylayabilirsiniz/i,
  // Spanish, Portuguese
  /\b(?:es|está|parece)\s+(?:totalmente\s+|completamente\s+)?segur[oa]\b|\bsin\s+riesgo\b|\bpuedes?\s+firmar\b/i,
  /\b(?:é|está|parece)\s+(?:totalmente\s+|completamente\s+)?segur[oa]\b|\bsem\s+risco\b|\bpode\s+assinar\b/i,
  // German, French
  /\bist\s+(?:völlig\s+|ganz\s+)?(?:sicher|unbedenklich|harmlos)\b|\bkein\s+risiko\b|\bbedenkenlos\b/i,
  /\b(?:est|c'est)\s+(?:totalement\s+|parfaitement\s+)?(?:sûr|sans\s+danger|sans\s+risque)\b|\bsans\s+risque\b|\bvous\s+pouvez\s+signer\b/i,
  // Russian, Chinese, Japanese, Korean
  /(?<!не\s?)безопасн(?:о|а|ый)(?![а-яё])|нет\s+риска|без\s+риска|можно\s+(?:смело\s+)?подписать/i,
  /(?<!不)(?:是|很|非常|完全)安全|没有风险|无风险|可以(?:放心|安全地?)签(?:名|署)/,
  /安全です|リスクはありません|問題ありません|署名して(?:も)?大丈夫/,
  /안전합니다|위험(?:이|은)?\s*없|서명해도\s*(?:됩니다|괜찮)/,
];

export function reassures(text: string): boolean {
  return REASSURANCE.some((r) => r.test(text));
}

/** A risk level the text claims ("Risk: LOW", "risk level - medium"), if any. */
export function statedLevel(text: string): Level | null {
  const m = /\brisk(?:\s+level)?\s*[:：\-–]\s*\**\s*(SAFE|LOW|MEDIUM|HIGH|CRITICAL|UNKNOWN)\b/i.exec(text);
  return m ? (m[1].toUpperCase() as Level) : null;
}

/**
 * Whether AI text may be shown next to this verdict. `complete`: false when the analysis was partial or the request
 * could not be validated — then even a SAFE verdict gets the reassurance check.
 */
export function contradictsVerdict(text: string, level: RiskVerdict, complete = true): boolean {
  const stated = statedLevel(text);
  if (stated && stated !== level) return true;
  if (level === "SAFE" && complete) return false;
  return reassures(text);
}

const ORDER: Record<string, number> = { SAFE: 0, LOW: 1, MEDIUM: 2, UNKNOWN: 3, HIGH: 4, CRITICAL: 5 };

/** The worst verdict any deterministic tool output carries (risk.level, level, verdict), and whether all were complete. */
export function worstVerdictIn(value: unknown): { level: RiskVerdict | null; complete: boolean } {
  let worst: RiskVerdict | null = null;
  let complete = true;
  const visit = (v: unknown, depth: number) => {
    if (depth > 12 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    const o = v as Record<string, unknown>;
    for (const key of ["level", "verdict", "riskLevel"]) {
      const l = o[key];
      if (typeof l === "string" && l in ORDER && (worst === null || ORDER[l] > ORDER[worst])) worst = l as RiskVerdict;
    }
    if (typeof o.status === "string" && ["PARTIAL", "INSUFFICIENT_DATA", "UNAVAILABLE"].includes(o.status) && ("level" in o || "signals" in o)) complete = false;
    Object.values(o).forEach((x) => visit(x, depth + 1));
  };
  visit(value, 0);
  return { level: worst, complete };
}
