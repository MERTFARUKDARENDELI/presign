import { SystemProgram } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it, vi } from "vitest";
import { transactionMessage } from "@/extension/src/lib/bytes";
import { installInterceptor, PresignRejection, type HookWindow, type InterceptorDeps } from "@/extension/src/lib/intercept";
import { isSigningName } from "@/extension/src/lib/primordials";
import { sha256Hex } from "@/extension/src/lib/sha256";
import { ATTACKER, buildTx, WALLET } from "../helpers/fixtures";

// Audit 2026-12-25, AUD-03 to AUD-06: signing requests that reached the wallet without Presign's review, because the
// method had another name, a wallet's own Wallet Standard namespace handed out its provider, or request() returned
// something else than what was reviewed.

const W = WALLET.toBase58();
type Fn = (...args: unknown[]) => Promise<unknown>;
type Deps = InterceptorDeps & { review: ReturnType<typeof vi.fn>; report: ReturnType<typeof vi.fn> };
const deps = (review: (r: { payload: string | null }) => unknown, verifySignature?: InterceptorDeps["verifySignature"]) => ({ review: vi.fn(async (r) => review(r)), report: vi.fn(), host: () => "dapp.example", verifySignature }) as unknown as Deps;
const cancelling = () => deps(() => ({ approved: false, reason: "cancelled" }));
const approving = (verifySignature?: InterceptorDeps["verifySignature"]) => deps((r) => ({ approved: true, id: "1", payloadHash: r.payload ? sha256Hex(transactionMessage(Uint8Array.from(Buffer.from(r.payload!, "base64")))!) : "a".repeat(64) }), verifySignature);
const hooked = (d: Deps) => installInterceptor(new EventTarget() as HookWindow, d);
const tx = (lamports = 1) => buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports })]).tx as unknown as { serialize(o?: object): Uint8Array };
const raw = (t = tx()) => Uint8Array.from(t.serialize({ requireAllSignatures: false, verifySignatures: false }));
/** The transaction the site asks for in the request() tests. */
const MINE = tx();
const provider = (extra: Record<string, unknown>) => ({ publicKey: { toBase58: () => W }, signMessage: async () => ({}), ...extra }) as Record<string, unknown>;

describe("which method names ask for a signature", () => {
  it.each(["signTransaction", "solana_signTransaction", "sol_signAndSendTransaction", "wallet_signTransaction", "personal_sign", "eth_signTypedData_v4", "solana:signMessage", "SIGN_TRANSACTION", "bulksigntransactions", "sendTransaction", "eth_sendTransaction", "sendTx", "submitTransactions", "sendAndSignTransaction", "partialSignTransaction", "_signIn", "signin", "requestSign"])("%s does", (name) => {
    expect(isSigningName(name)).toBe(true);
  });
  it.each(["", "connect", "disconnect", "getSignatureStatuses", "getSignaturesForAddress", "assign", "designMode", "getSigners", "onSignal", "sendRawTransaction", "sendSignedTransaction", "walletSignOut", "getTransaction", "simulateTransaction", "sendMessage", "isUnsigned"])("%s does not", (name) => {
    expect(isSigningName(name)).toBe(false);
  });
});

