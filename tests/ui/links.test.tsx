// @vitest-environment jsdom
// Audit 2026-12-25 (AUD-10): what a page is asked to look at travels after the #, which a browser never sends to the
// server, so wallet addresses and transactions stay out of its request logs. Older ?q= / ?input= links keep working.
import bs58 from "bs58";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TransactionClient from "@/app/transaction/TransactionClient";
import VerifyClient from "@/app/verify/VerifyClient";
import { SecurityTimeline } from "@/components/dashboard/SecurityTimeline";

vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({ publicKey: null }) }));
vi.mock("@/components/providers/WalletProviders", () => ({ CLIENT_CLUSTER: "devnet" }));

const MS = "2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88";
const WALLET = "So11111111111111111111111111111111111111112";
const SIG = bs58.encode(Buffer.alloc(64, 7));
const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
let answer: unknown;

beforeEach(() => {
  calls.length = 0;
  answer = null; // the pages show an error; these tests are about what was asked, and where it was written
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? "null")) });
    return new Response(JSON.stringify(answer ? { success: true, data: answer, error: null } : { success: false, data: null, error: { code: "X", message: "refused" } }), { status: answer ? 200 : 400 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const open = (path: string, page: React.ReactNode) => {
  window.history.replaceState(null, "", path);
  // Strict mode runs effects twice in development: the link must still be opened once, whole.
  render(<StrictMode>{page}</StrictMode>);
};
const address = () => window.location.pathname + window.location.search + window.location.hash;
const follow = async (hash: string) => {
  await act(async () => {
    window.location.hash = hash;
    await new Promise((r) => setTimeout(r, 20));
  });
};

describe("/verify", () => {
  const q = encodeURIComponent(`${MS} #7`);
  it.each([["new link", `/verify#q=${q}&signer=${WALLET}`], ["older link", `/verify?q=${q}&signer=${WALLET}`]])("%s: inspected at once; the address keeps the proposal after the #, never the member", async (_, link) => {
    open(link, <VerifyClient />);
    await waitFor(() => expect(calls).toEqual([{ url: "/api/multisig/inspect", body: { input: `${MS} #7`, signer: WALLET } }]));
    expect((screen.getByLabelText(/Your member address/) as HTMLInputElement).value).toBe(WALLET);
    expect(window.location.search).toBe("");
    expect(new URLSearchParams(window.location.hash.slice(1)).get("q")).toBe(`${MS} #7`);
    expect(address()).not.toContain(WALLET);
  });

  it("a second link opened in the same tab is inspected; a jump to a section of the page is not a link", async () => {
    open(`/verify#q=${MS}`, <VerifyClient />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await follow("#ai-explanation");
    expect(calls).toHaveLength(1);
    await follow(`#q=${MS}`); // Back, to the address the page wrote itself
    expect(calls).toHaveLength(1);
    await follow(`#q=${q}`);
    expect(calls.map((c) => c.body.input)).toEqual([MS, `${MS} #7`]);
  });
});

describe("/transaction", () => {
  it.each([["new link", `/transaction#input=${SIG}&wallet=${WALLET}`], ["older link", `/transaction?input=${SIG}&wallet=${WALLET}`]])("%s: analyzed at once; the address keeps the public signature after the #, never the wallet", async (_, link) => {
    open(link, <TransactionClient />);
    await waitFor(() => expect(calls).toEqual([{ url: "/api/transaction/analyze", body: { input: SIG, walletAddress: WALLET } }]));
    expect(address()).toBe(`/transaction#input=${SIG}`);
  });

  it("a transaction that is not on chain is never left in the address, whether it came by link or was pasted", async () => {
    open(`/transaction?input=${encodeURIComponent("AQID+/==")}`, <TransactionClient />);
    await waitFor(() => expect(calls.map((c) => c.body.input)).toEqual(["AQID+/=="]));
    expect(address()).toBe("/transaction");
    await follow(`#input=${encodeURIComponent("AQID+/==")}`); // the same link once more
    expect(address()).toBe("/transaction");
    fireEvent.change(screen.getByLabelText("Transaction or signature"), { target: { value: SIG } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    await waitFor(() => expect(address()).toBe(`/transaction#input=${SIG}`));
    await waitFor(() => expect((screen.getByRole("button", { name: "Analyze" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("Transaction or signature"), { target: { value: "AQIDBA==" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    await waitFor(() => expect(address()).toBe("/transaction"));
  });
});

it("the dashboard's timeline asks for the history in the request body and links with the wallet after the #", async () => {
  answer = { items: [{ signature: SIG, slot: 1, blockTime: null, event: { kind: "MEMO", label: "Memo", evidence: [] } }] };
  render(<SecurityTimeline address={WALLET} />);
  const link = await screen.findByRole("link", { name: "Analyze" });
  expect(link.getAttribute("href")).toBe(`/transaction#input=${SIG}&wallet=${WALLET}`);
  expect(calls).toEqual([{ url: "/api/wallet/history", body: { address: WALLET, limit: 15 } }]);
});
