// Audit 2026-12-25, plan 1.8: /your-data tells visitors and companies what happens to their data. Each test below reads
// the sentence from the rendered page and the fact from the code. When one fails, the code changed what is collected,
// sent or kept: change the sentence (and docs/legal/data-inventory.md), not only the test.
import { globSync, readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import YourDataPage from "@/app/your-data/page";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { LEGAL_TEXTS } from "@/lib/legal/texts.generated";
import { CONNECTION_TTL_MS } from "@/lib/presign/connection";
import { ANALYSIS_TTL_MS, APPROVAL_TTL_MS } from "@/lib/presign/signing";
import { cookieHeader, SESSION_TTL_S } from "@/lib/presign/tokens";
import { buildCsp, PRIVATE_PATH } from "@/lib/security/csp";
import { getRpcProviders } from "@/lib/solana/config";
import { PAYLOAD_METHODS } from "@/lib/solana/client";
import { RESULT_TTL_MS } from "@/lib/transaction/submissions";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const plain = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
const page = () => plain(html(<YourDataPage />));
/** The table row whose first cell starts with `what`. */
const row = (what: string) => {
  const r = html(<YourDataPage />).split('role="row"').map(plain).find((x) => x.includes(what));
  if (!r) throw new Error(`no row: ${what}`);
  return r;
};
const read = (f: string) => readFileSync(f, "utf8");
const files = (...globs: string[]) => globs.flatMap((g) => globSync(g)).map((f) => f.replaceAll("\\", "/")).sort();
const SERVER = files("lib/**/*.ts", "app/api/**/*.ts").filter((f) => !f.startsWith("lib/client/"));
const APP = files("lib/**/*.{ts,tsx}", "app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}");
const using = (list: string[], pattern: RegExp) => list.filter((f) => pattern.test(read(f)));
const minutes = (ms: number) => ms / 60_000;

describe("who receives it", () => {
  /** Every module that sends data out of the server, and the name the page gives the receiver. */
  const RECEIVERS: Record<string, RegExp> = {
    "lib/ai/client.ts": /Anthropic/,
    "lib/ai/gemini.ts": /Google/,
    "lib/api/alerts.ts": /alert channel/,
    "lib/api/metrics.ts": /Vercel/,
    "lib/api/shared-store.ts": /Upstash/,
    "lib/solana/client.ts": /Helius.*Solana's public endpoint/,
    "lib/token/rugcheck.ts": /RugCheck gets token addresses/,
    "lib/verify/upgrade.ts": /OtterSec gets a program's address when a transaction upgrades/,
  };

  it("names every company a server module sends data to", () => {
    expect(using(SERVER, /\bfetch\(|new Anthropic\(|from "@vercel\/functions"/)).toEqual(Object.keys(RECEIVERS));
    for (const [file, name] of Object.entries(RECEIVERS)) expect(page(), file).toMatch(name);
  });

  it("an unsent transaction never reaches Solana's shared public endpoint while Helius is configured", () => {
    expect(row("The transaction or message you ask us to check")).toContain("never handed to Solana's shared public endpoint to simulate");
    expect([...PAYLOAD_METHODS]).toEqual(expect.arrayContaining(["simulateTransaction", "getFeeForMessage"]));
    vi.stubEnv("HELIUS_API_KEY", "test-only");
    vi.stubEnv("SOLANA_FALLBACK_RPC_URL", "");
    vi.stubEnv("SOLANA_DISABLE_PUBLIC_FALLBACK", "");
    expect(getRpcProviders().map((p) => [p.name, p.sharedPublicEndpoint])).toEqual([["helius", false], ["fallback", true]]);
    vi.unstubAllEnvs();
  });

  it("the AI is asked only from the explain button and the chat box", () => {
    expect(row("What you ask the AI to explain")).toContain("only after you press the button or send a question");
    expect(using(APP.filter((f) => !f.startsWith("app/api/") && !f.startsWith("lib/api/")), /"\/api\/(ai\/chat|presign\/signing\/explain)"/)).toEqual(["components/ai/AiChat.tsx", "components/presign/SigningReview.tsx"]);
    // The chat's only request is inside send(), and no effect calls send().
    const chat = read("components/ai/AiChat.tsx");
    expect(chat.indexOf('"/api/ai/chat"')).toBeGreaterThan(chat.indexOf("async function send("));
    expect(chat).not.toMatch(/useEffect\([^;]*\bsend\(/);
    expect(read("components/presign/SigningReview.tsx")).toContain("if (!aiRequested || !explainable) return;");
    // Google only backs up the explanation of a signing request; it is never asked by the chat.
    expect(using(SERVER, /generateWithGemini/)).toEqual(["lib/ai/gemini.ts", "lib/presign/explain.ts"]);
  });
});

describe("how long it is kept", () => {
  it("states the lifetimes the code uses", () => {
    expect(row("The transaction or message you ask us to check")).toContain(`expires within ${minutes(ANALYSIS_TTL_MS)} minutes`);
    expect(row("The site that asked for a signature")).toContain(`expires within ${minutes(CONNECTION_TTL_MS)} minutes`);
    expect(row("A signed transaction you send")).toContain(`in Upstash for ${minutes(RESULT_TTL_MS)} minutes`);
    expect(page()).toContain(`expires within ${minutes(APPROVAL_TTL_MS)} minutes. If the transaction changes`);
    expect(page()).toContain(`Two cookies, each for ${SESSION_TTL_S / 3600} hours`);
  });

  it("public facts: no server cache lives longer than the page says", () => {
    const ttls = SERVER.flatMap((f) => [...read(f).matchAll(/new TtlCache<[^(]+>\((\d+)(?: \* 60_000)?/g)].map((m) => (m[0].includes("* 60_000") ? Number(m[1]) : 1)));
    expect(ttls.length).toBeGreaterThanOrEqual(5);
    expect(row("The addresses in it")).toContain(`for up to ${Math.max(...ttls)} minutes`);
  });

  it("the IP counter: every limit per visitor counts in one-minute windows", () => {
    expect(row("Your IP address")).toContain("expires after a minute");
    const windows = SERVER.flatMap((f) => read(f).split("\n").flatMap((l) => [...l.replace(/global: \{[^}]*\}/g, "").matchAll(/windowMs: ([\d_]+)/g)].map((m) => ({ f, ms: Number(m[1].replaceAll("_", "")) }))));
    expect(windows.length).toBeGreaterThan(20);
    // aiDailyCap() counts all visitors together, so its key has no IP address.
    expect(windows.filter((w) => w.ms !== 60_000)).toEqual([{ f: "lib/api/handler.ts", ms: 86_400_000 }]);
  });

  it("nothing else is stored: no database, two kinds of short-lived entries in the shared store", () => {
    expect(row("The transaction or message you ask us to check")).toContain("Not stored");
    const packages = Object.keys((JSON.parse(read("package.json")) as { dependencies: object }).dependencies);
    expect(packages.filter((p) => /^(pg|postgres|mysql|mongo|prisma|redis|ioredis|drizzle|knex|sqlite|better-sqlite3)|@prisma|@upstash|@supabase|@neondatabase|@vercel\/(blob|kv|postgres)/.test(p))).toEqual([]);
    expect(using(SERVER, /\b(writeFile|appendFile|createWriteStream)/)).toEqual([]);
    expect(using(SERVER, /\bputValue\(/)).toEqual(["lib/api/shared-store.ts", "lib/transaction/submissions.ts"]);
    expect(using(SERVER, /\bclaimOnce\(/)).toEqual(["lib/api/shared-store.ts", "lib/presign/replay.ts"]);
    // The stored result is the public signature, status and error; its key is a hash.
    expect(read("lib/transaction/submissions.ts")).toContain("const value = JSON.stringify({ signature: result.signature, status: result.status, error: result.error });");
  });

  it("our logs: no line is given a transaction, a message or a full wallet address", () => {
    expect(page()).toContain("We do not write the transaction or message to them");
    for (const f of SERVER) {
      for (const [call] of read(f).matchAll(/logger\.(info|warn|error|debug)\([\s\S]*?\);/g)) {
        expect(call, f).not.toMatch(/\b(input|payload|payloadBase64|bytes|serialized|body|base64|messageText|origin|domain)\s*[,:}]/);
        if (/\b(wallet|address|owner|signer)\b\s*:/.test(call)) expect(call, f).toContain("maskAddress(");
      }
    }
  });
});

describe("what stays in the browser", () => {
  it("two cookies that page scripts cannot read", () => {
    expect(using(SERVER, /_COOKIE = "/)).toEqual(["lib/presign/tokens.ts"]);
    expect(read("lib/presign/tokens.ts").match(/_COOKIE = "/g)).toHaveLength(2);
    expect(using(APP, /document\.cookie/)).toEqual([]);
    expect(cookieHeader(new Request("https://presign.example/"), "x", "1", 60)).toMatch(/HttpOnly/);
  });

  it("no analytics, and no script from another company can run", () => {
    expect(page()).toContain("No analytics or advertising cookies, and no scripts from other companies");
    const scripts = buildCsp("n", false).split("; ").find((d) => d.startsWith("script-src"));
    expect(scripts).toBe("script-src 'self' 'nonce-n' 'strict-dynamic'");
    expect(using(APP, /@vercel\/(analytics|speed-insights)|googletagmanager|posthog|mixpanel|<script|next\/script/i)).toEqual([]);
  });

  it("the team policy and the extension's history", () => {
    expect(using(APP, /localStorage\.setItem/)).toEqual(["lib/client/policy-store.ts"]);
    const background = read("extension/src/background.ts");
    expect(page()).toContain(`its last ${/\)\]\.slice\(0, (\d+)\)/.exec(background)?.[1]} decisions`);
    expect(background).toContain("Date.now() - r.createdAt < 60 * 60_000");
    expect(background).toContain("chrome.storage.session.set({ reviews: keep })");
    expect(page()).toContain("for at most an hour or until you close the browser");
  });
});

describe("limits and self-hosting", () => {
  it("says what is missing: what the private check does not cover, an outside review, the legal notice", () => {
    // tests/security/private-mode.test.ts runs the private check and records where it connects.
    expect(page()).toContain("Only the private check keeps a transaction from us.");
    expect(page()).toContain("Every other check on this site sends us the transaction");
    expect(html(<YourDataPage />)).toContain(`href="${PRIVATE_PATH}"`);
    expect(page()).toContain("No outside security firm has reviewed Presign");
    // The page never links a draft: /privacy is a 404 until it is final.
    const published = LEGAL_TEXTS.privacy?.status === "final";
    expect(page().includes("Our legal privacy notice is not published yet")).toBe(!published);
    expect(html(<YourDataPage />).includes('href="/privacy"')).toBe(published);
  });

  it("the settings it promises to self-hosters exist", () => {
    expect(page()).toContain("Three settings turn off Solana's public endpoint, RugCheck and OtterSec");
    expect(read("lib/solana/config.ts")).toContain('process.env.SOLANA_DISABLE_PUBLIC_FALLBACK !== "true"');
    expect(read("lib/token/rugcheck.ts")).toContain('process.env.RUGCHECK_DISABLED === "true"');
    for (const name of ["SOLANA_DISABLE_PUBLIC_FALLBACK", "RUGCHECK_DISABLED", "OTTERSEC_DISABLED"]) expect(read("docs/self-host.md"), name).toContain(name);
    expect(read("lib/verify/upgrade.ts")).toContain('process.env.OTTERSEC_DISABLED !== "true"');
  });

  it("is linked from every page's footer and from the box where a transaction is pasted", () => {
    expect(html(<SiteFooter />)).toContain('href="/your-data"');
    expect(read("app/transaction/TransactionClient.tsx")).toContain("href={DATA_ITEM.href}");
  });
});