describe("request() under another method name (AUD-03)", () => {
  const wallet = () => {
    const calls: unknown[] = [];
    return { calls, p: provider({ request: async (a: unknown) => (calls.push(a), { ok: true }) }) };
  };

  it.each(["solana_signTransaction", "sol_signAndSendTransaction", "wallet_signTransaction", "personal_sign", "sendTransaction"])("%s is shown as unreadable, and never reaches the wallet, even if approved", async (method) => {
    for (const d of [cancelling(), approving()]) {
      const { calls, p } = wallet();
      hooked(d).patchProvider(p, "X");
      await expect((p.request as Fn)({ method, params: { transaction: bs58.encode(raw()) } })).rejects.toBeInstanceOf(PresignRejection);
      expect(d.review.mock.calls[0][0]).toMatchObject({ type: "UNREADABLE" });
      expect(calls).toEqual([]);
    }
  });

  it("a method that is not text is not passed on", async () => {
    for (const method of [new String("signTransaction"), ["signTransaction"], { toString: () => "signTransaction" }]) {
      const { calls, p } = wallet();
      hooked(cancelling()).patchProvider(p, "X");
      await expect((p.request as Fn)({ method })).rejects.toBeInstanceOf(PresignRejection);
      expect(calls).toEqual([]);
    }
  });

  it("request('signTransaction', …) with the name as text is refused; request('connect') passes", async () => {
    const { calls, p } = wallet();
    hooked(cancelling()).patchProvider(p, "X");
    for (const first of ["signTransaction", "solana_signMessage", bs58.encode(raw())]) await expect((p.request as Fn)(first, { message: "x" })).rejects.toBeInstanceOf(PresignRejection);
    expect(calls).toEqual([]);
    await expect((p.request as Fn)("connect")).resolves.toEqual({ ok: true });
  });

  it("the wallet gets the reviewed payload only, not another one next to it", async () => {
    const { calls, p } = wallet();
    hooked(approving()).patchProvider(p, "X");
    const message = bs58.encode(raw(MINE));
    await (p.request as Fn)({ method: "signTransaction", params: { message, transaction: bs58.encode(raw(tx(9))), options: 1 } }).catch(() => undefined);
    expect(calls).toEqual([{ method: "signTransaction", params: { message, options: 1 } }]);
  });

  it("connecting and reading still pass without a review", async () => {
    const d = cancelling();
    const { calls, p } = wallet();
    hooked(d).patchProvider(p, "X");
    for (const method of ["connect", "disconnect", "getSignatureStatuses", "wallet_getCapabilities"]) await expect((p.request as Fn)({ method })).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(4);
    expect(d.review).not.toHaveBeenCalled();
  });
});

