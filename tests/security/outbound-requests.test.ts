import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMetadataIdl } from "@/lib/anchor/source";

/**
 * SSRF audit (plan A3-10). No server request takes its host from a request, a page or chain data: every one goes to a
 * fixed host or to a URL the operator configured. This pins the reviewed call sites, so a new outbound request fails
 * here until someone reviews where its host comes from. A feature that must fetch a URL it was given (domain
 * intelligence, plan A11) needs a fetch that refuses private, loopback, link-local and cloud metadata addresses at
 * connect time, not only by name; add it here when it exists.
 */
const ROOT = path.resolve(import.meta.dirname, "../..");
const walk = (dir: string, ext: RegExp): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? (name === "node_modules" ? [] : walk(full, ext)) : ext.test(name) ? [full] : [];
  });
const rel = (f: string) => path.relative(ROOT, f).replaceAll("\\", "/");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

// Server code: lib (except the browser's own API client), the API routes, Watchtower and the MCP server.
const serverFiles = [...walk(path.join(ROOT, "lib"), /\.ts$/), ...walk(path.join(ROOT, "app", "api"), /\.ts$/), ...walk(path.join(ROOT, "watchtower"), /\.ts$/), ...walk(path.join(ROOT, "mcp"), /\.ts$/)]
  .map(rel)
  .filter((f) => !f.startsWith("lib/client/"));

/** Every server file that makes a request, how many call sites, and where the host comes from (reviewed). */
const REVIEWED: Record<string, { calls: number; host: string; offWithOwnRpcOnly?: string }> = {
  "lib/ai/gemini.ts": { calls: 2, host: "fixed: generativelanguage.googleapis.com", offWithOwnRpcOnly: "lib/ai/gemini.ts" },
  "lib/token/rugcheck.ts": { calls: 1, host: "fixed: api.rugcheck.xyz (the mint is a validated address in the path)", offWithOwnRpcOnly: "lib/token/rugcheck.ts" },
  "lib/verify/upgrade.ts": { calls: 1, host: "fixed: verify.osec.io (the program id is URL-encoded in the path)", offWithOwnRpcOnly: "lib/verify/upgrade.ts" },
  "lib/solana/client.ts": { calls: 1, host: "operator: Helius from HELIUS_API_KEY, SOLANA_FALLBACK_RPC_URL, or the public RPC; PRESIGN_ONLY_RPC_URL alone when it is set" },
  "lib/api/shared-store.ts": { calls: 1, host: "operator: UPSTASH_REDIS_REST_URL / KV_REST_API_URL", offWithOwnRpcOnly: "lib/api/shared-store.ts" },
  "lib/api/alerts.ts": { calls: 1, host: "operator: PRESIGN_ALERT_WEBHOOK_URL, https only", offWithOwnRpcOnly: "lib/api/alerts.ts" },
  "watchtower/io.ts": { calls: 3, host: "operator: PRESIGN_API_URL and ALERT_WEBHOOK_URL; fixed: api.telegram.org" },
  "watchtower/main.ts": { calls: 1, host: "the injected fetch watchtower/io.ts uses" },
};

afterEach(() => vi.restoreAllMocks());

describe("outbound requests (plan A3-10)", () => {
  it("every server file that makes a request is reviewed, with its number of call sites", () => {
    const found: Record<string, number> = {};
    for (const f of serverFiles) {
      const n = read(f).match(/\bfetch\(/g)?.length ?? 0;
      if (n) found[f] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(REVIEWED).map(([f, r]) => [f, r.calls])));
  });

  it("with PRESIGN_ONLY_RPC_URL, every request of the web server except the RPC's checks the setting (plan 2.3; own-rpc-only.test.ts runs them)", () => {
    // Watchtower is its own process: it sends alerts where its operator tells it to.
    const unchecked = Object.entries(REVIEWED).filter(([f, r]) => !r.offWithOwnRpcOnly && !f.startsWith("watchtower/")).map(([f]) => f);
    expect(unchecked).toEqual(["lib/solana/client.ts"]);
    for (const r of Object.values(REVIEWED)) if (r.offWithOwnRpcOnly) expect(read(r.offWithOwnRpcOnly), r.offWithOwnRpcOnly).toContain("onlyRpcMode()");
    // Claude is reached through its SDK, which makes its own request.
    expect(serverFiles.filter((f) => /from "@anthropic-ai\/sdk"/.test(read(f)) && /new Anthropic\(/.test(read(f)))).toEqual(["lib/ai/client.ts"]);
    expect(read("lib/ai/client.ts")).toContain("if (onlyRpcMode()) return null;");
  });

  it("no other HTTP, socket or DNS client is used on the server", () => {
    for (const f of serverFiles) expect(read(f), f).not.toMatch(/from "(node:)?(http|https|net|tls|dns|http2)"|from "(undici|axios|got|node-fetch)"|new WebSocket\(|XMLHttpRequest/);
  });

  it("fixed hosts are https constants", () => {
    expect(read("lib/ai/gemini.ts")).toMatch(/^const BASE = "https:\/\/generativelanguage\.googleapis\.com\//m);
    expect(read("lib/token/rugcheck.ts")).toMatch(/^const BASE_URL = "https:\/\/api\.rugcheck\.xyz\//m);
    expect(read("lib/verify/upgrade.ts")).toMatch(/fetch\(`https:\/\/verify\.osec\.io\/status\/\$\{encodeURIComponent\(program\)\}`/);
    expect(read("watchtower/io.ts")).toMatch(/fetch\(`https:\/\/api\.telegram\.org\/bot\$\{cfg\.token\}\//);
  });

  it("an IDL stored on chain as a URL is refused, not fetched (a program could point it at a private address)", async () => {
    const program = Keypair.generate().publicKey;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const account = (source: number, body: string) => {
      const data = Buffer.alloc(96 + body.length);
      data[0] = 2;
      program.toBuffer().copy(data, 1);
      data[66] = 1; // canonical
      data[83] = 0; // encoding: none
      data[84] = 0; // compression: none
      data[85] = 1; // format: JSON
      data[86] = source; // data source: 0 direct, 1 URL, 2 external account
      data.writeUInt32LE(body.length, 87);
      data.write(body, 96);
      return new Uint8Array(data);
    };
    expect((await parseMetadataIdl(account(0, JSON.stringify({ instructions: [] })), program.toBase58())).instructions).toEqual([]);
    for (const source of [1, 2]) await expect(parseMetadataIdl(account(source, "http://169.254.169.254/latest/meta-data/"), program.toBase58())).rejects.toThrow(/Unsupported metadata form/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the UI never loads a URL that came from chain data (token metadata URIs): no request to an attacker's host", () => {
    for (const f of [...walk(path.join(ROOT, "components"), /\.tsx?$/), ...walk(path.join(ROOT, "app"), /\.tsx$/)].map(rel)) {
      expect(read(f), f).not.toMatch(/(src|href|srcSet)=\{[^}]*\b(uri|jsonUri|externalUrl|image)\b/);
    }
  });
});
