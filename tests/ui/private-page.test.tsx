// @vitest-environment jsdom
// /private (plan 2.1): the box for a transaction appears only after the page is locked to the RPC provider and the lock
// was tested. The engine and the browser's enforcement are stand-ins here; both are real in scripts/e2e/private-mode.mjs.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PrivateClient from "@/app/private/PrivateClient";
import { lockPage, lockPolicy } from "@/lib/client/private-lock";

const URL_WITH_KEY = "https://rpc.customer.example/?api-key=test-only";
const connect = vi.fn();
const analyze = vi.fn();
const load = async () => ({ connect, analyze });

/** The browser: with `enforced`, a request the added policy forbids fails and is reported, as Chrome does. */
function browser({ enforced = true, reported = true, online = true } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    if (enforced && document.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
      if (reported) queueMicrotask(() => document.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), { effectiveDirective: "connect-src", disposition: "enforce", blockedURI: url })));
      throw new TypeError("Failed to fetch");
    }
    if (!online) throw new TypeError("Failed to fetch");
    return new Response("{}");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const field = () => screen.queryByLabelText("Transaction or signature");
async function connectTo(address: string) {
  fireEvent.change(screen.getByLabelText("RPC address"), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: /Connect and lock/ }));
  // Until there is an answer: the locked page (its field) or a refusal (an alert). The lock's own test takes up to a second.
  await waitFor(() => expect(field() ?? screen.queryByRole("alert")).not.toBeNull(), { timeout: 8_000 });
}

beforeEach(() => {
  connect.mockReset().mockResolvedValue({ ok: true, cluster: "mainnet-beta" });
  analyze.mockReset().mockResolvedValue({ ok: false, message: "Not a transaction." });
});
afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the private page", () => {
  it("asks for the provider first, and shows the transaction box only once the lock holds", async () => {
    browser();
    render(<PrivateClient loadEngine={load} />);
    expect(field()).toBeNull();
    await connectTo(URL_WITH_KEY);
    expect(connect).toHaveBeenCalledWith(URL_WITH_KEY);
    expect(document.querySelector("meta")?.getAttribute("content")).toBe(lockPolicy("https://rpc.customer.example"));
    expect(field()).not.toBeNull();
    // The provider is named; its key is not shown again.
    expect(document.body.textContent).toContain("rpc.customer.example");
    expect(document.body.innerHTML).not.toContain("test-only");
  });

  it.each([
    ["the browser lets the test request through", { enforced: false }],
    ["the request only failed because there is no network", { enforced: false, online: false }],
    ["the browser does not report the block", { reported: false }],
  ])("takes no transaction when %s", async (_name, how) => {
    browser(how);
    render(<PrivateClient loadEngine={load} />);
    await connectTo(URL_WITH_KEY);
    expect(field()).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/could not be locked/);
  });

  it.each([
    ["the shared public endpoint", "https://api.mainnet.solana.com", /shared public endpoint/],
    ["Presign itself", `${window.location.origin.replace("http:", "http:")}/x`, /Presign's own address/],
  ])("sends nothing to %s", async (_name, address, why) => {
    const fetchMock = browser();
    render(<PrivateClient loadEngine={load} />);
    await connectTo(address);
    expect(screen.getByRole("alert").textContent).toMatch(why);
    expect(connect).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(field()).toBeNull();
  });

  it("a provider that does not answer can be corrected; the page is not locked to it", async () => {
    browser();
    connect.mockResolvedValueOnce({ ok: false, reason: "NO_ANSWER" });
    render(<PrivateClient loadEngine={load} />);
    await connectTo(URL_WITH_KEY);
    expect(screen.getByRole("alert").textContent).toMatch(/CORS/);
    expect(document.querySelector("meta")).toBeNull();
    await connectTo(URL_WITH_KEY);
    expect(field()).not.toBeNull();
  });

  it("the transaction reaches the engine only: no request, nothing in the address, nothing stored", async () => {
    const fetchMock = browser();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<PrivateClient loadEngine={load} />);
    await connectTo(URL_WITH_KEY);
    const before = fetchMock.mock.calls.length;
    fireEvent.change(field()!, { target: { value: " c2VjcmV0LWRlYWw= " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check in this browser" })));
    expect(analyze).toHaveBeenCalledWith({ input: "c2VjcmV0LWRlYWw=", walletAddress: undefined, policy: undefined });
    expect(screen.getByRole("alert").textContent).toContain("Not a transaction.");
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(window.location.href).not.toContain("c2VjcmV0");
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it("says who still sees the transaction, what is not checked, and that Presign delivers the code", () => {
    render(<PrivateClient loadEngine={load} />);
    const text = document.body.textContent!;
    expect(text).toMatch(/Your RPC provider does\. It simulates the transaction/);
    expect(text).toMatch(/RugCheck, OtterSec and the AI explanation are off/);
    expect(text).toMatch(/Presign still delivers this page's code/);
    expect(text).toMatch(/does not sign/);
  });
});

describe("the lock", () => {
  it("names one address, no wildcard, and allows no form, script, frame or remote image", () => {
    expect(lockPolicy("https://rpc.customer.example")).toBe("default-src 'none'; connect-src https://rpc.customer.example; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'");
  });

  it("another blocked request is not taken for the test request", async () => {
    vi.stubGlobal("fetch", async () => {
      document.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), { effectiveDirective: "img-src", disposition: "enforce", blockedURI: "https://x.example" }));
      throw new TypeError("Failed to fetch");
    });
    expect(await lockPage("https://rpc.customer.example")).toBe(false);
  });
});