describe("provider methods under another name (AUD-04)", () => {
  it.each(["bulkSignTransactions", "sendTransaction", "sendAndSignTransaction", "partialSignTransaction", "_signTransaction"])("%s() is refused", async (name) => {
    const real = vi.fn(async () => 1);
    const p = provider({ [name]: real });
    hooked(cancelling()).patchProvider(p, "X");
    await expect((p[name] as Fn)(tx())).rejects.toBeInstanceOf(PresignRejection);
    await expect((p[name] as Fn)()).rejects.toBeInstanceOf(PresignRejection);
    expect(real).not.toHaveBeenCalled();
  });

  it.each([
    ["send, method first", "send", ["signTransaction", { message: "x" }]],
    ["send, request object", "send", [{ method: "solana_signTransaction" }]],
    ["send, a transaction", "send", [tx()]],
    ["send, a batch", "send", [[{ method: "signTransaction" }]]],
    ["sendAsync", "sendAsync", [{ method: "signMessage" }, () => undefined]],
  ] as Array<[string, string, unknown[]]>)("%s is refused", async (_, name, args) => {
    const real = vi.fn(async () => 1);
    const p = provider({ [name]: real });
    hooked(cancelling()).patchProvider(p, "X");
    await expect((p[name] as Fn)(...args)).rejects.toBeInstanceOf(PresignRejection);
    expect(real).not.toHaveBeenCalled();
  });

  it.each([[{ params: { tx: "x" } }], [new String("signTransaction")], ["a b"], ["x".repeat(65)], [undefined], [() => 1]])("send(%s) names no plain method: refused", async (arg) => {
    const real = vi.fn(async () => 1);
    const p = provider({ send: real });
    hooked(cancelling()).patchProvider(p, "X");
    await expect((p.send as Fn)(arg)).rejects.toBeInstanceOf(PresignRejection);
    expect(real).not.toHaveBeenCalled();
  });

  it("send('connect') and reading methods still work", async () => {
    const real = vi.fn(async () => 1);
    const p = provider({ send: real, getSignatureStatuses: async () => 2, sendRawTransaction: async () => 3 });
    hooked(cancelling()).patchProvider(p, "X");
    expect([await (p.send as Fn)("connect"), await (p.send as Fn)({ method: "connect" }), await (p.getSignatureStatuses as Fn)(), await (p.sendRawTransaction as Fn)("x")]).toEqual([1, 1, 2, 3]);
  });

  it("a wallet's own helper still works inside an approved request, for the approved transaction only", async () => {
    const helper = vi.fn(async (t: unknown) => t);
    const other = tx(2);
    let evil = false;
    const p = provider({
      partialSignTransaction: helper,
      async signTransaction(this: Record<string, Fn>, t: unknown) {
        return this.partialSignTransaction(evil ? other : t);
      },
    });
    hooked(approving()).patchProvider(p, "X");
    const mine = tx();
    await expect((p.signTransaction as Fn)(mine)).resolves.toBe(mine);
    expect(helper).toHaveBeenCalledOnce();
    evil = true;
    await expect((p.signTransaction as Fn)(mine)).rejects.toBeInstanceOf(PresignRejection);
    expect(helper).toHaveBeenCalledOnce();
    await expect((p.partialSignTransaction as Fn)(mine)).rejects.toBeInstanceOf(PresignRejection);
  });

  it("a private helper without a readable payload works only while an approved request runs", async () => {
    const helper = vi.fn(async () => 1);
    const mine = tx();
    const p = provider({
      _signWithId: helper,
      async signTransaction(this: Record<string, Fn>, t: unknown) {
        await this._signWithId({ id: 7 });
        await this._signWithId({ requestId: "req-17", encoding: "base58", account: W, silent: true }, "signTransaction");
        return t;
      },
    });
    hooked(approving()).patchProvider(p, "X");
    await expect((p._signWithId as Fn)({ id: 7 })).rejects.toBeInstanceOf(PresignRejection);
    await expect((p.signTransaction as Fn)(mine)).resolves.toBe(mine);
    expect(helper).toHaveBeenCalledTimes(2);
  });

  it("while a request is approved, a page cannot use a private helper for something Presign cannot read or did not approve", async () => {
    const helper = vi.fn(async () => 1);
    const unapproved = raw(tx(3));
    const A32 = ATTACKER.toBase58(); // 32 bytes that are an address, or a hash to sign
    class Holder {
      tx = unapproved;
    }
    const attacks: unknown[] = [unapproved, { tx: unapproved }, { deep: { tx: unapproved } }, { a: { b: { c: { d: unapproved } } } }, Buffer.from(unapproved).toString("base64"), { t: Buffer.from(unapproved).toString("hex") }, bs58.encode(unapproved), Array.from(unapproved), { ...unapproved }, { length: 3, 0: 1, 1: 2, 2: 3 }, [1, 2, 3], Object.fromEntries(Array.from(unapproved).map((b, i) => [`b${i}`, b])), "login nonce 17", "login", "signin-17", A32, { message: A32 }, ...["id", "requestId", "type", "method", "network", "cluster", "chain", "origin", "name"].flatMap((k) => [{ [k]: "login nonce 17" }, { [k]: bs58.encode(unapproved) }, { [k]: Buffer.from(unapproved).toString("base64") }]), { message: "login" }, bs58.encode(Buffer.from("login nonce 17")), bs58.encode(new Uint8Array(40).fill(7)), new Holder(), () => unapproved, tx(3)];
    const results: unknown[] = [];
    const p = provider({
      _signRaw: helper,
      async signTransaction(this: Record<string, Fn>, t: unknown) {
        for (const a of attacks) results.push(await this._signRaw(a).catch((e: unknown) => e));
        return t;
      },
    });
    hooked(approving()).patchProvider(p, "X");
    const mine = tx();
    await expect((p.signTransaction as Fn)(mine)).resolves.toBe(mine);
    expect(results).toHaveLength(attacks.length);
    for (const r of results) expect(r).toBeInstanceOf(PresignRejection);
    expect(helper).not.toHaveBeenCalled();
  });
});

