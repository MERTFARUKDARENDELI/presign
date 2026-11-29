import { SystemProgram } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installInterceptor, PresignRejection, type HookWindow, type InterceptorDeps, type ReviewOutcome } from "@/extension/src/lib/intercept";
import { ATTACKER, buildTx, WALLET } from "../helpers/fixtures";

// Injected providers that show up after start-up, or change, while the page runs. Before
// watchProviders, the hook looked at 11 fixed paths for the first ~10 s only: a provider
// injected or replaced later reached the wallet without a review and without a log entry.

const W = WALLET.toBase58();

let win: HookWindow;
let deps: InterceptorDeps & { review: ReturnType<typeof vi.fn>; report: ReturnType<typeof vi.fn> };
let hook: ReturnType<typeof installInterceptor>;

beforeEach(() => {
  vi.useFakeTimers();
  win = new EventTarget() as HookWindow;
  // The user cancels every review: a reviewed request never reaches the wallet.
  deps = { review: vi.fn(async () => ({ approved: false, reason: "you cancelled the request after the security review." })), report: vi.fn(), host: () => "dapp.example" } as never;
  hook = installInterceptor(win, deps);
  hook.watchProviders((fn, ms) => setTimeout(fn, ms));
});

afterEach(() => {
  vi.useRealTimers();
});

const originals = new WeakMap<object, unknown>();

/** A wallet's injected provider, written like real ones: methods on its class (a fresh class each time). */
function makeProvider() {
  const p = new (class InjectedProvider {
    publicKey = { toBase58: () => W };
    calls: string[] = [];
    async signTransaction(tx: unknown) {
      this.calls.push("signTransaction");
      return tx;
    }
    async signAllTransactions(txs: unknown[]) {
      this.calls.push("signAllTransactions");
      return txs;
    }
    async signMessage(message: Uint8Array) {
      this.calls.push("signMessage");
      return { signature: new Uint8Array(64), publicKey: this.publicKey, message };
    }
  })();
  originals.set(p, Object.getPrototypeOf(p).signTransaction);
  return p;
}
type Provider = ReturnType<typeof makeProvider>;

const isWrapped = (p: Provider) => p.signTransaction !== originals.get(p);
const tx = () => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 5 })]).tx;

/** The site asks `p` to sign: Presign reviews it first (and the user cancels, so the wallet is never asked). */
async function expectReviewedFirst(p: Provider) {
  const asked = deps.review.mock.calls.length;
  await expect(p.signTransaction(tx())).rejects.toBeInstanceOf(PresignRejection);
  expect(p.calls).toEqual([]);
  expect(deps.review.mock.calls.length).toBe(asked + 1);
}

const unprotected = () => deps.report.mock.calls.map((c) => c[1] as ReviewOutcome).filter((o) => o.status === "UNPROTECTED");

