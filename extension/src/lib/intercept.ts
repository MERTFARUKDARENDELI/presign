import { asTransactionBytes, base58ToBytes, bytesToBase64, copyBytes, endsWithBytes, onlySignaturesChanged, requestKey, sameBytes, toBytes, transactionMessage } from "./bytes";
import type { SignatureVerifier } from "./ed25519";
import {
  ArrayIsArray,
  bare,
  byteCount,
  containsSign,
  containsWord,
  copyList,
  copyOf,
  hasOwn,
  isSigningName,
  mapList,
  NativeProxy,
  ObjectDefineProperty,
  ObjectFreeze,
  ObjectGetOwnPropertyDescriptor,
  ObjectGetOwnPropertyNames,
  ObjectGetPrototypeOf,
  ObjectKeys,
  ObjectPrototype,
  own,
  pin,
  prepend,
  promise,
  push,
  ReflectApply,
  ReflectGet,
  setOwn,
  settle,
  snapshot,
  startsWith,
  startsWithSign,
  utf8,
  weakGet,
  weakHas,
  weakSet,
  weakSetAddValue,
  weakSetHasValue,
} from "./primordials";
import type { Decision, ReviewMethod, ReviewRequest } from "./protocol";
import { isHash, sha256Hex } from "./sha256";
import { createSignInMessageText, signInSnapshot, type SignInInput } from "./siws";

/**
 * The page hook: wraps the wallet APIs a website uses so every signing request
 * is reviewed by Presign BEFORE the wallet is asked.
 *
 *  - Wallet Standard (Phantom, Solflare, Backpack and most wallets today): the
 *    `wallet-standard:register-wallet` / `wallet-standard:app-ready` handshake
 *    is intercepted so the site only ever receives wrapped wallets.
 *  - Injected providers (`window.phantom.solana`, `window.solana`, …): their
 *    signing methods are wrapped where the wallet allows it — at the moment a
 *    wallet assigns one (accessor traps on those properties, from
 *    document_start), or at the next rescan for one defined around the traps
 *    (for the page's lifetime, and before the site sees a click or key press).
 *    A Solana provider elsewhere on `window` is reported as not protected.
 *
 * The bytes are copied the moment the site calls, and after approval the
 * wallet gets that copy — never the site's own array or object, which the site
 * could change while the user reads the review. Injected providers take a
 * transaction object, so the wallet gets a view of it whose serialization is
 * fixed to the reviewed bytes, and the site gets its own object back. When the
 * wallet returns, the signed transaction / message is compared with the
 * reviewed copy; if the wallet changed anything, the signature is withheld
 * from the site.
 *
 * The site runs in the same JavaScript world as this hook. Nothing on the path
 * from the site's call to the wallet's looks up a built-in the site could have
 * replaced after the hook loaded (./primordials): replacing btoa, Map / Set /
 * Array / Promise methods, Function.prototype.call, the global Promise or
 * Proxy, or a getter / setter / `then` on Object.prototype changes neither
 * what the user reviews, nor the bytes the wallet receives, nor the decision
 * the hook acts on. Fields of the site's objects are read once (a snapshot)
 * and pinned, so an accessor cannot answer Presign one way and the wallet
 * another.
 *
 * Limits (documented): a page written specifically to evade a page-level hook
 * can still reach a wallet around it — through the wallet's own internals or
 * its transport to the wallet extension, which run in the same world and which
 * Presign does not control. The wallet's own confirmation window stays the
 * final check. `signAndSendTransaction` is broadcast by the wallet, so only
 * its input can be checked; and a wallet's result passes through the wallet's
 * own code before Presign's after-signing checks, so withholding a result from
 * a hostile site is best effort.
 */

export interface ReviewOutcome {
  /** UNPROTECTED: a wallet method the hook could not wrap (the wallet locked it); requests through it are not reviewed. */
  status: "SIGNED" | "REJECTED" | "BLOCKED" | "PASSED" | "UNPROTECTED";
  detail: string;
  /** For outcomes without a review (UNPROTECTED, a refused sign-in): the method concerned. */
  method?: string;
}

export interface InterceptorDeps {
  /** Ask Presign for a decision on one request. */
  review(request: ReviewRequest): Promise<Decision & { id?: string }>;
  /** Tell Presign what happened after an approval (shown on the review page and in the log). */
  report?(id: string | undefined, outcome: ReviewOutcome): void;
  /** Host of the page (for the sign-in text when the site does not set a domain). */
  host(): string;
  /** Ed25519 check of a message signature the wallet returned (null: this browser cannot check). */
  verifySignature?: SignatureVerifier;
}

export interface HookWindow extends EventTarget {
  [key: string]: unknown;
}

/** Error a site receives when the user cancels after the review (4001 = user rejected, as wallets use). */
export class PresignRejection extends Error {
  readonly code = 4001;
  constructor(reason: string) {
    super(`Presign: ${reason}`);
    this.name = "PresignRejection";
  }
}

const REGISTER = "wallet-standard:register-wallet";
const READY = "wallet-standard:app-ready";
const NativeCustomEvent = CustomEvent;
const customEventDetail = ObjectGetOwnPropertyDescriptor(CustomEvent.prototype, "detail")?.get;
const eventStopPropagation = Event.prototype.stopPropagation;
const eventStopImmediatePropagation = Event.prototype.stopImmediatePropagation;
const eventDispatch = EventTarget.prototype.dispatchEvent;
const eventListen = EventTarget.prototype.addEventListener;
const eventType = ObjectGetOwnPropertyDescriptor(Event.prototype, "type")?.get;

/** An event's type through the native accessor; null for anything that is not an Event. */
function typeOf(e: unknown): string | null {
  if (!eventType || e === null || typeof e !== "object") return null;
  try {
    const t = ReflectApply(eventType, e, []);
    return typeof t === "string" ? t : null;
  } catch {
    return null;
  }
}

/**
 * Wallet Standard events override stopPropagation / stopImmediatePropagation
 * to throw. The native methods still work on them; the instance gets the
 * native stopPropagation back first, for engines whose
 * stopImmediatePropagation calls it.
 */
const stopAll = (e: Event) => {
  try {
    ObjectDefineProperty(e, "stopPropagation", bare({ value: eventStopPropagation, configurable: true }));
  } catch {
    // not configurable: the native call below still works in browsers
  }
  ReflectApply(eventStopImmediatePropagation, e, []);
};

/** An event's detail: the native CustomEvent accessor, or the Wallet Standard event class's own getter. */
function detailOf(e: Event): unknown {
  if (customEventDetail) {
    try {
      return ReflectApply(customEventDetail, e, []);
    } catch {
      // not a CustomEvent (the Wallet Standard classes extend Event)
    }
  }
  return ReflectGet(e, "detail", e);
}

const CHANGED = "Your wallet returned a transaction that differs from the one Presign reviewed (some wallets add a priority fee or other instructions before signing; if yours does, turn that off for this request). The signature was not given to the site.";
const MSG_CHANGED = "Your wallet signed different bytes than the ones Presign reviewed. The signature was not given to the site.";
const BAD_SIGNATURE = "Your wallet's signature does not match the message Presign reviewed and the account it was reviewed for. The signature was not given to the site.";
const UNREADABLE_TX = "The site passed a transaction Presign cannot read.";
const UNREADABLE_MSG = "The site passed a message Presign cannot read.";
const CANCELLED = "the request was cancelled after the security review.";
const CHANGED_AFTER_REVIEW = "the signing request changed after the security review, so it was not sent to your wallet: Presign does not let a wallet sign bytes it did not verify.";
const UNCONFIRMED = "Presign could not confirm which bytes you approved, so nothing was sent to your wallet.";

type Fn = (...args: unknown[]) => unknown;
type Feature = Record<string, unknown> & { version?: string };

/** Wallet Standard features this hook reviews; any other `solana:` signing feature is refused. */
const REVIEWED_FEATURES: Record<string, true> = bare({ "solana:signTransaction": true, "solana:signAndSendTransaction": true, "solana:signAndSendAllTransactions": true, "solana:signMessage": true, "solana:signOffchainMessage": true, "solana:signIn": true });
/** Injected-provider methods this hook reviews; any other `sign…` method is refused. */
const REVIEWED_METHODS: Record<string, true> = bare({ signTransaction: true, signAllTransactions: true, signAndSendTransaction: true, signAndSendAllTransactions: true, signMessage: true, signIn: true });
/** Methods that make an object at a known provider path a wallet to wrap: any reviewed signing method, or request(). */
const SIGNING_SURFACE = ["signTransaction", "signAllTransactions", "signAndSendTransaction", "signAndSendAllTransactions", "signMessage", "signIn", "request"];
function hasSigningSurface(p: Record<string, unknown>): boolean {
  for (let i = 0; i < SIGNING_SURFACE.length; i++) if (typeof field(p, SIGNING_SURFACE[i]) === "function") return true;
  return false;
}
const refusal = (what: string) => new PresignRejection(`Presign cannot review requests made through ${what} yet, so it refused this one. Nothing was sent to your wallet.`);
const refuse = (what: string) => () => promise<never>((_, reject) => reject(refusal(what)));

/** Arguments and request fields that carry what a wallet signs. */
const PAYLOAD_KEYS = ["message", "messages", "transaction", "transactions"];
/** Fields of a wallet's own helper call that hold an identifier, never a payload. */
const ID_KEYS = bare({ id: true, requestId: true, type: true, method: true, network: true, cluster: true, chain: true } as Record<string, true>);
/** Fields of such a call that hold an address. */
const ADDRESS_KEYS = bare({ account: true, address: true, publicKey: true, pubkey: true, signer: true, owner: true, feePayer: true } as Record<string, true>);
/**
 * Text long enough to be an encoded transaction (at least 100 bytes, so at least as many letters and digits in base58,
 * base64, hex or a list of byte values). What stands between them does not matter: decoders skip different things, so
 * no other reading of a long text is trusted here, prose included.
 */
const ENCODED_TX_LENGTH = 100;
function couldBeEncoded(v: string): boolean {
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9")) n++;
  }
  return n >= ENCODED_TX_LENGTH;
}
/** Option values and method names a helper call may carry as text. */
const OPTION_WORDS = bare({ "": true, utf8: true, "utf-8": true, hex: true, base58: true, base64: true, processed: true, confirmed: true, finalized: true, legacy: true, mainnet: true, "mainnet-beta": true, devnet: true, testnet: true, signTransaction: true, signAllTransactions: true, signAndSendTransaction: true, signMessage: true, signIn: true } as Record<string, true>);
/** More plain values than this in one helper call could be bytes under another shape. */
const MAX_PLAIN_VALUES = 32;
/** Ways to call a wallet by method name next to request(): (method, params) or ({ method, params }). */
const SEND_METHODS = ["send", "sendAsync"];

/** The first `n` characters of a string (for log text). */
function clip(s: string, n: number): string {
  let out = "";
  for (let i = 0; i < n && i < s.length; i++) out += s[i];
  return out;
}