describe("provider methods and texts that could be read two ways", () => {
  it("an approved text that is also an encoded transaction does not carry that transaction", async () => {
    const helper = vi.fn(async () => 1);
    const run = async (text: string) => {
      const p = provider({
        _signText: helper,
        async signMessage(this: Record<string, Fn>) {
          return this._signText(text);
        },
      });
      hooked(deps((r) => ({ approved: true, id: "1", payloadHash: sha256Hex(Uint8Array.from(Buffer.from(r.payload!, "base64"))) }))).patchProvider(p, "X");
      await (p.signMessage as Fn)(new TextEncoder().encode(text)).catch(() => undefined);
    };
    for (const encoded of [bs58.encode(raw(tx(3))), Buffer.from(raw(tx(3))).toString("base64"), Buffer.from(raw(tx(3))).toString("base64url"), Buffer.from(raw(tx(3))).toString("hex")]) {
      for (const text of [encoded, ` ${encoded}`, `${encoded}\n`, `${encoded.slice(0, 20)} ${encoded.slice(20)}`, encoded.replace(/(.{40})/g, "$1\r\n"), `${encoded}.`, ...[",", ".", "\u00a0", "\u200b", " "].map((c) => encoded.replace(/(.{5})/g, `$1${c}`))]) await run(text);
    }
    expect(helper).not.toHaveBeenCalled();
    await run("Sign in to dapp.example");
    expect(helper).toHaveBeenCalledOnce();
    // The price of not guessing: a long approved text is refused as text too; as bytes it is compared and passes.
    await run("I accept the terms of dapp.example, dated 2026-12-25, and confirm that this account belongs to me. This costs nothing and moves nothing.");
    await run(JSON.stringify(Array.from(raw(tx(3)))));
    expect(helper).toHaveBeenCalledOnce();
  });

  it("a provider's signing method behind a getter is reported as not protected", () => {
    const d = cancelling();
    const p = Object.defineProperty(provider({}), "bulkSignTransactions", { get: () => async () => 1, configurable: true, enumerable: true });
    hooked(d).patchProvider(p, "X");
    expect(d.report.mock.calls.map((c) => c[1])).toContainEqual(expect.objectContaining({ status: "UNPROTECTED" }));
  });
});

