import { describe, expect, it } from "vitest";
import { decisionOverview } from "@/lib/presign/decision-overview";

/**
 * The homepage's "How it works" table (components/home/DecisionTable.tsx) is generated from the
 * engine's own gate and decision functions. These checks pin what it must keep saying: the
 * automated gate stays fail-closed, a person may override HIGH / CRITICAL only after an explicit
 * confirmation, and a request Presign cannot verify gets no "sign anyway".
 */
describe("the homepage's decision table is the engine's own answer", () => {
  const rows = decisionOverview();
  const row = (key: string) => rows.find((r) => r.key === key)!;

  it("keeps the automated gate fail-closed", () => {
    expect(row("HIGH").gate).toBe("block");
    expect(row("CRITICAL").gate).toBe("block");
    expect(row("MEDIUM").gate).toBe("require_human_review");
    expect(row("UNKNOWN").gate).toBe("require_human_review");
    // Missing data is never "no known risk".
    expect(row("incomplete").gate).toBe("require_human_review");
  });

  it("lets a person override HIGH and CRITICAL only after an explicit confirmation", () => {
    for (const key of ["HIGH", "CRITICAL"]) {
      expect(row(key).decision.userCanOverride).toBe(true);
      expect(row(key).decision.requiredConfirmation).toBe("EXPLICIT_OVERRIDE");
      expect(row(key).decision.recommendedAction).toBe("DO_NOT_SIGN");
    }
  });

  it("offers no 'sign anyway' for a request that cannot be verified", () => {
    const d = row("unverifiable").decision;
    expect(d.technicalValidation).toBe("UNVERIFIABLE");
    expect(d.userCanOverride).toBe(false);
    expect(d.primaryActionLabel).toBeNull();
    expect(row("unverifiable").gate).toBeNull();
  });

  it("never offers a plain 'sign' for an incomplete analysis", () => {
    expect(row("incomplete").decision.primaryActionLabel).toBe("Continue anyway");
    expect(row("UNKNOWN").decision.primaryActionLabel).toBe("Continue anyway");
  });
});
