// @vitest-environment jsdom
// Audit 2026-12-25 (PS-UI, PS-A11Y, PS-CWV, PS-UX): the rules every page of the site keeps, so a new page or a
// new component cannot quietly bring back pale text, a second <h1>, links only a color sets apart or a jumping footer.
import { globSync, readFileSync } from "node:fs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DriftCasePage from "@/app/case/drift/page";
import ConnectClient from "@/app/connect/ConnectClient";
import DashboardPage from "@/app/dashboard/page";
import DemoPage from "@/app/demo/page";
import DemoSignClient from "@/app/demo/sign/DemoSignClient";
import DocsPage from "@/app/docs/page";
import ExtensionReviewClient from "@/app/extension/review/ExtensionReviewClient";
import Home from "@/app/page";
import RulesPage from "@/app/rules/page";
import TradeGuardPage from "@/app/trade-guard/page";
import TransactionClient from "@/app/transaction/TransactionClient";
import VerifyClient from "@/app/verify/VerifyClient";
import YourDataPage from "@/app/your-data/page";
import SecurityHeader from "@/components/SecurityHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { buildDemoWalletScan } from "@/lib/demo/scenario";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({ publicKey: null, connected: false, wallets: [] }), useConnection: () => ({ connection: null }) }));
vi.mock("@/components/providers/WalletProviders", () => ({ CLIENT_CLUSTER: "devnet", CLIENT_CLUSTER_VALID: true, WALLET_ERROR_EVENT: "e" }));

