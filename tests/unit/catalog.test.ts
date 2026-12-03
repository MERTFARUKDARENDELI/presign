import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RULE_CATALOG } from "@/lib/security/catalog";

/** Rule codes written literally in the signer-facing rule sources (dynamic prefixes are catalogued as patterns). */
function codesIn(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out = new Set<string>();
  for (const m of src.matchAll(/code: [`"]([A-Z][A-Z0-9_]*[A-Z0-9])(?=[:`"])/g)) out.add(m[1]);
  // privilegedSignal builds MS_PROGRAM_CLOSE / MS_ACCOUNT_REASSIGN from a ternary.
  for (const m of src.matchAll(/"(PROGRAM_CLOSE|ACCOUNT_REASSIGN)"/g)) out.add(`MS_${m[1]}`);
  return [...out];
}

const LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
const RULE_SOURCES = ["lib/security/rules/multisig.ts", "lib/security/rules/guard.ts", "lib/security/rules/transaction.ts", "lib/security/rules/transaction-extra.ts", "lib/security/rules/trade.ts", "lib/presign/message.ts", "lib/presign/domain.ts", "lib/presign/context-rules.ts", "lib/presign/received-tokens.ts", "lib/presign/recipient-history.ts"];

/** Literal severities each literal code is emitted with: `code: "X…", … severity: "LEVEL"` in one signal object. */
function emittedSeverities(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const f of RULE_SOURCES) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/code: [`"]([A-Z][A-Z0-9_]*[A-Z0-9])(?=[:`"])((?:(?!code: )[\s\S]){0,1200}?)severity: "(LOW|MEDIUM|HIGH|CRITICAL)"/g)) {
      if (!out.has(m[1])) out.set(m[1], new Set());
      out.get(m[1])!.add(m[3]);
    }
  }
  return out;
}

/** Levels a catalog severity text allows: the levels it names, or every level of a "LOW–HIGH" range; null when it is relative. */
function allowedLevels(text: string): Set<string> | null {
  const range = text.match(/(LOW|MEDIUM|HIGH|CRITICAL)\s*[–-]\s*(LOW|MEDIUM|HIGH|CRITICAL)/);
  if (range) return new Set(LEVELS.slice(LEVELS.indexOf(range[1] as never), LEVELS.indexOf(range[2] as never) + 1));
  const named = LEVELS.filter((l) => new RegExp(`\\b${l}\\b`).test(text));
  return named.length ? new Set(named) : null;
}

describe("rule catalog", () => {
  const catalogued = new Set(RULE_CATALOG.map((r) => r.code));

  it("documents every rule the multisig, guard, upgrade and transaction engines can emit", () => {
    const emitted = ["lib/security/rules/multisig.ts", "lib/security/rules/guard.ts", "lib/security/rules/transaction.ts", "lib/security/rules/transaction-extra.ts", "lib/security/rules/trade.ts", "lib/presign/message.ts", "lib/presign/domain.ts", "lib/presign/context-rules.ts", "lib/presign/received-tokens.ts", "lib/presign/recipient-history.ts"].flatMap(codesIn);
    expect(emitted.length).toBeGreaterThan(60);
    expect(emitted.filter((c) => !catalogued.has(c))).toEqual([]);
  });

  // Audit 2026-10-18 (SOL-025): the catalog said MS_VAULT_OUTFLOW came from the simulated execution while the rule
  // fires only when there is no simulation, and the test checked only that each code existed.
  it("states the severity each rule is actually emitted with", () => {
    const byCode = new Map(RULE_CATALOG.map((r) => [r.code, r]));
    const wrong: string[] = [];
    for (const [code, levels] of emittedSeverities()) {
      const entry = byCode.get(code);
      const allowed = entry ? allowedLevels(entry.severity) : null;
      if (!allowed) continue;
      for (const l of levels) if (!allowed.has(l)) wrong.push(`${code}: emitted ${l}, catalog says "${entry!.severity}"`);
    }
    expect(emittedSeverities().size).toBeGreaterThan(50);
    expect(wrong).toEqual([]);
  });

  it("describes MS_VAULT_OUTFLOW as the unsimulated fallback the rule implements", () => {
    const entry = RULE_CATALOG.find((r) => r.code === "MS_VAULT_OUTFLOW")!;
    expect(entry.when).toMatch(/could not be simulated/);
    expect(readFileSync("lib/security/rules/multisig.ts", "utf8")).toMatch(/const simulated = p\.effects\?\.success === true && p\.risk;[\s\S]{0,1600}?continue;[\s\S]{0,800}?MS_VAULT_OUTFLOW/);
  });

  it("has no duplicate or stale entries", () => {
    expect(catalogued.size).toBe(RULE_CATALOG.length);
    const sources = ["lib/security/rules/multisig.ts", "lib/security/rules/guard.ts", "lib/security/rules/transaction.ts", "lib/security/rules/transaction-extra.ts", "lib/security/rules/trade.ts", "lib/presign/message.ts", "lib/presign/domain.ts", "lib/presign/context-rules.ts", "lib/presign/received-tokens.ts", "lib/presign/recipient-history.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
    const literal = RULE_CATALOG.filter((r) => !/[*<]/.test(r.code)).map((r) => r.code);
    expect(literal.filter((c) => !sources.includes(c.replace(/^MS_(PROGRAM_CLOSE|ACCOUNT_REASSIGN)$/, "$1")))).toEqual([]);
  });
});