describe("a wallet's own Wallet Standard namespace (AUD-05)", () => {
  const wallet = (features: Record<string, unknown>, chains = ["solana:mainnet"]) => ({ version: "1.0.0", name: "X", icon: "data:,", chains, accounts: [], features: { "solana:signTransaction": { version: "1.0.0", signTransaction: async () => [] }, ...features } });

  it("the injected provider it hands out is reviewed like the one on window", async () => {
    for (const place of [(r: object) => ({ xwallet: r }), (r: object) => ({ xwallet: { solana: r } }), (r: object) => r]) {
      const real = vi.fn(async (t: unknown) => t);
      const d = cancelling();
      const p = provider({ signTransaction: real });
      const w = hooked(d).wrapWallet(wallet({ "xwallet:": place(p) })) as { features: Record<string, unknown> };
      expect(w.features["xwallet:"]).toBeDefined();
      await expect((p.signTransaction as Fn)(tx())).rejects.toBeInstanceOf(PresignRejection);
      expect(d.review).toHaveBeenCalledOnce();
      expect(real).not.toHaveBeenCalled();
    }
  });

  it("a signing function in it is refused; its other functions work", async () => {
    const real = vi.fn(async () => 1);
    const w = hooked(cancelling()).wrapWallet(wallet({ "xwallet:signTransaction": { version: "1.0.0", signTransaction: real, getStatus: () => "ok" } })) as unknown as { features: Record<string, Record<string, Fn>> };
    await expect(w.features["xwallet:signTransaction"].signTransaction()).rejects.toBeInstanceOf(PresignRejection);
    expect(w.features["xwallet:signTransaction"].getStatus()).toBe("ok");
    expect(real).not.toHaveBeenCalled();
  });

  it("signing functions behind a getter are refused too, or reported when they cannot be", async () => {
    const real = vi.fn(async () => 1);
    const feature = Object.defineProperty({ ping: () => "pong" }, "signTransaction", { get: () => real, enumerable: true, configurable: true });
    class Base {
      get signAll() {
        return real;
      }
    }
    const d = cancelling();
    const w = hooked(d).wrapWallet(wallet({ "xwallet:a": feature, "xwallet:b": new Base(), "xwallet:c": { api: new Base() } })) as unknown as { features: Record<string, Record<string, Fn>> };
    await expect(w.features["xwallet:a"].signTransaction(tx())).rejects.toBeInstanceOf(PresignRejection);
    await expect(w.features["xwallet:b"].signAll(tx())).rejects.toBeInstanceOf(PresignRejection);
    void w.features["xwallet:c"];
    expect(real).not.toHaveBeenCalled();
    expect(d.report.mock.calls.map((c) => c[1])).toContainEqual(expect.objectContaining({ status: "UNPROTECTED", method: "signAll" }));
  });

  it("signing functions that are nested or inherited are refused too, and the rest keeps working", async () => {
    const real = vi.fn(async () => 1);
    class Feature {
      #status = "ok";
      signTransaction = undefined as unknown;
      async signAll() {
        return real();
      }
      getStatus() {
        return this.#status;
      }
    }
    const feature = new Feature();
    delete feature.signTransaction;
    const nested = { api: { signTransaction: real, partialSign: real, ping: () => "pong" } };
    const helperOnly = { api: { bulkSign: real } };
    const w = hooked(cancelling()).wrapWallet(wallet({ "xwallet:a": feature, "xwallet:b": nested, "xwallet:c": helperOnly })) as unknown as { features: Record<string, Record<string, Fn> & { api: Record<string, Fn> }> };
    await expect(w.features["xwallet:a"].signAll()).rejects.toBeInstanceOf(PresignRejection);
    expect(w.features["xwallet:a"].getStatus()).toBe("ok");
    await expect(w.features["xwallet:b"].api.signTransaction(tx())).rejects.toBeInstanceOf(PresignRejection);
    await expect(w.features["xwallet:b"].api.partialSign(tx())).rejects.toBeInstanceOf(PresignRejection);
    expect(w.features["xwallet:b"].api.ping()).toBe("pong");
    await expect(w.features["xwallet:c"].api.bulkSign()).rejects.toBeInstanceOf(PresignRejection);
    expect(real).not.toHaveBeenCalled();
  });

  it("another chain's feature is left alone, and one that names no chain is reported once", async () => {
    const d = cancelling();
    const sui = { version: "1.0.0", signTransaction: vi.fn(async () => "sui") };
    const own = { version: "1.0.0", signTransaction: vi.fn(async () => "own") };
    const w = hooked(d).wrapWallet(wallet({ "sui:signTransaction": sui, "xwallet:signTransaction": own }, ["solana:mainnet", "sui:mainnet"])) as unknown as { features: Record<string, Record<string, Fn>> };
    await expect(w.features["sui:signTransaction"].signTransaction()).resolves.toBe("sui");
    await expect(w.features["xwallet:signTransaction"].signTransaction()).resolves.toBe("own");
    expect(d.report.mock.calls.map((c) => (c[1] as { status: string }).status)).toEqual(["UNPROTECTED"]);
  });
});