let answers: Record<string, unknown>;
beforeEach(() => {
  answers = {};
  vi.stubGlobal("fetch", async (url: string) => {
    const data = answers[url];
    if (!data) return new Promise<Response>(() => {}); // still loading
    return new Response(JSON.stringify({ success: true, data, error: null }), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PAGES: Record<string, () => ReactNode> = {
  "/": () => <Home />,
  "/verify": () => <VerifyClient />,
  "/transaction": () => <TransactionClient />,
  "/trade-guard": () => <TradeGuardPage />,
  "/case/drift": () => <DriftCasePage />,
  "/docs": () => <DocsPage />,
  "/rules": () => <RulesPage />,
  "/dashboard": () => <DashboardPage />,
  "/demo (loading)": () => <DemoPage />,
  "/demo/sign": () => <DemoSignClient />,
  "/connect": () => <ConnectClient />,
  "/your-data": () => <YourDataPage />,
  "/extension/review": () => <ExtensionReviewClient />,
};
const levels = (root: ParentNode) => [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((h) => Number(h.tagName[1]));

function expectOutline(root: ParentNode) {
  const found = levels(root);
  expect(found.filter((l) => l === 1), `headings: ${found}`).toHaveLength(1);
  expect(found[0]).toBe(1);
  found.forEach((l, i) => expect(l - (found[i - 1] ?? 0), `level ${l} after ${found[i - 1]} (${found})`).toBeLessThanOrEqual(1));
}

describe.each(Object.entries(PAGES))("%s", (_, page) => {
  it("has one h1, its own title, and no skipped heading level (header and footer included)", () => {
    const { container } = render(<><SecurityHeader /><main>{page()}</main><SiteFooter /></>);
    expectOutline(container);
    expect(container.querySelector("main h1")).toBeTruthy(); // the logo is on every page: it is not this page's title
  });

  it("underlines links inside running text: color alone does not set them apart", () => {
    const { container } = render(<>{page()}</>);
    // In a sentence: words of the same line, not only an element of its own next to it.
    const inText = [...container.querySelectorAll("a")].filter((a) => [...a.parentElement!.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /[a-z]{2,}/i.test(n.textContent ?? "")));
    for (const a of inText) expect(a.className.split(" "), a.outerHTML.slice(0, 160)).toContain("underline");
  });

  it("lets a keyboard scroll every box that scrolls sideways", () => {
    const { container } = render(<>{page()}</>);
    for (const box of container.querySelectorAll(".overflow-x-auto")) {
      const reachable = box.matches("[tabindex='0']") || box.querySelector("a[href], button, input");
      expect(reachable, box.outerHTML.slice(0, 160)).toBeTruthy();
    }
  });
});

describe("/demo", () => {
  it("keeps one outline once the sample wallet is there", async () => {
    answers["/api/demo"] = { demo: true, scan: buildDemoWalletScan(), transaction: { risk: { signals: [] } }, transactionBase64: "" }; // its report is a later step
    const { container } = render(<><SecurityHeader /><DemoPage /></>);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Wallet security" })).toBeTruthy());
    expectOutline(container);
  });

  it("shows its title at once, before the sample wallet has loaded", () => {
    const { container } = render(<DemoPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Guided demo" })).toBeTruthy();
    expect(container.querySelector("[aria-busy='true']")).toBeTruthy();
  });
});

it("every page is at least a screen tall, so the footer stays below the fold while data loads", () => {
  expect(/<main [^>]*className="([^"]*)"/.exec(readFileSync("app/layout.tsx", "utf8"))?.[1].split(" ")).toContain("min-h-svh");
});

describe("the status pill", () => {
  const health = (over: object) => ({ cluster: "devnet", helius: true, publicRpcFallback: false, rugcheck: true, ai: "READY", ...over });
  const pill = async (over: object, text: RegExp) => {
    answers["/api/health"] = health(over);
    render(<SecurityHeader />);
    return (await waitFor(() => screen.getByText((_, el) => el?.tagName === "SPAN" && el.className.includes("rounded-full") && text.test(el.textContent ?? "")))).className;
  };
  it("is calm when nothing is wrong: an AI nobody asked yet, or one that is switched off, is said in words", async () => {
    for (const [ai, text] of [["CONFIGURED", /AI not used yet/], ["NOT_CONFIGURED", /AI off/]] as const) {
      const cls = await pill({ ai }, text);
      expect(cls).not.toMatch(/amber|emerald/); // not a warning, and not a claim that the AI works
      cleanup();
    }
    expect(await pill({}, /Devnet/i)).toMatch(/emerald/);
  });
  it("still warns when something is wrong", async () => {
    for (const [over, text] of [[{ ai: "INVALID_KEY" }, /AI key invalid/], [{ ai: "UNAVAILABLE" }, /AI unavailable/], [{ helius: false }, /Helius missing/], [{ helius: false, ai: "CONFIGURED" }, /Helius missing/]] as const) {
      expect(await pill(over, text)).toMatch(/amber/);
      cleanup();
    }
  });
  it("a server on its own RPC only has no Helius on purpose: no warning; an unusable address says the analysis is off (plan 2.3)", async () => {
    const own = { helius: false, rugcheck: false, ai: "NOT_CONFIGURED", onlyRpc: "OK" };
    expect(await pill(own, /AI off/)).not.toMatch(/amber|red/);
    expect(document.body.textContent).not.toContain("Helius missing");
    cleanup();
    expect(await pill({ ...own, onlyRpc: "INVALID" }, /RPC address misconfigured/)).toMatch(/red/);
  });
});

describe("colors", () => {
  const files = globSync("{app,components}/**/*.tsx").map((f) => ({ f: f.replaceAll("\\", "/"), text: readFileSync(f, "utf8") }));
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("quiet text reaches 4.5:1 on the page, on cards and on table heads", () => {
    const quiet = /--color-zinc-500:\s*(#[0-9a-f]{6})/i.exec(readFileSync("app/globals.css", "utf8"))?.[1];
    expect(quiet).toBeDefined();
    for (const background of ["#09090b", "#18181b", "#27272a"]) expect(contrast(quiet!, background), background).toBeGreaterThanOrEqual(4.5);
    // Darker grays are for borders and fills, never for words.
    expect(files.filter(({ text }) => /text-zinc-(600|700|800)/.test(text)).map(({ f }) => f)).toEqual([]);
  });

  it("pages use the brand tokens: no hard-coded color, and fuchsia only marks demo data", () => {
    expect(files.filter(({ f, text }) => f !== "app/layout.tsx" && /-\[#[0-9a-f]{3,8}\]/i.test(text)).map(({ f }) => f)).toEqual([]);
    const demo = ["app/demo/page.tsx", "components/ai/AiChat.tsx", "components/cleanup/CleanupDialog.tsx", "components/security/badges.tsx"];
    expect(files.filter(({ text }) => text.includes("fuchsia")).map(({ f }) => f).sort()).toEqual(demo);
  });
});
