import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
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
    expect(directive(buildCsp("n", false), "connect-src")).toBe("connect-src 'self' https://api.mainnet.solana.com https://api.devnet.solana.com wss://api.mainnet.solana.com wss://api.devnet.solana.com");
  });

  it("only an Android browser may open the local websocket a mobile wallet listens on (AUD-18)", () => {
    const sources = (userAgent?: string) => {
      const request = new NextRequest("https://presign-app.vercel.app/verify", userAgent ? { headers: { "user-agent": userAgent } } : undefined);
      return directive(proxy(request).headers.get("content-security-policy")!, "connect-src").split(" ");
    };
    expect(sources("Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36")).toContain("ws://localhost:*");
    for (const other of [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
      undefined,
    ]) expect(sources(other).join(" ")).not.toMatch(/localhost/);
  });

  it("allows exactly the endpoints the wallet context is given (plan A5-01: Solana 1.0 renamed the mainnet host)", () => {
    const allowed = directive(buildCsp("n", false), "connect-src").split(" ");
    for (const url of Object.values(PUBLIC_RPC)) {
      expect(allowed).toContain(url);
      expect(allowed).toContain(url.replace(/^https:/, "wss:"));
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
