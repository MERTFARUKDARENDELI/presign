// @vitest-environment jsdom
// What a guardian reads on a scheduled action: whether it can still execute decides whether a veto is needed.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuardActionReport, GuardOverviewView } from "@/components/guard/GuardViews";
import type { GuardActionInspection, GuardOverview } from "@/lib/guard/types";
import { key } from "../helpers/fixtures";

vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({ publicKey: null, signTransaction: undefined }) }));

const [GUARD, ACTION, M1] = [key(1), key(2), key(3)].map((k) => k.toBase58());
const now = Math.floor(Date.now() / 1000);
const risk = { level: "LOW", score: 10, category: "proposal", status: "COMPLETE", signals: [], evidence: [], sources: [], analyzedAt: new Date().toISOString() };

function inspection(over: { status?: string; neverExecutes?: string | null; instructions?: unknown[]; expiresAt?: string | null } = {}): GuardActionInspection {
  const instructions = over.instructions ?? [{ programId: M1, accounts: [], data: [] }];
  return {
    guard: GUARD, address: ACTION, guardAccount: { guardians: [M1] }, neverExecutes: over.neverExecutes ?? null, risk, gate: "no_known_risk",
    action: { index: "5", status: over.status ?? "Pending", eta: String(now - 60), expiresAt: over.expiresAt === undefined ? "1800000000" : over.expiresAt, vetoedBy: null, memo: "", instructions },
    scheduled: { privileged: [], decoded: { instructions: [] } },
  } as unknown as GuardActionInspection;
}
const show = (i: GuardActionInspection) => render(<GuardActionReport inspection={i} onChanged={() => {}} />);

afterEach(cleanup);

describe("a scheduled Guard action on the page", () => {
  it("a live action can be vetoed and shows its execution window", () => {
    show(inspection());
    expect(screen.getByText(/anyone can execute it now/)).toBeTruthy();
    expect(screen.getByText(/and before 2027-01-15 08:00 UTC/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Veto this action/ })).toBeTruthy();
  });

  it("a version 1 action, which does not expire, claims no end", () => {
    show(inspection({ expiresAt: null }));
    expect(screen.queryByText(/and before/)).toBeNull();
  });

  it("an action that can no longer execute says so and offers no veto or execute", () => {
    show(inspection({ neverExecutes: "expired" }));
    expect(screen.getByText("This action can no longer execute.")).toBeTruthy();
    expect(screen.queryByText(/anyone can execute it now/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Veto|Execute/ })).toBeNull();
  });

  it("a closed action shows its outcome and where its contents are", () => {
    show(inspection({ status: "Expired", instructions: [] }));
    expect(screen.getByText("This action never executed and no longer can.")).toBeTruthy();
    expect(screen.getByText(/in the transaction that scheduled it/)).toBeTruthy();
  });

  it("the list does not call a dead action executable", () => {
    const row = (index: string, neverExecutes: string | null) => ({ address: index, index, status: "Pending", eta: String(now - 60), neverExecutes, memo: "", vetoedBy: null, instructions: 1 });
    const overview = { guard: GUARD, guardSigner: ACTION, account: { delaySeconds: 3_600, guardians: [M1], proposer: ACTION }, posture: risk, closedActions: [], cluster: "devnet", actions: [row("2", null), row("1", "config-changed"), row("0", "expired")] };
    render(<GuardOverviewView overview={overview as unknown as GuardOverview} onInspect={() => {}} />);
    expect(screen.getAllByText("executable now")).toHaveLength(1);
    expect(screen.getAllByText("Cannot execute")).toHaveLength(2);
    expect(screen.getByText("configuration changed")).toBeTruthy();
    expect(screen.getByText("its time has passed")).toBeTruthy();
  });
});
