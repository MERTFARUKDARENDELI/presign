import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TRADE_GUARD_DEMO } from "@/lib/trade/demo-results";
import { buildTradeGuardScenarios, toDemoView } from "@/scripts/demo/trade-guard-scenarios";

// The /trade-guard page shows lib/trade/demo-results.json: the demo scenarios as the engine rates them now, never
// hand-written verdicts. Regenerate after a rule change: UPDATE_TRADE_GUARD_DEMO=1 npx vitest run tests/unit/trade-guard-results.test.ts
const FILE = path.resolve(import.meta.dirname, "../../lib/trade/demo-results.json");

describe("the page's results", () => {
  it("are exactly what the engine says about the four scenarios now", () => {
    const generated = `${JSON.stringify(buildTradeGuardScenarios().map(toDemoView), null, 2)}\n`;
    if (process.env.UPDATE_TRADE_GUARD_DEMO === "1") writeFileSync(FILE, generated);
    expect(readFileSync(FILE, "utf8").replace(/\r\n/g, "\n")).toBe(generated);
  });

  it("show the before and after the demo claims", () => {
    const by = Object.fromEntries(TRADE_GUARD_DEMO.map((s) => [s.id, s]));
    expect(by["honest-order"].after).toMatchObject({ level: "LOW", gate: "no_known_risk" });
    expect(by["hidden-approval"].after).toMatchObject({ level: "CRITICAL", gate: "block" });
    expect(by["leverage-100x"].before).toMatchObject({ level: "LOW", gate: "require_human_review" });
    expect(by["leverage-100x"].after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(by["agent-over-limit"].withoutPolicy).toMatchObject({ gate: "no_known_risk" });
    expect(by["agent-over-limit"].after.gate).toBe("block");
    expect(by["agent-over-limit"].policy).toContain("at most $10 per bet");
  });
});

