// @vitest-environment jsdom
// The /trade-guard page (its results are checked against the engine in tests/unit/trade-guard-results.test.ts):
// it renders every scenario with level and gate in words, and the signature box only ever links a real signature.
import bs58 from "bs58";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TradeGuardPage from "@/app/trade-guard/page";
import { SignatureBox, transactionLink } from "@/app/trade-guard/SignatureBox";
import { TRADE_GUARD_DEMO } from "@/lib/trade/demo-results";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const SIG = bs58.encode(Buffer.alloc(64, 7));

afterEach(() => {
  cleanup();
  push.mockReset();
});

describe("the page", () => {
  it("renders each scenario with its level and gate in words, not color alone", () => {
    render(<TradeGuardPage />);
    for (const s of TRADE_GUARD_DEMO) {
      const panel = screen.getByRole("region", { name: new RegExp(s.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
      expect(within(panel).getByText("Before Trade Guard")).toBeTruthy();
      expect(within(panel).getAllByText(/Automation blocked|A person must review|No known risk/).length).toBeGreaterThanOrEqual(2);
      for (const sig of s.after.signals) expect(within(panel).getAllByText(sig.title).length).toBeGreaterThan(0);
    }
  });

  it("links the executed scenarios to a live analysis, and says which venues it reads, and which it does not decode", () => {
    render(<TradeGuardPage />);
    const live = screen.getAllByRole("link", { name: /Analyze this transaction live/ });
    expect(live).toHaveLength(TRADE_GUARD_DEMO.filter((s) => s.signature).length);
    for (const a of live) expect(transactionLink(decodeURIComponent(a.getAttribute("href")!.split("input=")[1]))).toBe(a.getAttribute("href"));
    const note = screen.getByText(/Orders are decoded for/).textContent;
    expect(note).toMatch(/Orders on Phoenix Perps, Phoenix Perps \(beta\), Phoenix Ember \(USDC swap\), Phoenix Flight \(order proxy\) and DFlow order router are read too, but those programs are not verified/);
    expect(note).toMatch(/World prediction market is recognized by address but not decoded yet/);
    expect(screen.getByRole("heading", { name: `${TRADE_GUARD_DEMO.length} requests from mainnet data, before and after` })).toBeTruthy();
  });
});

describe("the signature box", () => {
  it("opens /transaction with a valid signature", () => {
    render(<SignatureBox />);
    fireEvent.change(screen.getByLabelText("Transaction signature"), { target: { value: `  ${SIG} ` } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(push).toHaveBeenCalledWith(`/transaction?input=${SIG}`);
  });

  it("refuses anything else and says why; nothing is navigated to", () => {
    render(<SignatureBox />);
    for (const bad of ["", "hello", `${SIG}0`, "https://evil.example/?x=1", `${SIG.slice(0, 60)}&wallet=x`, "0".repeat(88)]) {
      fireEvent.change(screen.getByLabelText("Transaction signature"), { target: { value: bad } });
      fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
      expect(screen.getByRole("alert").textContent).toMatch(/not a Solana transaction signature/);
      expect(transactionLink(bad)).toBeNull();
    }
    expect(push).not.toHaveBeenCalled();
  });
});
