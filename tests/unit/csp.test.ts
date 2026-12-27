import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { buildCsp, newNonce } from "@/lib/security/csp";
import { PUBLIC_RPC } from "@/lib/solana/cluster";
import { config, proxy } from "@/proxy";
import nextConfig from "@/next.config";

const directive = (csp: string, name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";

describe("Content Security Policy", () => {
  it("scripts run only with this request's nonce: no inline script, no eval in production, no other host", () => {
    const csp = buildCsp("abc123", false);
    const scripts = directive(csp, "script-src");
    expect(scripts).toContain("'nonce-abc123'");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);
    expect(directive(csp, "default-src")).toBe("default-src 'self'");
    expect(directive(csp, "object-src")).toBe("object-src 'none'");
    expect(directive(csp, "base-uri")).toBe("base-uri 'self'");
    expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive(buildCsp("abc123", true), "script-src")).toContain("'unsafe-eval'");
  });

  it("the page may talk only to itself and the public Solana RPC the wallet adapter uses", () => {
    expect(directive(buildCsp("n", false), "connect-src")).toBe("connect-src 'self' https://api.mainnet.solana.com https://api.devnet.solana.com wss://api.mainnet.solana.com wss://api.devnet.solana.com ws://localhost:*");
  });

  it("allows exactly the endpoints the wallet context is given (plan A5-01: Solana 1.0 renamed the mainnet host)", () => {
    const allowed = directive(buildCsp("n", false), "connect-src").split(" ");
    for (const url of Object.values(PUBLIC_RPC)) {
      expect(allowed).toContain(url);
      expect(allowed).toContain(url.replace(/^https:/, "wss:"));
    }
  });

  it("only /private may reach an RPC provider the person names; no other directive changes, and no other page is widened (plan 2.1)", () => {
    const connect = (path: string) => directive(proxy(new NextRequest(`https://presign-app.vercel.app${path}`)).headers.get("content-security-policy")!, "connect-src");
    const normal = directive(buildCsp("n", false), "connect-src");
    expect(connect("/private")).toBe(`${normal} https: http://localhost:* http://127.0.0.1:*`);
    for (const p of ["/", "/transaction", "/privacy", "/private/x", "/privatex", "/your-data", "/extension/review"]) expect(connect(p), p).toBe(normal);
    const others = (csp: string) => csp.split("; ").filter((d) => !d.startsWith("connect-src"));
    expect(others(buildCsp("n", false, true))).toEqual(others(buildCsp("n", false)));
  });

  it("a server that connects to its own RPC only gives its pages no address but its own (plan 2.3)", () => {
    const connect = (path: string) => directive(proxy(new NextRequest(`https://presign.example.internal${path}`)).headers.get("content-security-policy")!, "connect-src");
    vi.stubEnv("PRESIGN_ONLY_RPC_URL", "https://rpc.example.internal/key-in-path");
    try {
      expect(connect("/transaction")).toBe("connect-src 'self' ws://localhost:*");
      expect(connect("/private")).toBe("connect-src 'self' ws://localhost:* https: http://localhost:* http://127.0.0.1:*");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("every page response gets a fresh nonce, also handed to Next.js on the request", async () => {
    const a = proxy(new NextRequest("https://presign-app.vercel.app/verify"));
    const b = proxy(new NextRequest("https://presign-app.vercel.app/verify"));
    const ca = a.headers.get("content-security-policy")!;
    const cb = b.headers.get("content-security-policy")!;
    const nonceOf = (csp: string) => /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
    expect(nonceOf(ca)).toBeTruthy();
    expect(nonceOf(ca)).not.toBe(nonceOf(cb));
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(ca);
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]{22,}={0,2}$/);
  });

  it("API routes, static files and prefetches are not run through the proxy; no second CSP is set elsewhere", async () => {
    const m = config.matcher[0];
    expect(m.source).toContain("(?!api|_next/static|_next/image|favicon.ico");
    expect(m.missing).toEqual(expect.arrayContaining([{ type: "header", key: "next-router-prefetch" }]));
    // A static CSP header would be enforced next to the nonce one and block every script.
    const headers = (await nextConfig.headers!()).flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
    expect(headers).not.toContain("content-security-policy");
    expect(headers).toEqual(expect.arrayContaining(["x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"]));
  });
});