/** Text that is a method name (`connect`, `wallet_getCapabilities`), not a payload. */
function isMethodName(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > 64) return false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (!((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === ":" || c === "." || c === "-")) return false;
  }
  return true;
}

const errorDetail = (error: unknown): string => {
  const m = own(error, "message");
  return typeof m === "string" ? clip(m, 160) : "The wallet did not sign.";
};

/** fn bound to `self`, without Function.prototype.bind. */
const bindTo = (fn: unknown, self: unknown) => (...args: unknown[]) => ReflectApply(fn as Fn, self, args);

/** A property of a wallet / site object (its own code decides what it returns). */
const field = (o: unknown, key: string): unknown => (o !== null && typeof o === "object" ? ReflectGet(o, key, o) : undefined);

/** A non-configurable, read-only data property: a Proxy must hand it out unchanged. */
function isLockedValue(o: object, prop: PropertyKey): boolean {
  const d = ObjectGetOwnPropertyDescriptor(o, prop);
  return !!d && own(d, "configurable") === false && hasOwn(d, "value") && own(d, "writable") === false;
}

const addressOf = (account: unknown): string | null => {
  const a = field(account, "address");
  return typeof a === "string" ? a : null;
};

/** Where injected providers live: [window property, its property holding the provider (null: the window property itself), wallet name]. */
const PROVIDER_PATHS: Array<[string, string | null, string]> = [
  ["phantom", "solana", "Phantom"],
  ["solana", null, "window.solana"],
  ["solflare", null, "Solflare"],
  ["backpack", null, "Backpack"],
  ["exodus", "solana", "Exodus"],
  ["glowSolana", null, "Glow"],
  ["braveSolana", null, "Brave Wallet"],
  ["trustwallet", "solana", "Trust Wallet"],
  ["okxwallet", "solana", "OKX Wallet"],
  ["coinbaseSolana", null, "Coinbase Wallet"],
  ["bitkeep", "solana", "Bitget Wallet"],
];
const KNOWN_PROVIDER_NAMES: Record<string, true> = bare({});
for (let i = 0; i < PROVIDER_PATHS.length; i++) KNOWN_PROVIDER_NAMES[PROVIDER_PATHS[i][0]] = true;

/** Rescans for injected providers: every 250 ms for the first 10 s, then every second for the page's lifetime. */
const FAST_SCANS = 40;
const FAST_SCAN_MS = 250;
const SLOW_SCAN_MS = 1_000;
/** Every this many rescans, the page's other globals are checked for a Solana provider Presign does not know. */
const SWEEP_EVERY = 5;
/** Input that usually precedes a signing request: a rescan runs before the site's own handlers see it. */
const INPUT_EVENTS = ["pointerdown", "mousedown", "touchstart", "keydown"];