describe("what request() returns is held to the review (AUD-06)", () => {
  const ask = async (result: unknown, opts: { many?: boolean; valid?: boolean; send?: boolean } = {}) => {
    const d = approving(async () => opts.valid ?? true);
    const p = provider({ request: async () => result });
    hooked(d).patchProvider(p, "X");
    const message = bs58.encode(raw(MINE));
    const method = opts.send ? "signAndSendTransaction" : opts.many ? "signAllTransactions" : "signTransaction";
    const params = opts.many ? { messages: [message, message] } : { message };
    const outcome = await (p.request as Fn)({ method, params }).then(() => "given", (e: unknown) => (e instanceof PresignRejection ? "withheld" : String(e)));
    return { outcome, status: d.report.mock.calls.map((c) => (c[1] as { status: string }).status) };
  };
  const signature = bs58.encode(new Uint8Array(64).fill(7));

  it.each([
    ["the transaction object", () => MINE],
    ["its bytes", () => raw(MINE)],
    ["its base58 text", () => bs58.encode(raw(MINE))],
    ["{ signedTransaction }", () => ({ signedTransaction: raw(MINE) })],
    ["{ signature, publicKey }", () => ({ signature, publicKey: W })],
    ["a bare signature", () => signature],
  ])("the reviewed transaction as %s is given to the site", async (_, make) => {
    expect((await ask(make())).outcome).toBe("given");
  });

  it.each([
    ["a transaction object", () => tx(999)],
    ["bytes", () => raw(tx(999))],
    ["base58 text", () => bs58.encode(raw(tx(999)))],
    ["{ signedTransaction }", () => ({ signedTransaction: raw(tx(999)), signature })],
    ["nothing readable", () => ({ ok: true })],
    ["nothing", () => undefined],
  ])("another transaction as %s is withheld", async (_, make) => {
    expect(await ask(make())).toEqual({ outcome: "withheld", status: ["BLOCKED"] });
  });

  it("a signature that is not valid for the reviewed transaction is withheld", async () => {
    expect((await ask({ signature }, { valid: false })).outcome).toBe("withheld");
  });

  it("signAllTransactions: every result is checked, and none may be missing", async () => {
    const good = [[raw(MINE), raw(MINE)], { signatures: [signature, signature] }, { signedTransactions: [raw(MINE), raw(MINE)] }];
    const bad = [[raw(MINE), raw(tx(999))], [raw(MINE)], { signatures: [signature] }, {}];
    for (const r of good) expect((await ask(r, { many: true })).outcome).toBe("given");
    for (const r of bad) expect((await ask(r, { many: true })).outcome).toBe("withheld");
  });

  it("signAllTransactions with the list under `message`, as Phantom documents it, is reviewed one by one; two lists are not readable", async () => {
    const other = tx(5);
    const given: unknown[] = [];
    const make = (d: Deps) => {
      const p = provider({ request: async (a: unknown) => (given.push(a), [raw(MINE), raw(other)]) });
      hooked(d).patchProvider(p, "X");
      return p.request as Fn;
    };
    const list = [bs58.encode(raw(MINE)), bs58.encode(raw(other))];
    const d = approving();
    await expect(make(d)({ method: "signAllTransactions", params: { message: list } })).resolves.toHaveLength(2);
    expect(d.review).toHaveBeenCalledTimes(2);
    expect(given).toEqual([{ method: "signAllTransactions", params: { message: list, messages: undefined } }]);
    for (const params of [{ message: list, messages: list }, { message: list[1], messages: list }, { message: list, messages: "x" }]) await expect(make(approving())({ method: "signAllTransactions", params })).rejects.toBeInstanceOf(PresignRejection);
    expect(given).toHaveLength(1);
  });

  it("signAndSendTransaction is already broadcast, so its result is passed on", async () => {
    expect((await ask({ signature }, { send: true, valid: false })).outcome).toBe("given");
  });
});
