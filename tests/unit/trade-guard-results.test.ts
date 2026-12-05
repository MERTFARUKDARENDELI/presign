import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { TRADE_GUARD_DEMO } from "@/lib/trade/demo-results";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { buildTradeGuardScenarios, DEMO_WORLD_BUY, toDemoView, withDFlowSlippage } from "@/scripts/demo/trade-guard-scenarios";
import dflow from "../fixtures/dflow-2026-12-05.json";

// The /trade-guard page shows lib/trade/demo-results.json: the demo scenarios as the engine rates them now, never
// hand-written verdicts. Regenerate after a rule change: UPDATE_TRADE_GUARD_DEMO=1 npx vitest run tests/unit/trade-guard-results.test.ts
const FILE = path.resolve(import.meta.dirname, "../../lib/trade/demo-results.json");

describe("the page's results", () => {
  it("are exactly what the engine says about the scenarios now", () => {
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
    // Phoenix: the risk rules alone leave it to a person; the operator's venue list blocks it.
    expect(by["agent-wrong-venue"].withoutPolicy).toMatchObject({ level: "LOW", gate: "require_human_review" });
    expect(by["agent-wrong-venue"].after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(by["agent-wrong-venue"].after.signals.map((s) => s.code)).toContain("POLICY_tradingVenues");
    // DFlow: 100% slippage is read from the bytes and blocks automation.
    expect(by["swap-any-output"].before).toMatchObject({ level: "LOW", gate: "require_human_review" });
    expect(by["swap-any-output"].after).toMatchObject({ level: "HIGH", gate: "block" });
    expect(by["swap-any-output"].after.signals.find((s) => s.code.startsWith("DFLOW_HIGH_SLIPPAGE"))?.severity).toBe("HIGH");
  });
});

describe("the DFlow slippage variant", () => {
  it("changes the slippage field and nothing else of the real World buy, and leaves no signature", () => {
    const real = (dflow.transactions as Record<string, { transactionBase64: string; loadedAddresses: { writable: string[]; readonly: string[] } }>)[DEMO_WORLD_BUY];
    const read = (base64: string) => {
      const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
      const d = decodeTransaction(tx, { loadedAddresses: real.loadedAddresses });
      return { tx, swap: d.trades?.find((t) => t.kind === "dflow-swap") };
    };
    const before = read(real.transactionBase64);
    const after = read(withDFlowSlippage(real.transactionBase64, 10_000));
    expect(before.swap).toMatchObject({ slippageBps: 800, legMinimums: false });
    expect(after.swap).toEqual({ ...before.swap, slippageBps: 10_000, minOutRaw: "0" });
    expect(after.tx.signatures.every((s) => s.every((b) => b === 0))).toBe(true);
    // Only two bytes of the message differ.
    const a = Buffer.from(before.tx.message.serialize());
    const b = Buffer.from(after.tx.message.serialize());
    expect(a.length).toBe(b.length);
    expect([...a].filter((x, i) => x !== b[i])).toHaveLength(2);
  });
});

