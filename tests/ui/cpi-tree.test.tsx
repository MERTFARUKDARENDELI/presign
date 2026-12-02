// @vitest-environment jsdom
// Plan A5-02: the CPI list shows how deep each call runs, in text (not spacing alone) and indented, up to eight levels.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cpiDepth, InnerInstructionList } from "@/components/transaction/InstructionList";
import type { DecodedInstruction } from "@/lib/transaction/types";

afterEach(cleanup);

const ix = (index: number, stackHeight: number | null | undefined): DecodedInstruction => ({
  index,
  programId: "11111111111111111111111111111111",
  programName: "System Program",
  programTrust: "core",
  type: `system:call${index}`,
  parsed: true,
  accounts: [],
  info: {},
  dataLength: 0,
  parentIndex: 0,
  stackHeight,
});

describe("CPI call depth in the report", () => {
  it("reads depth from the stack height: 2 → 1, 9 → 8; none when RPC gave no valid height", () => {
    expect([2, 9, 1, null, undefined, 2.5].map((h) => cpiDepth(ix(0, h)))).toEqual([1, 8, null, null, null, null]);
  });

  it("labels every level and indents deeper calls, the eighth still within a capped margin", () => {
    render(<InnerInstructionList instructions={Array.from({ length: 8 }, (_, i) => ix(i, i + 2))} />);
    for (let depth = 1; depth <= 8; depth++) {
      const item = screen.getByText(`system:call${depth - 1}`).closest("li")!;
      expect(item.textContent).toContain(`depth ${depth}`);
      expect(item.style.marginLeft).toBe(depth === 1 ? "" : `${(depth - 1) * 0.75}rem`);
    }
  });

  it("says nothing about depth when it is unknown", () => {
    render(<InnerInstructionList instructions={[ix(0, null)]} />);
    const item = screen.getByText("system:call0").closest("li")!;
    expect(item.textContent).not.toContain("depth");
    expect(item.style.marginLeft).toBe("");
  });
});