export function installInterceptor(win: HookWindow, deps: InterceptorDeps) {
  // Captured now (document_start), before a site could replace them; `deps` is the hook's own object.
  const review = deps.review;
  const reportFn = deps.report;
  const host = deps.host;
  const wrappedWallets = new WeakMap<object, object>();
  /** The wrappers handed out: one that comes back (a second registration path) is not wrapped again. */
  const wrappers = new WeakSet<object>();
  const ownEvents = new WeakSet<Event>();
  const patched = new WeakSet<object>();
  const providerIds = new WeakMap<object, number>();
  let lastProviderId = 0;
  /** Per provider, the locked methods already reported (each once, not at every rescan). */
  const reportedLocked = new WeakMap<object, Record<string, true>>();
  /** Per object, the getters of the accessor traps on its properties (to tell ours from a replacement). */
  const traps = new WeakMap<object, Record<string, unknown>>();
  /** Objects already reported as a Solana provider Presign does not know. */
  const flagged = new WeakSet<object>();
  /** Set by watchProviders: rescans also put back accessor traps a wallet replaced. */
  let watching = false;
  /** Views handed to wallets → the site's own objects they stand for. */
  const views = new WeakMap<object, object>();
  /**
   * Requests already approved whose wallet call is running. A wallet that
   * implements one API on top of another (Wallet Standard → injected provider,
   * signTransaction → request) re-enters the hook with the same request: that
   * is the approved call's internals, not a new request. Only for the provider
   * the request was made on, or one that names the account it was reviewed for:
   * the same bytes asked of a second wallet on the page are a new request
   * (AUD-07). A record without a prototype: a site cannot make a key look
   * present.
   */
  const inFlight: Record<string, number> = bare({});

  const verifier = (): SignatureVerifier | undefined => own(deps, "verifySignature") as SignatureVerifier | undefined;

  function enter(keys: string[]) {
    for (let i = 0; i < keys.length; i++) inFlight[keys[i]] = (inFlight[keys[i]] ?? 0) + 1;
  }

  function leave(keys: string[]) {
    for (let i = 0; i < keys.length; i++) {
      const n = (inFlight[keys[i]] ?? 1) - 1;
      if (n <= 0) delete inFlight[keys[i]];
      else inFlight[keys[i]] = n;
    }
  }

  const keyOf = (type: "TRANSACTION" | "MESSAGE", bytes: Uint8Array | null) => (bytes ? requestKey(type, bytes) : null);

  /** The provider object a call was made on, and the account it names now. */
  interface Caller {
    id: number;
    account: string | null;
    /** The object the method was called on, when that is another one (two providers sharing a prototype): it must match too. */
    receiver?: Caller;
  }

  /**
   * Whether `key` is in flight for this caller; the key "" asks for any request. The same provider matches unless it
   * now names another account than the reviewed one; another provider only when it names the reviewed account.
   */
  function inFlightFor(key: string, by: Caller): boolean {
    if (by.receiver && !inFlightFor(key, by.receiver)) return false;
    const own = `${key}#${by.id}`;
    if (by.account === null) return own in inFlight;
    return `${key}@${by.account}` in inFlight || `${own}@` in inFlight;
  }

  function allInFlight(keys: Array<string | null>, by: Caller): boolean {
    if (keys.length === 0) return false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === null || !inFlightFor(k, by)) return false;
    }
    return true;
  }

  /** Whether these bytes, as a message or as a transaction, are part of an approved request whose wallet call is running. */
  function bytesInFlight(b: Uint8Array, by: Caller): boolean {
    const t = asTransactionBytes(copyOf(b));
    return inFlightFor(requestKey("MESSAGE", b), by) || (t !== null && inFlightFor(requestKey("TRANSACTION", t), by));
  }

  function report(ids: Array<string | undefined>, outcome: ReviewOutcome) {
    if (!reportFn) return;
    for (let i = 0; i < ids.length; i++) reportFn(ids[i], outcome);
  }

  interface Approval {
    id: string | undefined;
    /** The payload hash Presign's server confirmed for this request. */
    payloadHash: string | undefined;
    /** The extension's own switch (protection off, or off for this site): nothing was reviewed. */
    pass: boolean;
  }

  /** Only the decision's own `approved: true` approves. */
  function decisionOf(d: unknown): ({ ok: true } & Approval) | { ok: false; reason: string } {
    if (own(d, "approved") === true) {
      const id = own(d, "id");
      const payloadHash = own(d, "payloadHash");
      return { ok: true, id: typeof id === "string" ? id : undefined, payloadHash: isHash(payloadHash) ? payloadHash : undefined, pass: own(d, "pass") === true };
    }
    const reason = own(d, "reason");
    return { ok: false, reason: typeof reason === "string" ? reason : CANCELLED };
  }

  /**
   * The last check before the wallet is asked: for each request, the bytes the
   * wallet is about to receive (`bound`, read from the very arguments the wallet
   * gets) must hash to what Presign's server approved — the same transform the
   * extension's background confirmed (the transaction message for a
   * transaction, the bytes of a message). Approvals without a confirmed hash are
   * not trusted, except the extension's own pass.
   */
  function boundProblem(requests: ReviewRequest[], approvals: Approval[], bound: () => Array<Uint8Array | null>): string | null {
    let wallet: Array<Uint8Array | null>;
    try {
      wallet = bound();
    } catch {
      return CHANGED_AFTER_REVIEW;
    }
    if (wallet.length !== requests.length || approvals.length !== requests.length) return CHANGED_AFTER_REVIEW;
    for (let k = 0; k < requests.length; k++) {
      const a = approvals[k];
      if (a.pass) continue;
      if (!a.payloadHash) return UNCONFIRMED;
      const b = wallet[k];
      const covered = b === null ? null : requests[k].type === "TRANSACTION" ? transactionMessage(b) : b;
      if (!covered || sha256Hex(covered) !== a.payloadHash) return CHANGED_AFTER_REVIEW;
    }
    return null;
  }

  interface Review<T> {
    requests: ReviewRequest[];
    /** Request keys held while the wallet call runs (re-entrancy, see `inFlight`). */
    keys: Array<string | null>;
    /** The injected provider the request was made on; a Wallet Standard request has only its account. */
    by?: Caller;
    /** For each request, what the wallet is about to receive, in the request's own form (a whole transaction, or the message bytes). */
    bound: () => Array<Uint8Array | null>;
    call: () => unknown;
    /** A problem with what the wallet returned, or null. */
    verify?: (out: T) => unknown;
    /** Maps a view back to the site's own object. */
    restore?: (out: T) => unknown;
  }

  /**
   * Review every request, check that the wallet is about to receive exactly
   * what was approved, call the wallet, check what it returned, then hand the
   * site its result. Each step continues from the captured `then` of the
   * previous one's promise, never from `await` / `.then`, whose lookups a site
   * could have replaced to hand the hook a decision of its own.
   */
  function reviewed<T>({ requests, keys, by, bound, call, verify, restore }: Review<T>): Promise<T> {
    return promise<T>((resolveSite, rejectSite) => {
      const ids: Array<string | undefined> = [];
      const approvals: Approval[] = [];
      let k = 0;
      const next = (): void => {
        if (k === requests.length) return approved();
        const r = requests[k++];
        let pending: unknown;
        try {
          pending = review(r);
        } catch (error) {
          return rejectSite(error);
        }
        settle<unknown>(
          pending,
          (d) => {
            const decision = decisionOf(d);
            if (!decision.ok) return rejectSite(new PresignRejection(decision.reason));
            push(ids, decision.id);
            push(approvals, { id: decision.id, payloadHash: decision.payloadHash, pass: decision.pass });
            next();
          },
          rejectSite,
          true,
        );
      };
      const approved = (): void => {
        // Presign offers no sign path for a request it could not read; an approval for one is not trusted.
        for (let i = 0; i < requests.length; i++) if (requests[i].type === "UNREADABLE") return rejectSite(new PresignRejection("Presign could not read this request, so it cannot be sent to your wallet."));
        const changed = boundProblem(requests, approvals, bound);
        if (changed) {
          report(ids, { status: "BLOCKED", detail: changed });
          return rejectSite(new PresignRejection(changed));
        }
        // The extension's own pass (Presign's own pages, protection off, a skipped site) reviewed nothing, so
        // there is nothing to hold the wallet's result to: it goes to the page as the wallet returned it. On
        // Presign's pages the page itself checks it and can say exactly what the wallet changed.
        let unreviewed = approvals.length > 0;
        for (let i = 0; i < approvals.length; i++) if (!approvals[i].pass) unreviewed = false;
        const held: string[] = [];
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          if (key === null) continue;
          const account = requests[i].walletAddress;
          const names = ["", key];
          for (let j = 0; j < names.length; j++) {
            // `#id` for a provider that stops naming its account; `#id@` for one that named none when it was reviewed.
            if (by) push(held, `${names[j]}#${by.id}`);
            if (by && account === null) push(held, `${names[j]}#${by.id}@`);
            if (account !== null) push(held, `${names[j]}@${account}`);
          }
        }
        enter(held);
        let left = false;
        const done = () => {
          if (!left) leave(held);
          left = true;
        };
        const walletFailed = (error: unknown) => {
          done();
          report(ids, { status: "REJECTED", detail: errorDetail(error) });
          rejectSite(error);
        };
        let pending: unknown;
        try {
          pending = call();
        } catch (error) {
          return walletFailed(error);
        }
        settle<T>(
          pending,
          (out) => {
            let check: unknown = null;
            try {
              check = verify && !unreviewed ? verify(out) : null;
            } catch (error) {
              done();
              return rejectSite(error);
            }
            settle<unknown>(
              check,
              (problem) => {
                done();
                if (typeof problem === "string" && problem) {
                  report(ids, { status: "BLOCKED", detail: problem });
                  return rejectSite(new PresignRejection(problem));
                }
                report(ids, { status: "SIGNED", detail: "Signed in the wallet and returned to the site." });
                try {
                  resolveSite((restore ? restore(out) : out) as T);
                } catch (error) {
                  rejectSite(error);
                }
              },
              (error) => {
                done();
                rejectSite(error);
              },
            );
          },
          walletFailed,
        );
      };
      next();
    });
  }

  /** A call an approved request makes while its wallet call runs: straight to the wallet (`restore` maps views back). */
  function passThrough(call: () => unknown, restore: (out: unknown) => unknown): Promise<unknown> {
    return promise((resolve, reject) => {
      let pending: unknown;
      try {
        pending = call();
      } catch (error) {
        return reject(error);
      }
      settle<unknown>(
        pending,
        (out) => {
          try {
            resolve(restore(out));
          } catch (error) {
            reject(error);
          }
        },
        reject,
      );
    });
  }

  /** The signature must be valid for `signed` and the account the request was reviewed for. */
  function signatureProblem(signed: Uint8Array, signature: unknown, address: string | null): string | null | Promise<string | null> {
    const verifySignature = verifier();
    if (!verifySignature || !address) return null;
    const sig = typeof signature === "string" ? base58ToBytes(signature) : toBytes(signature);
    const publicKey = base58ToBytes(address);
    if (!sig || !publicKey) return BAD_SIGNATURE;
    let pending: unknown;
    try {
      pending = verifySignature(signed, sig, publicKey);
    } catch {
      return BAD_SIGNATURE;
    }
    // null: this browser cannot check Ed25519; the wallet still signed the reviewed copy.
    return promise<string | null>((resolve) => settle<unknown>(pending, (valid) => resolve(valid === false ? BAD_SIGNATURE : null), () => resolve(BAD_SIGNATURE), true));
  }

  /**
   * A wallet's message results: one per input, the signed bytes present and equal to the
   * reviewed ones (an off-chain message: ending with the reviewed text, after the
   * wallet's preamble), and each signature valid for them and the reviewing account.
   */
  function messageResultsProblem(res: unknown, reviewedBytes: Array<Uint8Array | null>, addresses: Array<string | null>, signedField: "signedMessage" | "signedOffchainMessage"): string | null | Promise<string | null> {
    if (!ArrayIsArray(res)) return MSG_CHANGED;
    const list = copyList(res);
    if (list.length !== reviewedBytes.length) return MSG_CHANGED;
    return promise<string | null>((resolve) => {
      let k = 0;
      const next = (): void => {
        if (k === list.length) return resolve(null);
        const r = list[k];
        const want = reviewedBytes[k];
        const address = addresses[k];
        k++;
        const signed = toBytes(field(r, signedField));
        if (!signed || !want || !(signedField === "signedOffchainMessage" ? endsWithBytes(signed, want) : sameBytes(want, signed))) return resolve(MSG_CHANGED);
        settle<string | null>(signatureProblem(signed, field(r, "signature"), address), (bad) => (bad ? resolve(bad) : next()), () => resolve(BAD_SIGNATURE));
      };
      next();
    });
  }

  /** The account a sign-in result names: Wallet Standard { account: { address } } or an injected provider's { address }. */
  function signInAccount(r: unknown): string | null {
    const account = field(r, "account");
    let a: unknown = account !== null && typeof account === "object" ? field(account, "address") : field(r, "address");
    if (a !== null && typeof a === "object") {
      const toBase58 = field(a, "toBase58");
      if (typeof toBase58 !== "function") return null;
      try {
        a = ReflectApply(toBase58 as Fn, a, []);
      } catch {
        return null;
      }
    }
    if (typeof a !== "string") return null;
    const decoded = base58ToBytes(a);
    return decoded && byteCount(decoded) === 32 ? a : null;
  }

  /** The sign-in text for a snapshot (./siws signInSnapshot) and an account. */
  const signInText = (i: SignInInput, address: string) => createSignInMessageText({ ...i, domain: typeof i.domain === "string" ? i.domain : host(), address });

  /**
   * Sign-In With Solana when the account is chosen in the wallet: the exact text
   * is not known until the wallet picks the account, so the wallet signs first.
   * Presign then rebuilds the text for the returned account, requires the wallet
   * to have signed exactly that (signature checked), and reviews it; the site
   * receives the signature only after the user approves. Cancel, a failed review
   * or any mismatch withholds it.
   */
  function signInSignedFirst(list: SignInInput[], walletName: string | null, call: () => unknown, results: (out: unknown) => unknown[] | null): Promise<unknown> {
    return promise((resolveSite, rejectSite) => {
      let pending: unknown;
      try {
        pending = call();
      } catch (error) {
        return rejectSite(error);
      }
      settle<unknown>(
        pending,
        (out) => {
          const res = results(out);
          const addresses = res ? mapList(res, signInAccount) : [];
          let valid = res !== null && res.length === list.length;
          for (let k = 0; valid && k < addresses.length; k++) {
            const a = addresses[k];
            const wanted = list[k].address;
            valid = a !== null && (!wanted || wanted === a);
          }
          const texts = valid ? mapList(list, (i, k) => utf8(signInText(i, addresses[k]!))) : [];
          const problem = valid ? messageResultsProblem(res, texts, addresses, "signedMessage") : MSG_CHANGED;
          settle<string | null>(
            problem,
            (bad) => {
              if (bad) {
                reportFn?.(undefined, { status: "BLOCKED", method: "signIn", detail: `Sign-in signed in the wallet, withheld from the site: ${bad}` });
                return rejectSite(new PresignRejection(bad));
              }
              const requests = mapList(list, (_, k) => req("MESSAGE", texts[k], "signIn", addresses[k], null, walletName, k + 1, list.length, { reconstructed: true, signedFirst: true }));
              // The wallet already signed these texts; the approval must be for exactly them.
              settle<unknown>(reviewed({ requests, keys: [], bound: () => texts, call: () => out }), resolveSite, rejectSite, true);
            },
            rejectSite,
          );
        },
        rejectSite,
      );
    });
  }

  const req = (type: ReviewRequest["type"], payload: Uint8Array | null, method: ReviewMethod, wallet: string | null, chain: string | null, walletName: string | null, index: number, total: number, extra: Partial<ReviewRequest> = {}): ReviewRequest => ({
    type: payload || type === "UNREADABLE" ? type : "UNREADABLE",
    payload: payload ? bytesToBase64(payload) : null,
    walletAddress: wallet,
    chain,
    method,
    walletName,
    index,
    total,
    ...(payload ? {} : { reason: type === "MESSAGE" ? UNREADABLE_MSG : UNREADABLE_TX }),
    ...extra,
  });

  const signedTxMatches = (original: Uint8Array | null, signed: unknown) => {
    const s = toBytes(signed);
    return original !== null && s !== null && onlySignaturesChanged(original, s);
  };

  // ------------------------------------------------------------------ Wallet Standard

  /**
   * One Wallet Standard input, as Presign reviews it and the wallet receives it:
   * a snapshot of the site's object with the fields Presign reads pinned, and
   * the reviewed bytes as the wallet's own copy.
   */
  function standardInput(input: unknown, bytesField: "transaction" | "message") {
    const snap = snapshot(input);
    if (!snap) return { forWallet: input, bytes: null, address: null, chain: null };
    const bytes = copyBytes(pin(snap, bytesField));
    if (bytes) setOwn(snap, bytesField, copyOf(bytes));
    const address = addressOf(pin(snap, "account"));
    const chain = pin(snap, "chain");
    return { forWallet: snap as unknown, bytes, address, chain: typeof chain === "string" ? chain : null };
  }

  /** The `bytesField` of each Wallet Standard input the wallet receives, read from those very inputs. */
  const walletBytes = (forWallet: unknown[], bytesField: "transaction" | "message") => () => mapList(forWallet, (w) => copyBytes(own(w, bytesField)));

  function signedTransactionsProblem(res: unknown, txs: Array<Uint8Array | null>): string | null {
    if (!ArrayIsArray(res)) return CHANGED;
    const list = copyList(res);
    if (list.length !== txs.length) return CHANGED;
    for (let k = 0; k < list.length; k++) if (!signedTxMatches(txs[k], field(list[k], "signedTransaction"))) return CHANGED;
    return null;
  }

  function wrapFeatures(features: Record<string, Feature>, wallet: object): Record<string, Feature> {
    const out: Record<string, Feature> = { ...features };
    const walletName = ReflectGet(wallet, "name", wallet);
    const name = typeof walletName === "string" ? walletName : null;
    /** A feature's method, read once on the wallet's own feature object. */
    const method = (featureName: string, methodName: string): { feature: Feature; fn: Fn } | null => {
      const feature = own(features, featureName);
      if (feature === null || typeof feature !== "object") return null;
      const fn = field(feature, methodName);
      return typeof fn === "function" ? { feature: feature as Feature, fn: fn as Fn } : null;
    };

    const signTx = method("solana:signTransaction", "signTransaction");
    if (signTx) {
      setOwn(out, "solana:signTransaction", {
        ...signTx.feature,
        signTransaction: (...inputs: unknown[]) => {
          const parts = mapList(inputs, (i) => standardInput(i, "transaction"));
          const txs = mapList(parts, (p) => p.bytes);
          const forWallet = mapList(parts, (p) => p.forWallet);
          return reviewed({
            requests: mapList(parts, (p, k) => req("TRANSACTION", p.bytes, "signTransaction", p.address, p.chain, name, k + 1, inputs.length)),
            keys: mapList(txs, (t) => keyOf("TRANSACTION", t)),
            bound: walletBytes(forWallet, "transaction"),
            call: () => ReflectApply(signTx.fn, signTx.feature, forWallet),
            verify: (res) => signedTransactionsProblem(res, txs),
          });
        },
      });
    }

    const signSend = method("solana:signAndSendTransaction", "signAndSendTransaction");
    if (signSend) {
      setOwn(out, "solana:signAndSendTransaction", {
        ...signSend.feature,
        signAndSendTransaction: (...inputs: unknown[]) => {
          const parts = mapList(inputs, (i) => standardInput(i, "transaction"));
          const forWallet = mapList(parts, (p) => p.forWallet);
          return reviewed({
            requests: mapList(parts, (p, k) => req("TRANSACTION", p.bytes, "signAndSendTransaction", p.address, p.chain, name, k + 1, inputs.length)),
            keys: mapList(parts, (p) => keyOf("TRANSACTION", p.bytes)),
            bound: walletBytes(forWallet, "transaction"),
            call: () => ReflectApply(signSend.fn, signSend.feature, forWallet),
          });
        },
      });
    }

    // (inputs[], options?) — one array, not a rest list. Broadcast by the wallet, so only the input can be held to the review.
    const signSendAll = method("solana:signAndSendAllTransactions", "signAndSendAllTransactions");
    if (signSendAll) {
      setOwn(out, "solana:signAndSendAllTransactions", {
        ...signSendAll.feature,
        signAndSendAllTransactions: (inputs: unknown, ...rest: unknown[]) => {
          const parts = mapList(copyList(inputs), (i) => standardInput(i, "transaction"));
          const forWallet = mapList(parts, (p) => p.forWallet);
          const options = mapList(rest, (o) => snapshot(o) ?? o);
          return reviewed({
            requests: parts.length
              ? mapList(parts, (p, k) => req("TRANSACTION", p.bytes, "signAndSendAllTransactions", p.address, p.chain, name, k + 1, parts.length))
              : [req("UNREADABLE", null, "signAndSendAllTransactions", null, null, name, 1, 1)],
            keys: mapList(parts, (p) => keyOf("TRANSACTION", p.bytes)),
            bound: walletBytes(forWallet, "transaction"),
            call: () => ReflectApply(signSendAll.fn, signSendAll.feature, prepend<unknown>(forWallet, options)),
          });
        },
      });
    }

    // The message is text; the wallet builds the off-chain preamble and signs preamble + text.
    const signOff = method("solana:signOffchainMessage", "signOffchainMessage");
    if (signOff) {
      setOwn(out, "solana:signOffchainMessage", {
        ...signOff.feature,
        signOffchainMessage: (...inputs: unknown[]) => {
          const list = mapList(inputs, (i) => {
            const s = snapshot(i);
            if (!s) return i;
            pin(s, "message");
            pin(s, "account");
            const signers = s.requiredSigners;
            setOwn(s, "requiredSigners", ArrayIsArray(signers) ? copyList(signers) : signers);
            return s;
          });
          const texts = mapList(list, (s) => {
            const m = own(s, "message");
            return typeof m === "string" ? utf8(m) : null;
          });
          const addresses = mapList(list, (s) => addressOf(own(s, "account")));
          return reviewed({
            requests: mapList(list, (_, k) => req("MESSAGE", texts[k], "signOffchainMessage", addresses[k], null, name, k + 1, list.length)),
            keys: mapList(texts, (t) => keyOf("MESSAGE", t)),
            // The text the wallet receives (it adds the off-chain preamble itself).
            bound: () =>
              mapList(list, (s) => {
                const m = own(s, "message");
                return typeof m === "string" ? utf8(m) : null;
              }),
            call: () => ReflectApply(signOff.fn, signOff.feature, list),
            verify: (res) => messageResultsProblem(res, texts, addresses, "signedOffchainMessage"),
          });
        },
      });
    }

    const signMsg = method("solana:signMessage", "signMessage");
    if (signMsg) {
      setOwn(out, "solana:signMessage", {
        ...signMsg.feature,
        signMessage: (...inputs: unknown[]) => {
          const parts = mapList(inputs, (i) => standardInput(i, "message"));
          const msgs = mapList(parts, (p) => p.bytes);
          const addresses = mapList(parts, (p) => p.address);
          const forWallet = mapList(parts, (p) => p.forWallet);
          return reviewed({
            requests: mapList(parts, (p, k) => req("MESSAGE", p.bytes, "signMessage", p.address, null, name, k + 1, inputs.length)),
            keys: mapList(msgs, (m) => keyOf("MESSAGE", m)),
            bound: walletBytes(forWallet, "message"),
            call: () => ReflectApply(signMsg.fn, signMsg.feature, forWallet),
            verify: (res) => messageResultsProblem(res, msgs, addresses, "signedMessage"),
          });
        },
      });
    }

    const signIn = method("solana:signIn", "signIn");
    if (signIn) {
      setOwn(out, "solana:signIn", {
        ...signIn.feature,
        signIn: (...inputs: unknown[]) => {
          // The fields as they are now, each a string or nothing: the site may change its own objects while the user reads the review.
          const given = inputs.length > 0;
          const list = given ? mapList(inputs, signInSnapshot) : [signInSnapshot({})];
          const accounts = copyList(ReflectGet(wallet, "accounts", wallet));
          const addressFor = (i: SignInInput): string | undefined => (typeof i.address === "string" ? i.address : accounts.length === 1 ? (addressOf(accounts[0]) ?? undefined) : undefined);
          const texts = mapList(list, (i) => {
            const address = addressFor(i);
            return address ? signInText(i, address) : null;
          });
          const forWallet = given ? list : [];
          // Without a known account the wallet chooses it while signing: it signs first, and the
          // site gets the signature only after Presign reviewed the exact signed text.
          let known = true;
          for (let k = 0; k < texts.length; k++) if (texts[k] === null) known = false;
          if (!known) return signInSignedFirst(list, name, () => ReflectApply(signIn.fn, signIn.feature, forWallet), (res) => (ArrayIsArray(res) ? copyList(res) : null));
          const bytes = mapList(texts, (t) => utf8(t!));
          return reviewed({
            requests: mapList(list, (i, k) => req("MESSAGE", bytes[k], "signIn", addressFor(i) ?? null, null, name, k + 1, list.length, { reconstructed: true })),
            keys: mapList(bytes, (b) => keyOf("MESSAGE", b)),
            // The text the wallet builds, rebuilt from the very inputs it receives.
            bound: () =>
              mapList(list, (i) => {
                const address = addressFor(i);
                return address ? utf8(signInText(i, address)) : null;
              }),
            call: () => ReflectApply(signIn.fn, signIn.feature, forWallet),
            verify: (res) => messageResultsProblem(res, bytes, mapList(list, (i) => addressFor(i) ?? null), "signedMessage"),
          });
        },
      });
    }

    // A wallet that announces changed features hands the app the new features object: wrapped too.
    const events = method("standard:events", "on");
    if (events) {
      const wrapProps = (props: unknown) => {
        if (props === null || typeof props !== "object" || !hasOwn(props, "features")) return props;
        const f = (props as { features?: unknown }).features;
        return { ...(props as object), features: f !== null && typeof f === "object" ? wrapFeatures(f as Record<string, Feature>, wallet) : f };
      };
      setOwn(out, "standard:events", {
        ...events.feature,
        on: (event: unknown, listener: unknown, ...rest: unknown[]) => {
          const wrappedListener = typeof listener === "function" ? (props: unknown) => ReflectApply(listener as Fn, undefined, [wrapProps(props)]) : listener;
          const args: unknown[] = [event, wrappedListener];
          for (let i = 0; i < rest.length; i++) push(args, rest[i]);
          return ReflectApply(events.fn, events.feature, args);
        },
      });
    }

    // Default deny: a Solana signing feature this hook does not review (a newer one, a typo'd one) is refused,
    // never handed through — otherwise it would be a way around every review.
    const keys = ObjectKeys(features);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const feature = own(features, key);
      if (!startsWith(key, "solana:")) {
        const checked = otherFeature(key, feature, wallet, name);
        if (checked !== feature) setOwn(out, key, checked as Feature);
        continue;
      }
      if (!containsSign(key) || key in REVIEWED_FEATURES) continue;
      const refused: Feature = {};
      if (feature !== null && typeof feature === "object") {
        const props = ObjectKeys(feature);
        for (let j = 0; j < props.length; j++) {
          const v = (feature as Record<string, unknown>)[props[j]];
          setOwn(refused, props[j], typeof v === "function" ? refuse(`"${key}"`) : v);
        }
      }
      setOwn(out, key, refused);
    }
    return out;
  }

  /** Whether the wallet declares `namespace` as the namespace of another chain (sui, bitcoin, …), or declares any other chain at all (null). */
  function servesOtherChain(wallet: object, namespace: string | null): boolean {
    const chains = copyList(ReflectGet(wallet, "chains", wallet));
    for (let i = 0; i < chains.length; i++) {
      const c = chains[i];
      if (typeof c !== "string" || startsWith(c, "solana:")) continue;
      if (namespace === null || startsWith(c, namespace)) return true;
    }
    return false;
  }

  /**
   * A feature outside "solana:" and "standard:", such as a wallet's own namespace. Some hand out the wallet's injected
   * Solana provider: it is wrapped like the one on `window`. Signing functions of a wallet that serves only Solana are
   * refused. Another chain's features are left alone; where a multi-chain wallet does not say which chain a signing
   * function is for, it is reported and not refused.
   */
  function otherFeature(key: string, feature: unknown, wallet: object, name: string | null): unknown {
    let prefix = "";
    for (let i = 0; i < key.length; i++) {
      prefix += key[i];
      if (key[i] === ":") break;
    }
    if (prefix === "standard:" || feature === null || typeof feature !== "object" || servesOtherChain(wallet, prefix)) return feature;
    const label = name ?? "Wallet";
    const mixed = servesOtherChain(wallet, null);
    const unclear: string[] = [];
    /** Wraps a provider object in place; its other signing functions are refused (or, with other chains, noted). */
    const guardObject = (o: unknown): void => {
      if (o === null || typeof o !== "object") return;
      if (looksLikeSolanaProvider(o) || (!mixed && hasSigningSurface(o as Record<string, unknown>))) return void patchProvider(o, label);
      const names = methodNames(o, true);
      for (let i = 0; i < names.length; i++) {
        if (!isSigningName(names[i])) continue;
        if (mixed || hook(o, names[i], () => refuse(`"${clip(key, 40)}" ${names[i]}()`)) === "failed") push(unclear, names[i]);
      }
    };
    const signing: string[] = [];
    const names = methodNames(feature, true); // signing functions behind a getter included
    try {
      if (looksLikeSolanaProvider(feature)) patchProvider(feature, label);
      for (let i = 0; i < names.length; i++) if (isSigningName(names[i])) {
        const v = field(feature, names[i]);
        if (typeof v === "function" && !weakSetHasValue(patched, v)) push(signing, names[i]);
      }
      const props = ObjectKeys(feature);
      for (let i = 0; i < props.length; i++) {
        const v = field(feature, props[i]);
        if (v === null || typeof v !== "object") continue;
        guardObject(v);
        guardObject(field(v, "solana"));
      }
    } catch {
      // a hostile getter: what could be read is wrapped
    }
    if (mixed) for (let i = 0; i < signing.length; i++) push(unclear, signing[i]);
    if (unclear.length > 0 && !weakSetHasValue(flagged, feature)) {
      weakSetAddValue(flagged, feature);
      reportFn?.(undefined, { status: "UNPROTECTED", method: unclear[0], detail: `${label}: "${clip(key, 40)}" ${mixed ? "does not say which chain it signs for" : "could not be wrapped"}, so requests through it reach the wallet without Presign's review.` });
    }
    if (mixed || signing.length === 0) return feature;
    // A copy without the signing functions; inherited ones are carried over, bound to the wallet's own object.
    const out: Record<string, unknown> = { ...(feature as Record<string, unknown>) };
    for (let i = 0; i < names.length; i++) if (names[i] !== "constructor" && !hasOwn(out, names[i])) setOwn(out, names[i], bindTo(field(feature, names[i]), feature));
    for (let i = 0; i < signing.length; i++) setOwn(out, signing[i], refuse(`"${clip(key, 40)}" ${signing[i]}()`));
    return out;
  }

  function isSolanaWallet(w: object): boolean {
    try {
      const chains = copyList(ReflectGet(w, "chains", w));
      for (let i = 0; i < chains.length; i++) if (typeof chains[i] === "string" && startsWith(chains[i] as string, "solana:")) return true;
      const features = ReflectGet(w, "features", w);
      if (features === null || typeof features !== "object") return false;
      const keys = ObjectKeys(features);
      for (let i = 0; i < keys.length; i++) if (startsWith(keys[i], "solana:")) return true;
      return false;
    } catch {
      return false;
    }
  }

  /**
   * The wallet the site receives: only the Wallet Standard properties, each read
   * on the real wallet (receiver = the wallet, so private class fields keep
   * working), with wrapped features. Not a Proxy: a Proxy would hand out the
   * wallet's own property descriptors, prototype and internal fields, through
   * any of which a site could reach the unwrapped signing methods.
   */
  function wrapWallet<T>(wallet: T): T {
    if (!wallet || typeof wallet !== "object") return wallet;
    const target = wallet as unknown as object;
    // Already Presign's: wrapping it again would give the site a second object for the same wallet,
    // and apps that drop wallets registered twice under one name (jup.ag) would then drop it.
    if (weakSetHasValue(wrappers, target)) return wallet;
    const existing = weakGet(wrappedWallets, target);
    if (existing) return existing as T;
    if (!isSolanaWallet(target)) return wallet;
    let source: unknown;
    let wrapped: unknown;
    const features = () => {
      const f = ReflectGet(target, "features", target);
      if (f !== source) {
        source = f;
        wrapped = f !== null && typeof f === "object" ? wrapFeatures(f as Record<string, Feature>, target) : f;
      }
      return wrapped;
    };
    const result = ObjectFreeze({
      get version() {
        return ReflectGet(target, "version", target);
      },
      get name() {
        return ReflectGet(target, "name", target);
      },
      get icon() {
        return ReflectGet(target, "icon", target);
      },
      get chains() {
        return ReflectGet(target, "chains", target);
      },
      get accounts() {
        return ReflectGet(target, "accounts", target);
      },
      get features() {
        return features();
      },
    });
    weakSet(wrappedWallets, target, result);
    weakSetAddValue(wrappers, result);
    return result as T;
  }

  const wrapAll = (wallets: ArrayLike<unknown>) => mapList(wallets, wrapWallet);

  /** The app's API with a register() that wraps every wallet before the app's own register sees it. */
  function wrappingApi(api: unknown): Record<string, unknown> {
    const register = field(api, "register");
    return {
      ...(api !== null && typeof api === "object" ? (api as Record<string, unknown>) : {}),
      register: (...wallets: unknown[]) => ReflectApply(register as Fn, api, wrapAll(wallets)),
    };
  }

  const dispatchOwn = (type: string, detail: unknown) => {
    const event = new NativeCustomEvent(type, bare({ detail }));
    weakSetAddValue(ownEvents, event);
    ReflectApply(eventDispatch, win, [event]);
  };

  // A wallet registering after the app: its callback receives a register() that wraps.
  ReflectApply(eventListen, win, [
    REGISTER,
    (event: Event) => {
      if (weakSetHasValue(ownEvents, event)) return;
      const callback = detailOf(event);
      if (typeof callback !== "function") return;
      stopAll(event);
      dispatchOwn(REGISTER, (api: unknown) => ReflectApply(callback as Fn, undefined, [wrappingApi(api)]));
    },
    true,
  ]);
  // The app announcing itself to wallets registered before it: they register through a wrapping API.
  ReflectApply(eventListen, win, [
    READY,
    (event: Event) => {
      if (weakSetHasValue(ownEvents, event)) return;
      const api = detailOf(event);
      if (typeof field(api, "register") !== "function") return;
      stopAll(event);
      dispatchOwn(READY, ObjectFreeze(wrappingApi(api)));
    },
    true,
  ]);
  // A wallet whose script ran before this hook added its app-ready listener first, and the browser calls
  // listeners in that order: the capture listener above would stop the event only after that wallet had
  // registered itself, unwrapped, with the app's own register (seen with Phantom on jup.ag). So the app's
  // window.dispatchEvent(app-ready) is answered here, before any listener runs: the listeners receive only
  // Presign's event, whose register wraps. Every other event goes to the native dispatchEvent unchanged.
  try {
    ObjectDefineProperty(
      win,
      "dispatchEvent",
      bare({
        value: function dispatchEvent(this: unknown, event: Event): boolean {
          if (this === win && typeOf(event) === READY && !weakSetHasValue(ownEvents, event)) {
            const api = detailOf(event);
            if (typeof field(api, "register") === "function") {
              dispatchOwn(READY, ObjectFreeze(wrappingApi(api)));
              return true;
            }
          }
          return ReflectApply(eventDispatch, this, [event]) as boolean;
        },
        writable: false,
        enumerable: false,
        configurable: false,
      }),
    );
  } catch {
    // not definable here: the capture listener above still wraps for wallets that listen after this hook
  }

  // Legacy registration: wallets that push a callback to window.navigator.wallets, which
  // @solana/wallet-adapter still reads (DEPRECATED_getWallets) and calls with the app's own
  // register. Each callback is turned into the event handshake above (wrapping register),
  // and navigator.wallets becomes an empty list whose push does the same — so a wallet can
  // reach the app only wrapped. The property cannot be redefined afterwards; an app that
  // tries logs an error and keeps the wallets it got through the events.
  const nav = field(win, "navigator");
  if (nav !== null && typeof nav === "object") {
    const announce = (cb: unknown) => {
      if (typeof cb !== "function") return;
      dispatchOwn(REGISTER, (api: unknown) => ReflectApply(cb as Fn, undefined, [wrappingApi(api)]));
      // Apps that start later: they get our replacement app-ready event, whose register wraps.
      ReflectApply(eventListen, win, [
        READY,
        (e: Event) => {
          if (weakSetHasValue(ownEvents, e)) ReflectApply(cb as Fn, undefined, [detailOf(e)]);
        },
      ]);
    };
    const announceAll = (cbs: unknown) => {
      const list = copyList(cbs);
      for (let i = 0; i < list.length; i++) announce(list[i]);
    };
    let queued: unknown[] = [];
    try {
      queued = copyList(field(nav, "wallets"));
    } catch {
      // a hostile getter: nothing queued
    }
    const list: unknown[] = [];
    ObjectDefineProperty(list, "push", bare({ value: (...cbs: unknown[]) => (announceAll(cbs), 0) }));
    try {
      ObjectDefineProperty(
        nav,
        "wallets",
        bare({
          configurable: false,
          enumerable: true,
          get: () => list,
          set: (v: unknown) => announceAll(v),
        }),
      );
      announceAll(queued);
    } catch {
      // not definable here: the event handshake still wraps every wallet that uses it
    }
  }

  // ------------------------------------------------------------------ Injected providers

  /** The serialized transaction behind `tx` (raw bytes or a transaction object), as a private copy. */
  function serializeTx(tx: unknown): Uint8Array | null {
    const raw = copyBytes(tx);
    if (raw) return asTransactionBytes(raw);
    if (tx === null || typeof tx !== "object") return null;
    const serialize = field(tx, "serialize");
    if (typeof serialize !== "function") return null;
    try {
      const out = "version" in tx ? ReflectApply(serialize as Fn, tx, []) : ReflectApply(serialize as Fn, tx, [{ requireAllSignatures: false, verifySignatures: false }]);
      return copyBytes(out);
    } catch {
      return null;
    }
  }

  const siteObject = (out: unknown) => (out !== null && typeof out === "object" ? (weakGet(views, out) ?? out) : out);
  const isView = (out: unknown) => out !== null && typeof out === "object" && weakHas(views, out);

  /**
   * A view of the site's transaction object for the wallet: everything reads
   * through to the object (so the wallet can add its signature to it), except
   * serialization, which always yields the reviewed bytes. A site that changes
   * its object — or an object that serializes differently the second time —
   * cannot change what the wallet signs. A site object whose `serialize` /
   * `serializeMessage` / `message` is locked (non-configurable, read-only)
   * cannot be given another value by a Proxy: reading it through the view
   * throws, so the wallet call fails rather than signing other bytes.
   */
  function sealedView(target: object, bytes: Uint8Array): object {
    const message = transactionMessage(bytes);
    const fixed = (prop: PropertyKey): (() => Uint8Array) | undefined =>
      prop === "serialize" ? () => copyOf(bytes) : prop === "serializeMessage" && message ? () => copyOf(message) : undefined;
    let messageView: object | undefined;
    const view = new NativeProxy(
      target,
      bare({
        get(t: object, prop: PropertyKey) {
          const fixedFn = fixed(prop);
          if (fixedFn) return fixedFn;
          const v = ReflectGet(t, prop, t);
          // Versioned transactions: `message.serialize()` is the signed message.
          if (prop === "message" && message && v !== null && typeof v === "object" && typeof field(v, "serialize") === "function") {
            messageView ??= new NativeProxy(
              v as object,
              bare({
                get(m: object, mp: PropertyKey) {
                  if (mp === "serialize") return () => copyOf(message);
                  const mv = ReflectGet(m, mp, m);
                  return typeof mv === "function" && !isLockedValue(m, mp) ? bindTo(mv, m) : mv;
                },
              }),
            );
            return messageView;
          }
          return typeof v === "function" && !isLockedValue(t, prop) ? bindTo(v, t) : v;
        },
      }),
    );
    weakSet(views, view, target);
    return view;
  }

  /** One transaction argument, captured at call time: the reviewed bytes, and what the wallet gets for them. */
  function sealTx(tx: unknown): { bytes: Uint8Array | null; forWallet: unknown } {
    const raw = copyBytes(tx);
    if (raw) return { bytes: asTransactionBytes(copyOf(raw)), forWallet: raw };
    const bytes = serializeTx(tx);
    return { bytes, forWallet: bytes && tx !== null && typeof tx === "object" ? sealedView(tx, bytes) : tx };
  }

  /**
   * The transaction a wallet argument stands for, read from that very argument: a byte copy
   * as a whole transaction, or what a sealed view serializes to. A site object whose
   * `serialize` is locked cannot be read through its view (the Proxy invariant throws): null.
   */
  function walletTx(forWallet: unknown): Uint8Array | null {
    const raw = copyBytes(forWallet);
    if (raw) return asTransactionBytes(raw);
    if (!isView(forWallet)) return null;
    try {
      const serialize = ReflectGet(forWallet as object, "serialize", forWallet);
      return typeof serialize === "function" ? copyBytes(ReflectApply(serialize as Fn, forWallet, [])) : null;
    } catch {
      return null;
    }
  }

  /** A byte argument for the wallet: a string as is (immutable), bytes as a copy of their own. */
  const forWalletBytes = (m: unknown) => (typeof m === "string" ? m : (copyBytes(m) ?? m));
  const decode = (m: unknown) => (typeof m === "string" ? base58ToBytes(m) : toBytes(m));

  function providerAddress(p: Record<string, unknown>): string | null {
    try {
      const pk = field(p, "publicKey");
      const toBase58 = field(pk, "toBase58");
      const s = typeof toBase58 === "function" ? ReflectApply(toBase58 as Fn, pk, []) : null;
      return typeof s === "string" ? s : null;
    } catch {
      return null;
    }
  }

  function caller(p: Record<string, unknown>, self?: unknown): Caller {
    let id = weakGet(providerIds, p);
    if (id === undefined) weakSet(providerIds, p, (id = ++lastProviderId));
    const by: Caller = { id, account: providerAddress(p) };
    if (self !== null && typeof self === "object" && self !== p) by.receiver = caller(self as Record<string, unknown>);
    return by;
  }

  /** Replaces `method` where it is defined (own property or prototype), if the wallet allows it. */
  /** "failed": the method exists but the wallet made it impossible to replace (not writable, not configurable, or a setter that ignores us). */
  function hook(provider: object, method: string, make: (orig: Fn) => Fn): "patched" | "absent" | "failed" {
    let owner: object | null = provider;
    for (let depth = 0; owner && !hasOwn(owner, method) && depth < 64; depth++) owner = ObjectGetPrototypeOf(owner);
    if (!owner || owner === ObjectPrototype || !hasOwn(owner, method)) return "absent";
    const desc = ObjectGetOwnPropertyDescriptor(owner, method);
    if (!desc) return "absent";
    const value = own(desc, "value");
    if (value !== null && (typeof value === "object" || typeof value === "function") && weakSetHasValue(patched, value)) return "patched";
    if (typeof value !== "function") return typeof own(desc, "get") === "function" ? "failed" : "absent";
    const replacement = make(value as Fn);
    weakSetAddValue(patched, replacement);
    try {
      if (own(desc, "configurable") === true) ObjectDefineProperty(owner, method, bare({ value: replacement, writable: own(desc, "writable") === true, enumerable: own(desc, "enumerable") === true, configurable: true }));
      else if (own(desc, "writable") === true) (owner as Record<string, unknown>)[method] = replacement;
      else return "failed";
      return ReflectGet(owner, method, owner) === replacement ? "patched" : "failed";
    } catch {
      return "failed";
    }
  }

  /**
   * Wraps a provider's signing methods. True only the first time for a provider; called again
   * (every rescan), it wraps what the wallet replaced since — a method swapped on the object, a
   * new `sign…` method — and leaves its own wrappers as they are.
   */
  function patchProvider(provider: unknown, label: string): boolean {
    if (!provider || typeof provider !== "object") return false;
    const p = provider as Record<string, unknown>;
    const known = weakSetHasValue(patched, provider);
    // A provider at a known path is wrapped if it offers any signing surface Presign reviews — not only
    // signTransaction / signMessage: a wallet with only signAndSendTransaction, signIn or request() must
    // not be skipped whole (audit 2026-10-18, EXT-002).
    if (!known && !hasSigningSurface(p)) return false;
    if (!known) weakSetAddValue(patched, provider);
    // Methods the wallet locked against replacement: reported, never silently left unreviewed.
    const unwrapped: string[] = [];
    const wrap = (method: string, make: (orig: Fn) => Fn) => {
      if (hook(p, method, make) === "failed") push(unwrapped, method);
    };

    // Every wallet call below gets the captured copy (or a sealed view), also when a wallet's
    // own approved call re-enters the hook: the caller's object is never handed on.
    wrap("signTransaction", (orig) =>
      function (this: unknown, tx: unknown, ...rest: unknown[]) {
        const s = sealTx(tx);
        const key = keyOf("TRANSACTION", s.bytes);
        const args = prepend(s.forWallet, rest);
        const call = () => ReflectApply(orig, this, args);
        if (allInFlight([key], caller(p, this))) return passThrough(call, siteObject);
        return reviewed({
          requests: [req("TRANSACTION", s.bytes, "signTransaction", providerAddress(p), null, label, 1, 1)],
          keys: [key],
          by: caller(p),
          bound: () => [walletTx(s.forWallet)],
          call,
          verify: (out) => (isView(out) || signedTxMatches(s.bytes, serializeTx(out)) ? null : CHANGED),
          restore: siteObject,
        });
      },
    );
    wrap("signAllTransactions", (orig) =>
      function (this: unknown, txs: unknown, ...rest: unknown[]) {
        const sealed = mapList(copyList(txs), sealTx);
        const keys = mapList(sealed, (s) => keyOf("TRANSACTION", s.bytes));
        const forWallet = mapList(sealed, (s) => s.forWallet);
        const back = (out: unknown) => (ArrayIsArray(out) ? mapList(copyList(out), siteObject) : out);
        const call = () => ReflectApply(orig, this, prepend<unknown>(forWallet, rest));
        if (allInFlight(keys, caller(p, this))) return passThrough(call, back);
        const allMatch = (out: unknown) => {
          if (!ArrayIsArray(out)) return false;
          const list = copyList(out);
          if (list.length !== sealed.length) return false;
          for (let k = 0; k < list.length; k++) if (!isView(list[k]) && !signedTxMatches(sealed[k].bytes, serializeTx(list[k]))) return false;
          return true;
        };
        return reviewed({
          requests: mapList(sealed, (s, k) => req("TRANSACTION", s.bytes, "signAllTransactions", providerAddress(p), null, label, k + 1, sealed.length)),
          keys,
          by: caller(p),
          bound: () => mapList(forWallet, walletTx),
          call,
          verify: (out) => (allMatch(out) ? null : CHANGED),
          restore: back,
        });
      },
    );
    wrap("signAndSendTransaction", (orig) =>
      function (this: unknown, tx: unknown, ...rest: unknown[]) {
        const s = sealTx(tx);
        const key = keyOf("TRANSACTION", s.bytes);
        const args = prepend(s.forWallet, rest);
        if (allInFlight([key], caller(p, this))) return ReflectApply(orig, this, args);
        return reviewed({ requests: [req("TRANSACTION", s.bytes, "signAndSendTransaction", providerAddress(p), null, label, 1, 1)], keys: [key], by: caller(p), bound: () => [walletTx(s.forWallet)], call: () => ReflectApply(orig, this, args) });
      },
    );
    wrap("signAndSendAllTransactions", (orig) =>
      function (this: unknown, txs: unknown, ...rest: unknown[]) {
        const sealed = mapList(copyList(txs), sealTx);
        const keys = mapList(sealed, (s) => keyOf("TRANSACTION", s.bytes));
        const forWallet = mapList(sealed, (s) => s.forWallet);
        const args = prepend<unknown>(forWallet, rest);
        if (allInFlight(keys, caller(p, this))) return ReflectApply(orig, this, args);
        return reviewed({
          requests: sealed.length
            ? mapList(sealed, (s, k) => req("TRANSACTION", s.bytes, "signAndSendAllTransactions", providerAddress(p), null, label, k + 1, sealed.length))
            : [req("UNREADABLE", null, "signAndSendAllTransactions", providerAddress(p), null, label, 1, 1)],
          keys,
          by: caller(p),
          bound: () => mapList(forWallet, walletTx),
          call: () => ReflectApply(orig, this, args),
        });
      },
    );
    wrap("signMessage", (orig) =>
      function (this: unknown, message: unknown, ...rest: unknown[]) {
        const bytes = copyBytes(message);
        const address = providerAddress(p);
        const key = keyOf("MESSAGE", bytes);
        const args = prepend(bytes ? copyOf(bytes) : message, rest);
        if (allInFlight([key], caller(p, this))) return ReflectApply(orig, this, args);
        return reviewed({
          requests: [req("MESSAGE", bytes, "signMessage", address, null, label, 1, 1)],
          keys: [key],
          by: caller(p),
          bound: () => [copyBytes(args[0])],
          call: () => ReflectApply(orig, this, args),
          verify: (out) => signatureProblem(bytes!, field(out, "signature"), address),
        });
      },
    );
    // Sign-In With Solana on the injected provider: same rules as the Wallet Standard feature.
    wrap("signIn", (orig) =>
      function (this: unknown, input?: unknown, ...rest: unknown[]) {
        const i = signInSnapshot(input);
        const address = (typeof i.address === "string" ? i.address : null) ?? providerAddress(p) ?? undefined;
        const args = prepend(input === undefined ? undefined : (i as unknown), rest);
        if (!address) return signInSignedFirst([i], label, () => ReflectApply(orig, this, args), (out) => (out !== null && typeof out === "object" ? [out] : null));
        const bytes = utf8(signInText(i, address));
        const key = keyOf("MESSAGE", bytes);
        if (allInFlight([key], caller(p, this))) return ReflectApply(orig, this, args);
        return reviewed({
          requests: [req("MESSAGE", bytes, "signIn", address, null, label, 1, 1, { reconstructed: true })],
          keys: [key],
          by: caller(p),
          // The text the wallet builds, rebuilt from the very input it receives.
          bound: () => [utf8(signInText(i, address))],
          call: () => ReflectApply(orig, this, args),
          verify: (out) => messageResultsProblem([out], [bytes], [address], "signedMessage"),
        });
      },
    );
    // Generic RPC-style entry point some sites (and wallets internally) use: { method, params: { message: base58 } }.
    wrap("request", (orig) =>
      function (this: unknown, args: unknown, ...rest: unknown[]) {
        // One snapshot of the site's object, read once: an accessor cannot show Presign one method and the wallet another.
        const a = snapshot(args);
        // request("signTransaction", …): not the documented form, but a wallet may take it.
        if (!a && (typeof args === "function" || (typeof args === "string" && (!isMethodName(args) || isSigningName(args))))) {
          return ReflectApply(refuseUnlessApproved(p, orig, `${label}.request()`, false), this, prepend(args, rest));
        }
        const methodValue = a ? pin(a, "method") : undefined;
        // A method that is not text (a String object, an array) could still read as one on the wallet's side.
        const method = typeof methodValue === "string" ? methodValue : methodValue === undefined || methodValue === null ? "" : "sign (not text)";
        if (!a || (method !== "signTransaction" && method !== "signAllTransactions" && method !== "signAndSendTransaction" && method !== "signMessage")) {
          if (!a || !isSigningName(method)) return ReflectApply(orig, this, prepend(a ?? args, rest));
          return otherSignRequest(this, orig, a, method, paramsOf(a), rest);
        }
        const params = paramsOf(a);
        if (method === "signMessage") {
          const m = forWalletBytes(pin(params, "message"));
          const bytes = decode(m);
          const forWallet = { ...a, params: { ...params, message: forWalletBytes(m) } };
          const key = keyOf("MESSAGE", bytes);
          const address = providerAddress(p);
          const call = () => ReflectApply(orig, this, prepend<unknown>(forWallet, rest));
          if (allInFlight([key], caller(p, this))) return call();
          return reviewed({
            requests: [req("MESSAGE", bytes, "signMessage", address, null, label, 1, 1)],
            keys: [key],
            by: caller(p),
            bound: () => [decode(own(own(forWallet, "params"), "message"))],
            call,
            verify: (out) => signatureProblem(bytes!, field(out, "signature"), address),
          });
        }
        const many = method === "signAllTransactions";
        // Phantom documents the list as `message`; `messages` is the older form. Both at once: not readable.
        const listed: string = many && ArrayIsArray(pin(params, "message")) ? "message" : "messages";
        const ambiguous = many && pin(params, "message") !== undefined && pin(params, "messages") !== undefined;
        const raw = mapList(ambiguous ? [] : many ? copyList(pin(params, listed)) : [pin(params, "message")], forWalletBytes);
        const bytes = mapList(raw, (m) => {
          const b = decode(m);
          return b ? asTransactionBytes(b) : null;
        });
        // The wallet gets the reviewed field only: another payload next to it was not reviewed.
        const unreviewed = { message: undefined, messages: undefined, transaction: undefined, transactions: undefined };
        const forWallet = { ...a, params: many ? { ...params, ...unreviewed, [listed]: mapList(raw, forWalletBytes) } : { ...params, ...unreviewed, message: forWalletBytes(raw[0]) } };
        const keys = mapList(bytes, (b) => keyOf("TRANSACTION", b));
        const call = () => ReflectApply(orig, this, prepend<unknown>(forWallet, rest));
        if (allInFlight(keys, caller(p, this))) return call();
        // What the wallet receives, read back from the request it is given.
        const walletParams = () => own(forWallet, "params");
        return reviewed({
          requests: bytes.length ? mapList(bytes, (b, k) => req("TRANSACTION", b, method as ReviewMethod, providerAddress(p), null, label, k + 1, bytes.length)) : [req("UNREADABLE", null, method as ReviewMethod, providerAddress(p), null, label, 1, 1)],
          keys,
          by: caller(p),
          bound: () =>
            mapList(many ? copyList(own(walletParams(), listed)) : [own(walletParams(), "message")], (m) => {
              const b = decode(m);
              return b ? asTransactionBytes(b) : null;
            }),
          call,
          // signAndSendTransaction is broadcast by the wallet: only its input can be held to the review.
          ...(method === "signAndSendTransaction" ? {} : { verify: (out: unknown) => requestResultProblem(out, bytes, providerAddress(p), many) }),
        });
      },
    );

    /** The request's params as a snapshot of their own, pinned on the request snapshot. */
    function paramsOf(a: Record<string, unknown>): Record<string, unknown> {
      const params = snapshot(pin(a, "params")) ?? {};
      setOwn(a, "params", params);
      return params;
    }

    /**
     * request({ method: "sign…" }) for a method Presign cannot read. A wallet's own approved
     * call may re-enter this way with the approved payload (passed on as a copy); anything
     * else is reviewed as unreadable, where Cancel is the only choice.
     */
    function otherSignRequest(self: unknown, orig: Fn, a: Record<string, unknown>, method: string, params: Record<string, unknown>, rest: unknown[]): unknown {
      // Every field the wallet might sign is pinned: absent ones as undefined, so a prototype cannot supply them.
      const snap: Record<string, unknown> = method === "signIn" ? ({ ...signInSnapshot(params) } as Record<string, unknown>) : { ...params };
      const payloads: unknown[] = [];
      for (let i = 0; i < PAYLOAD_KEYS.length; i++) {
        const k = PAYLOAD_KEYS[i];
        const v = params[k];
        if (v === undefined) {
          setOwn(snap, k, undefined);
          continue;
        }
        const copied = ArrayIsArray(v) ? mapList(copyList(v), forWalletBytes) : forWalletBytes(v);
        setOwn(snap, k, copied);
        if (ArrayIsArray(copied)) for (let j = 0; j < (copied as unknown[]).length; j++) push(payloads, (copied as unknown[])[j]);
        else push(payloads, copied);
      }
      const approvedPayload = (m: unknown) => {
        const b = decode(m);
        return b !== null && bytesInFlight(b, caller(p, self));
      };
      let approved = payloads.length > 0;
      for (let j = 0; approved && j < payloads.length; j++) approved = approvedPayload(payloads[j]);
      if (!approved && method === "signIn" && payloads.length === 0) {
        const si = snap as SignInInput;
        const address = (typeof si.address === "string" ? si.address : null) ?? providerAddress(p);
        approved = !!address && inFlightFor(requestKey("MESSAGE", utf8(signInText(si, address))), caller(p, self));
      }
      if (approved) return ReflectApply(orig, self, prepend<unknown>({ ...a, params: snap }, rest));
      const kind: ReviewMethod = containsWord(method, "message") || containsWord(method, "signin") || containsWord(method, "sign-in") ? "signMessage" : "signTransaction";
      // Unreadable: Cancel is the only choice, so the wallet is never called from here.
      return reviewed({
        requests: [req("UNREADABLE", null, kind, providerAddress(p), null, label, 1, 1, { reason: `The site called "${clip(method, 40)}" through the wallet's request() API, which Presign cannot read.` })],
        keys: [],
        bound: () => [],
        call: () => ReflectApply(orig, self, prepend<unknown>(a, rest)),
      });
    }

    // Default deny: any other signing method on the provider (own or inherited) is refused, never handed through.
    const names = methodNames(p, true); // one behind a getter cannot be wrapped: reported
    for (let i = 0; i < names.length; i++) {
      const m = names[i];
      if (m in REVIEWED_METHODS) continue;
      if (startsWithSign(m)) wrap(m, () => refuse(`${label}.${m}()`));
      else if (isSigningName(m)) wrap(m, (orig) => refuseUnlessApproved(p, orig, `${label}.${m}()`, m[0] === "_"));
    }
    for (let i = 0; i < SEND_METHODS.length; i++) {
      const m = SEND_METHODS[i];
      wrap(m, (orig) => {
        const guarded = refuseUnlessApproved(p, orig, `${label}.${m}()`, false);
        return function (this: unknown, first: unknown, ...rest: unknown[]) {
          // Only a plain method name that asks for no signature goes through, given as text or in { method }. Everything
          // else (a transaction, a batch, no method) is refused. Read once: the wallet gets the snapshot.
          const a = first !== null && typeof first === "object" && !ArrayIsArray(first) ? snapshot(first) : null;
          const name = a ? pin(a, "method") : first;
          return ReflectApply(isMethodName(name) && !isSigningName(name) ? orig : guarded, this, prepend(a && typeof name === "string" ? a : first, rest));
        };
      });
    }
    let seen = weakGet(reportedLocked, provider);
    if (!seen) {
      seen = bare({});
      weakSet(reportedLocked, provider, seen);
    }
    const fresh: string[] = [];
    for (let i = 0; i < unwrapped.length; i++) {
      if (unwrapped[i] in seen) continue;
      seen[unwrapped[i]] = true;
      push(fresh, unwrapped[i]);
    }
    if (fresh.length > 0) {
      let list = "";
      for (let i = 0; i < fresh.length; i++) list += (i ? ", " : "") + fresh[i];
      const one = fresh.length === 1;
      reportFn?.(undefined, {
        status: "UNPROTECTED",
        method: fresh[0],
        detail: `${label}: ${list} could not be wrapped (the wallet locked ${one ? "it" : "them"}), so requests through ${one ? "it" : "them"} reach the wallet without Presign's review.`,
      });
    }
    return !known;
  }

  /**
   * A signing method Presign does not review: refused, unless the wallet itself calls it while it carries out an
   * approved request for the same account, with exactly the approved payload (passed on as a copy). A wallet's private helper (`_sign…`)
   * may also be called during one without any payload (a flag, `{ id }`, `{ address }`), so that an approved request does
   * not break. Everything else must be the approved payload: any other text, bytes in whatever shape, and what
   * Presign cannot read are refused there too.
   */
  function refuseUnlessApproved(p: Record<string, unknown>, orig: Fn, what: string, isPrivate: boolean): Fn {
    return function (this: unknown, ...args: unknown[]) {
      const by = caller(p, this);
      const found: Uint8Array[] = [];
      let unread = false;
      let plain = 0;
      const harmlessText = (v: string, key: string | null): boolean => {
        if (v in OPTION_WORDS) return true;
        if (key === null) return false;
        if (key in ID_KEYS) return isMethodName(v);
        const b = key in ADDRESS_KEYS ? base58ToBytes(v) : null;
        return b !== null && byteCount(b) === 32;
      };
      /** One argument as the wallet gets it: read once, with the payloads in it copied and collected in `found`. */
      const take = (v: unknown, depth: number, key: string | null = null): unknown => {
        if (typeof v === "string") {
          if (harmlessText(v, key)) return v;
          const b = base58ToBytes(v);
          if (b && bytesInFlight(b, by)) push(found, b); // the approved payload as base58
          else {
            // Or an approved text, unless the wallet could read it as an encoded transaction instead.
            if (couldBeEncoded(v)) unread = true;
            push(found, utf8(v));
          }
          return v;
        }
        if (v === null || typeof v !== "object") {
          if (typeof v === "function" || ++plain > MAX_PLAIN_VALUES) unread = true;
          return v;
        }
        const raw = copyBytes(v);
        if (raw) {
          push(found, raw);
          return copyOf(raw);
        }
        if (isView(v) || typeof field(v, "serialize") === "function") {
          const s = isView(v) ? { bytes: walletTx(v), forWallet: v } : sealTx(v);
          if (s.bytes) push(found, s.bytes);
          else unread = true;
          return s.forWallet;
        }
        if (depth >= 3) {
          unread = true;
          return v;
        }
        if (ArrayIsArray(v)) {
          return mapList(copyList(v), (x) => take(x, depth + 1)); // a list of byte values was read as bytes above
        }
        const proto = ObjectGetPrototypeOf(v);
        if (proto !== null && proto !== ObjectPrototype) unread = true; // a class instance: its code decides what it holds
        const snap = snapshot(v)!;
        const keys = ObjectKeys(snap);
        for (let i = 0; i < keys.length; i++) {
          const c = keys[i][0];
          if (keys[i] === "length" || (c >= "0" && c <= "9")) unread = true; // an array in the shape of an object
          setOwn(snap, keys[i], take(snap[keys[i]], depth + 1, keys[i]));
        }
        return snap;
      };
      const forWallet = mapList(args, (a) => take(a, 0));
      let approved = inFlightFor("", by) && !unread && (found.length > 0 || isPrivate);
      for (let i = 0; approved && i < found.length; i++) approved = bytesInFlight(found[i], by);
      return ReflectApply(approved ? orig : refuse(what), approved ? this : undefined, approved ? forWallet : []);
    };
  }

  /**
   * What request({ method: "signTransaction" / "signAllTransactions" }) returned, held to the review like the direct
   * methods: a signed transaction must be the reviewed one, a bare signature must be valid for it. Wallets answer
   * with either, as bytes, base58 or an object holding them; an answer with neither is withheld.
   */
  function requestResultProblem(out: unknown, txs: Array<Uint8Array | null>, address: string | null, many: boolean): string | null | Promise<string | null> {
    const lists = ["signedTransactions", "transactions", "signatures"];
    let results: unknown[] | null = many ? null : [out];
    if (many && ArrayIsArray(out)) results = copyList(out);
    for (let i = 0; results === null && i < lists.length; i++) {
      const l = field(out, lists[i]);
      if (ArrayIsArray(l)) results = copyList(l);
    }
    if (results === null || results.length !== txs.length) return CHANGED;
    const one = (r: unknown, tx: Uint8Array | null): string | null | Promise<string | null> => {
      if (tx === null) return CHANGED;
      const inner = field(r, "signedTransaction") ?? field(r, "transaction");
      const given = inner ?? (r !== null && typeof r === "object" && !toBytes(r) && typeof field(r, "serialize") !== "function" ? field(r, "signature") : r);
      const b = typeof given === "string" ? base58ToBytes(given) : toBytes(given);
      if (b && byteCount(b) === 64 && !inner) {
        const message = transactionMessage(tx);
        return message ? signatureProblem(message, b, address) : CHANGED;
      }
      return signedTxMatches(tx, b ?? serializeTx(given)) ? null : CHANGED;
    };
    const list = results;
    return promise<string | null>((resolve) => {
      let k = 0;
      const next = (): void => {
        if (k === list.length) return resolve(null);
        const i = k++;
        settle<string | null>(one(list[i], txs[i]), (bad) => (bad ? resolve(bad) : next()), () => resolve(CHANGED));
      };
      next();
    });
  }

  /** Function-valued properties of an object and its prototypes (not Object.prototype). */
  function methodNames(o: object, signingGetters = false): string[] {
    const seen: Record<string, true> = bare({});
    const names: string[] = [];
    let x: object | null = o;
    for (let depth = 0; x && x !== ObjectPrototype && depth < 64; depth++) {
      let props: string[] = [];
      try {
        props = ObjectGetOwnPropertyNames(x);
      } catch {
        break;
      }
      for (let i = 0; i < props.length; i++) {
        const n = props[i];
        try {
          const d = ObjectGetOwnPropertyDescriptor(x, n);
          const callable = d && (typeof own(d, "value") === "function" || (signingGetters && typeof own(d, "get") === "function" && isSigningName(n)));
          if (callable && !(n in seen)) {
            seen[n] = true;
            push(names, n);
          }
        } catch {
          // a hostile descriptor: skip it
        }
      }
      x = ObjectGetPrototypeOf(x);
    }
    return names;
  }

  /**
   * Turns `container[name]` into an accessor that hands every value assigned to it to `onValue`
   * at the moment of the assignment, so a provider is wrapped before any page script can read
   * its methods. Only where the property is absent or a plain writable, configurable value: a
   * property the wallet or the site locked, or gave its own accessor, is left alone (the rescans
   * cover it). The accessor stays configurable, so a wallet that defines the property itself
   * (Object.defineProperty) still can — that replaces the trap, and the rescans take over and put
   * the trap back where they can. Never throws: a wallet's injection must not fail because of Presign.
   */
  function trap(container: object, name: string, onValue: (v: unknown) => void): void {
    try {
      const d = ObjectGetOwnPropertyDescriptor(container, name);
      const mine = weakGet(traps, container);
      if (d && mine && hasOwn(mine, name) && own(d, "get") === mine[name]) return;
      if (d && (own(d, "configurable") !== true || own(d, "writable") !== true)) return;
      let current: unknown = d ? own(d, "value") : undefined;
      const get = () => current;
      const set = function (this: unknown, v: unknown) {
        // Assigned through an object that inherits the property: that object's own value, as for a data property.
        if (this !== container) {
          if (this !== null && typeof this === "object") setOwn(this, name, v);
          return;
        }
        // Locked since (the wallet froze or sealed its object): no more changes, as for the value it stood for.
        const now = ObjectGetOwnPropertyDescriptor(container, name);
        if (now && own(now, "configurable") === false) return;
        current = v;
        try {
          onValue(v);
        } catch {
          // a hostile getter on the value: the rescans try again
        }
      };
      ObjectDefineProperty(container, name, bare({ get, set, enumerable: d ? own(d, "enumerable") === true : true, configurable: true }));
      let record = mine;
      if (!record) {
        record = bare({});
        weakSet(traps, container, record);
      }
      record[name] = get;
    } catch {
      // not definable here (an object that is not extensible, a hostile proxy): the rescans still cover it
    }
  }

  /** For each known path: what to do with a provider found there, and with a value of its window property (the provider, or the object holding it, watched in turn). */
  const onProviderValue = mapList(PROVIDER_PATHS, (entry) => (v: unknown) => void patchProvider(v, entry[2]));
  const onWindowValue = mapList(PROVIDER_PATHS, (entry, i) => {
    const sub = entry[1];
    const onProvider = onProviderValue[i];
    if (sub === null) return onProvider;
    return (v: unknown) => {
      if (v === null || typeof v !== "object") return;
      if (watching) trap(v, sub, onProvider);
      onProvider(ReflectGet(v, sub, v));
    };
  });

  /**
   * Wraps every injected provider present now and what changed since the last call (a provider
   * replaced, a method swapped); while watching, also puts back accessor traps a wallet replaced.
   * Returns how many providers were wrapped for the first time.
   */
  function scanProviders(): number {
    let n = 0;
    for (let i = 0; i < PROVIDER_PATHS.length; i++) {
      const name = PROVIDER_PATHS[i][0];
      const sub = PROVIDER_PATHS[i][1];
      try {
        if (watching) trap(win, name, onWindowValue[i]);
        const top = ReflectGet(win, name, win);
        let value = top;
        if (sub !== null) {
          if (top === null || typeof top !== "object") continue;
          if (watching) trap(top, sub, onProviderValue[i]);
          value = ReflectGet(top, sub, top);
        }
        if (patchProvider(value, PROVIDER_PATHS[i][2])) n++;
      } catch {
        // a hostile getter: skip it
      }
    }
    return n;
  }

  /**
   * The Solana injected-provider interface, for an object at a property Presign does not know: batch signing
   * (signAllTransactions / signAndSendAllTransactions) is Solana's, and so is signing transactions or sending them
   * next to a Solana public key or message signing. An EVM provider (request() only) or another chain's wallet
   * without these does not match, so other wallets are not reported as unprotected Solana wallets.
   */
  function looksLikeSolanaProvider(o: object): boolean {
    const fn = (m: string) => typeof field(o, m) === "function";
    if (fn("signAllTransactions") || fn("signAndSendAllTransactions")) return true;
    return (fn("signTransaction") || fn("signAndSendTransaction")) && (fn("signMessage") || fn("signIn") || field(o, "publicKey") !== undefined);
  }

  function flagUnknown(o: unknown, where: string): void {
    if (o === null || typeof o !== "object" || weakSetHasValue(patched, o) || weakSetHasValue(flagged, o) || !looksLikeSolanaProvider(o)) return;
    weakSetAddValue(flagged, o);
    reportFn?.(undefined, {
      status: "UNPROTECTED",
      method: "signTransaction",
      detail: `${where} looks like a Solana wallet Presign does not know, so it was not wrapped: requests made through it reach the wallet without Presign's review.`,
    });
  }

  /**
   * A Solana provider at a window property Presign does not know (or that property's `solana`) is
   * not wrapped — wrapping arbitrary page objects could break other chains' wallets and the site
   * itself — but reported, once, so it is never silently left unreviewed. Only plain values are
   * read: no getter of the page or the browser is called, and frames (index properties) are skipped.
   */
  function sweepGlobals(): void {
    if (!reportFn) return;
    let names: string[];
    try {
      names = ObjectGetOwnPropertyNames(win);
    } catch {
      return;
    }
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (name in KNOWN_PROVIDER_NAMES || (name[0] >= "0" && name[0] <= "9")) continue;
      try {
        const d = ObjectGetOwnPropertyDescriptor(win, name);
        const v = d ? own(d, "value") : undefined;
        if (v === null || typeof v !== "object") continue;
        const where = `window.${clip(name, 40)}`;
        flagUnknown(v, where);
        flagUnknown(field(v, "solana"), `${where}.solana`);
      } catch {
        // a hostile proxy or a cross-origin object: skip it
      }
    }
  }

  /**
   * For the page's lifetime: accessor traps on the known provider properties (a provider assigned
   * there is wrapped at the moment of assignment, whenever that is), a rescan before the site's
   * handlers see a click or a key press, at DOMContentLoaded and load, and on a timer — every
   * 250 ms for the first 10 s, then every second — for providers defined around the traps; and
   * every few rescans a sweep for Solana providers at other properties, which are reported.
   * `setTimer` is the hook's own captured setTimeout.
   */
  function watchProviders(setTimer: (fn: () => void, ms: number) => unknown): void {
    if (watching) return;
    watching = true;
    scanProviders();
    // A record without a prototype: a site cannot add `once` or `signal` to these listeners through Object.prototype.
    const options = bare({ capture: true, passive: true });
    const rescan = () => void scanProviders();
    for (let i = 0; i < INPUT_EVENTS.length; i++) ReflectApply(eventListen, win, [INPUT_EVENTS[i], rescan, options]);
    const rescanAndSweep = () => {
      scanProviders();
      sweepGlobals();
    };
    ReflectApply(eventListen, win, ["DOMContentLoaded", rescanAndSweep, options]);
    ReflectApply(eventListen, win, ["load", rescanAndSweep, options]);
    let ticks = 0;
    const tick = () => {
      ticks++;
      try {
        scanProviders();
        if (ticks % SWEEP_EVERY === 0) sweepGlobals();
      } catch {
        // a page's object must not stop the rescans
      }
      setTimer(tick, ticks < FAST_SCANS ? FAST_SCAN_MS : SLOW_SCAN_MS);
    };
    setTimer(tick, FAST_SCAN_MS);
  }

  return { wrapWallet, patchProvider, scanProviders, watchProviders };
}
