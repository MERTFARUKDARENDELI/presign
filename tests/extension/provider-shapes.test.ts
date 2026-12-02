import { SystemProgram } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { installInterceptor, PresignRejection, type HookWindow, type InterceptorDeps } from "@/extension/src/lib/intercept";
import { ATTACKER, buildTx, WALLET } from "../helpers/fixtures";

// Audit 2026-10-18 (EXT-002): patchProvider wrapped a provider only if it had signTransaction or signMessage.
// A wallet that offers only signAndSendTransaction / signAllTransactions / signIn / request() was skipped whole,
// silently: the site's calls reached the wallet with no review and no log entry.

const W = WALLET.toBase58();

function setup() {
  // The user cancels every review: a reviewed request never reaches the wallet.
  const deps = { review: vi.fn(async () => ({ approved: false, reason: "you cancelled the request after the security review." })), report: vi.fn(), host: () => "dapp.example" } as unknown as InterceptorDeps & { review: ReturnType<typeof vi.fn>; report: ReturnType<typeof vi.fn> };
  const win = new EventTarget() as HookWindow;
  return { deps, win, hook: installInterceptor(win, deps) };
}

const transfer = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 999_000_000 })]).tx;

describe("injected providers without signTransaction / signMessage", () => {
  it("a provider with only signAndSendTransaction / signAllTransactions / signIn is wrapped; signAndSend is reviewed first", async () => {
    const { deps, hook } = setup();
    const calls: string[] = [];
    const provider = {
      publicKey: { toBase58: () => W },
      signAndSendTransaction: async (tx: unknown) => {
        calls.push(tx ? "signAndSendTransaction" : "signAndSendTransaction (no input)");
        return { signature: "sig" };
      },
      signAllTransactions: async (txs: unknown[]) => {
        calls.push("signAllTransactions");
        return txs;
      },
      signIn: async () => {
        calls.push("signIn");
        return { address: W, signedMessage: new Uint8Array(1), signature: new Uint8Array(64) };
      },
    };
    expect(hook.patchProvider(provider, "MpcWallet")).toBe(true);
    await expect(provider.signAndSendTransaction(transfer())).rejects.toBeInstanceOf(PresignRejection);
    expect(deps.review).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]); // the wallet was never asked
    await expect(provider.signAllTransactions([transfer()])).rejects.toBeInstanceOf(PresignRejection);
    expect(calls).toEqual([]);
  });

  it("a provider with only request() is wrapped: a signing method sent through it is reviewed, never passed through", async () => {
    const { deps, hook } = setup();
    const calls: string[] = [];
    const provider = {
      publicKey: { toBase58: () => W },
      request: async (a: { method: string }) => {
        calls.push(a.method);
        return { signature: "sig" };
      },
    };
    expect(hook.patchProvider(provider, "RequestOnly")).toBe(true);
    await expect(provider.request({ method: "signAndSendTransaction" })).rejects.toBeInstanceOf(PresignRejection);
    expect(deps.review).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("an object at a known path with no signing surface at all is still not a wallet", () => {
    const { hook } = setup();
    expect(hook.patchProvider({ isPhantom: true, connect: async () => undefined }, "NotAWallet")).toBe(false);
  });
});

describe("unknown-path sweep: Solana providers of any shape are reported, other chains' are not", () => {
  it("a signAndSend-only Solana provider at an unknown property is reported as not protected", async () => {
    vi.useFakeTimers();
    try {
      const { deps, win, hook } = setup();
      hook.watchProviders((fn, ms) => setTimeout(fn, ms));
      (win as unknown as Record<string, unknown>).someNewWallet = { publicKey: { toBase58: () => W }, signAndSendTransaction: async () => ({ signature: "s" }) };
      win.dispatchEvent(new Event("load"));
      const reports = deps.report.mock.calls.map((c) => c[1] as { status: string; detail: string });
      expect(reports.some((o) => o.status === "UNPROTECTED" && o.detail.includes("window.someNewWallet"))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an EVM-style provider (request() only) at an unknown property is not reported as a Solana wallet", async () => {
    vi.useFakeTimers();
    try {
      const { deps, win, hook } = setup();
      hook.watchProviders((fn, ms) => setTimeout(fn, ms));
      (win as unknown as Record<string, unknown>).ethereum = { request: async () => null, isMetaMask: true };
      win.dispatchEvent(new Event("load"));
      const reports = deps.report.mock.calls.map((c) => c[1] as { detail?: string });
      expect(reports.some((o) => o.detail?.includes("window.ethereum"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