describe("injected providers that appear late or change", () => {
  it("a provider assigned to window.solana long after start-up is wrapped the moment it is assigned", async () => {
    vi.advanceTimersByTime(15_000);
    const p = makeProvider();
    win.solana = p;
    expect(isWrapped(p)).toBe(true); // no rescan needed: the page cannot read the methods before they are wrapped
    expect(win.solana).toBe(p);
    await expectReviewedFirst(p);
  });

  it("window.solana reassigned: the new provider is wrapped at once, and the site reads the new one", async () => {
    const first = makeProvider();
    win.solana = first;
    vi.advanceTimersByTime(30_000);
    const second = makeProvider();
    win.solana = second;
    expect(win.solana).toBe(second);
    expect(isWrapped(second)).toBe(true);
    await expectReviewedFirst(second);
    await expectReviewedFirst(first);
  });

  it("window.phantom created first and its solana set later — or the whole object replaced — is wrapped at once", async () => {
    vi.advanceTimersByTime(12_000);
    win.phantom = {};
    const p = makeProvider();
    (win.phantom as Record<string, unknown>).solana = p;
    expect(isWrapped(p)).toBe(true);
    await expectReviewedFirst(p);

    const q = makeProvider();
    win.phantom = { solana: q };
    expect(isWrapped(q)).toBe(true);
    await expectReviewedFirst(q);
  });

  it("a provider defined around the traps after 10 s (Object.defineProperty) is wrapped by the next rescan, within a second", async () => {
    vi.advanceTimersByTime(12_000);
    const p = makeProvider();
    // A wallet that locks its global: replaces the trap, and the property cannot be watched again.
    Object.defineProperty(win, "solana", { value: p, writable: false, configurable: false, enumerable: true });
    expect(isWrapped(p)).toBe(false); // the gap the README documents: until the next rescan
    vi.advanceTimersByTime(1_000);
    expect(isWrapped(p)).toBe(true);
    await expectReviewedFirst(p);
  });

  it("…for the page's lifetime, not only its first seconds", async () => {
    vi.advanceTimersByTime(10 * 60_000);
    const p = makeProvider();
    Object.defineProperty(win, "backpack", { value: p, writable: false, configurable: false });
    vi.advanceTimersByTime(1_000);
    expect(isWrapped(p)).toBe(true);
    await expectReviewedFirst(p);
  });

  it("…and before the site's own click or key handler runs", async () => {
    vi.advanceTimersByTime(12_000);
    const p = makeProvider();
    Object.defineProperty(win, "solflare", { value: p, writable: false, configurable: false });
    const pending: Array<Promise<unknown>> = [];
    win.addEventListener("pointerdown", () => pending.push(p.signTransaction(tx())));
    win.dispatchEvent(new Event("pointerdown"));
    expect(pending).toHaveLength(1);
    await expect(pending[0]).rejects.toBeInstanceOf(PresignRejection);
    expect(p.calls).toEqual([]);

    const q = makeProvider();
    Object.defineProperty(win, "glowSolana", { value: q, writable: false, configurable: false });
    win.addEventListener("keydown", () => pending.push(q.signTransaction(tx())));
    win.dispatchEvent(new Event("keydown"));
    await expect(pending[1]).rejects.toBeInstanceOf(PresignRejection);
    expect(q.calls).toEqual([]);
  });

  it("a configurable value a wallet defines over the trap gets the trap back: its later replacement is wrapped at once", async () => {
    const first = makeProvider();
    Object.defineProperty(win, "solana", { value: first, writable: true, configurable: true, enumerable: true });
    vi.advanceTimersByTime(250);
    expect(isWrapped(first)).toBe(true);
    const second = makeProvider();
    win.solana = second;
    expect(isWrapped(second)).toBe(true);
    expect(win.solana).toBe(second);
    await expectReviewedFirst(second);
  });

  it("a method the wallet swaps on a wrapped provider is wrapped again at the next rescan", async () => {
    const p = makeProvider();
    win.solana = p;
    const swapped = vi.fn(async (t: unknown) => t);
    (p as unknown as Record<string, unknown>).signTransaction = swapped;
    vi.advanceTimersByTime(1_000);
    expect(p.signTransaction).not.toBe(swapped);
    await expect(p.signTransaction(tx())).rejects.toBeInstanceOf(PresignRejection);
    expect(swapped).not.toHaveBeenCalled();
  });

  it("the traps never make a wallet's own definition fail, and a frozen wallet object stays frozen", async () => {
    const p = makeProvider();
    expect(() => Object.defineProperty(win, "phantom", { value: Object.freeze({ solana: p }), writable: false, configurable: false })).not.toThrow();
    vi.advanceTimersByTime(250);
    expect(isWrapped(p)).toBe(true);

    // A container the wallet freezes after setting its provider through the trap: no later swap.
    win.exodus = {};
    const q = makeProvider();
    const exodus = win.exodus as Record<string, unknown>;
    exodus.solana = q;
    Object.freeze(exodus);
    exodus.solana = makeProvider();
    expect(exodus.solana).toBe(q);
    await expectReviewedFirst(q);
  });

  it("a locked method is reported as not protected once, not at every rescan", () => {
    const provider: Record<string, unknown> = { publicKey: { toBase58: () => W } };
    Object.defineProperty(provider, "signTransaction", { value: async (t: unknown) => t, writable: false, configurable: false, enumerable: true });
    win.solana = provider;
    vi.advanceTimersByTime(60_000);
    expect(unprotected()).toEqual([expect.objectContaining({ method: "signTransaction", detail: expect.stringMatching(/^window\.solana: signTransaction could not be wrapped/) })]);
  });

  it("a Solana provider at a window property Presign does not know is reported as not protected, once", () => {
    const known = makeProvider();
    win.solana = known;
    win.alias = known; // a provider Presign wrapped, also reachable elsewhere: nothing to report
    const unknown = makeProvider();
    win.someNewWallet = unknown;
    win.otherWallet = { solana: makeProvider() };
    win.evmOnly = { request: async () => null, signMessage: async () => null }; // not the Solana interface
    win.dispatchEvent(new Event("load"));
    expect(unprotected().map((o) => o.detail)).toEqual([
      expect.stringMatching(/^window\.someNewWallet looks like a Solana wallet Presign does not know/),
      expect.stringMatching(/^window\.otherWallet\.solana looks like a Solana wallet Presign does not know/),
    ]);
    // Reported, not wrapped (README Limits): an unknown object might be another chain's wallet or the site's own.
    expect(isWrapped(unknown)).toBe(false);

    // Found by the periodic sweep too, and each one reported once.
    win.lateWallet = makeProvider();
    vi.advanceTimersByTime(60_000);
    expect(unprotected().map((o) => o.detail)).toEqual([
      expect.stringMatching(/^window\.someNewWallet /),
      expect.stringMatching(/^window\.otherWallet\.solana /),
      expect.stringMatching(/^window\.lateWallet /),
    ]);
  });

  it("watching starts once", () => {
    hook.watchProviders((fn, ms) => setTimeout(fn, ms));
    const p = makeProvider();
    win.solana = p;
    expect(isWrapped(p)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });
});
