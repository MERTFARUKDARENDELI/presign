import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as chatRoute } from "@/app/api/ai/chat/route";
import { POST as diagnoseRoute } from "@/app/api/ai/diagnose/route";
import { POST as cleanupPrepareRoute } from "@/app/api/cleanup/prepare/route";
import { POST as cleanupSubmitRoute } from "@/app/api/cleanup/submit/route";
import { POST as demoCleanupRoute } from "@/app/api/demo/cleanup/route";
import { POST as guardPrepareRoute } from "@/app/api/guard/prepare/route";
import { POST as demoRequestRoute } from "@/app/api/presign/demo/request/route";
import { POST as approveRoute } from "@/app/api/presign/signing/approve/route";
import { POST as explainRoute } from "@/app/api/presign/signing/explain/route";
import { DELETE as sessionDelete } from "@/app/api/presign/session/route";
import { POST as submitRoute } from "@/app/api/transaction/submit/route";
import { resetRateLimits } from "@/lib/api/rate-limit";

// Audit 2026-10-18 (SEC-003): the routes that act on the session cookies relied on SameSite alone. A page on the same
// site but another origin (a hostile subdomain of a custom domain) was not refused, and a text/plain "simple" POST was
// parsed as JSON. Now: a body must be application/json, and an Origin (when sent) must be Presign's own host.

const HOST = "presign.example";
let n = 0;
function req(path: string, headers: Record<string, string>, body: string | null = "{}", method = "POST") {
  return new Request(`https://${HOST}${path}`, { method, headers: { host: HOST, "x-forwarded-for": `10.77.${Math.floor(++n / 250)}.${n % 250}`, ...headers }, body });
}
async function code(res: Response) {
  return { status: res.status, body: (await res.json()) as { error: { code: string; details?: { reason?: string } } | null } };
}

beforeEach(() => resetRateLimits());

describe("cookie-bound routes refuse cross-origin and non-JSON requests before anything else", () => {
  const routes: Array<[string, (r: Request) => Promise<Response>]> = [
    ["/api/presign/signing/approve", approveRoute],
    ["/api/presign/signing/explain", explainRoute],
    ["/api/transaction/submit", submitRoute],
    // Audit 2026-12-25 (PS-SEC-02): these spend AI budget and RPC calls, or relay, for any page that could post to them.
    ["/api/ai/chat", chatRoute],
    ["/api/cleanup/prepare", cleanupPrepareRoute],
    ["/api/cleanup/submit", cleanupSubmitRoute],
    ["/api/guard/prepare", guardPrepareRoute],
    ["/api/demo/cleanup", demoCleanupRoute],
    ["/api/presign/demo/request", demoRequestRoute],
  ];

  it.each(routes)("%s: a text/plain body is not parsed (400)", async (path, route) => {
    const r = await code(await route(req(path, { "content-type": "text/plain" })));
    expect(r.status).toBe(400);
    expect(r.body.error?.code).toBe("INVALID_INPUT");
  });

  it.each(routes)("%s: an Origin from another host — a same-site subdomain included — is refused (409)", async (path, route) => {
    for (const origin of ["https://evil.example", `https://attacker.${HOST}`, "null"]) {
      const r = await code(await route(req(path, { "content-type": "application/json", origin })));
      expect(r.status, origin).toBe(409);
      expect(r.body.error?.details?.reason).toBe("CROSS_ORIGIN");
    }
  });

  it.each(routes)("%s: Sec-Fetch-Site cross-site is refused even without an Origin", async (path, route) => {
    const r = await code(await route(req(path, { "content-type": "application/json", "sec-fetch-site": "cross-site" })));
    expect(r.body.error?.details?.reason).toBe("CROSS_ORIGIN");
  });

  it.each(routes)("%s: Presign's own page, or a client that sends no Origin, passes this check (and fails later, on the empty body)", async (path, route) => {
    const cases: Array<Record<string, string>> = [{ "content-type": "application/json; charset=utf-8", origin: `https://${HOST}`, "sec-fetch-site": "same-origin" }, { "content-type": "application/json" }];
    for (const headers of cases) {
      const r = await code(await route(req(path, headers)));
      expect(r.body.error?.details?.reason).not.toBe("CROSS_ORIGIN");
      expect(r.status).toBe(400);
    }
  });

  it("logging out (DELETE /api/presign/session) is refused from another origin, allowed from Presign's page", async () => {
    expect((await code(await sessionDelete(req("/api/presign/session", { origin: "https://evil.example" }, null, "DELETE")))).status).toBe(409);
    expect((await sessionDelete(req("/api/presign/session", { origin: `https://${HOST}` }, null, "DELETE"))).status).toBe(200);
  });

  it("the AI key check has no body to declare, but is refused from another origin", async () => {
    for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }] as Array<Record<string, string>>) {
      expect((await code(await diagnoseRoute(req("/api/ai/diagnose", headers, null)))).body.error?.details?.reason).toBe("CROSS_ORIGIN");
    }
  });
});

describe("no route that changes or spends something is left out", () => {
  /** Open to other origins on purpose: no session, no relay, the same answer for everyone. */
  const PUBLIC: Record<string, string> = {
    "transaction/analyze": "public analysis API",
    "multisig/inspect": "public analysis API",
    "v1/transaction/analyze": "versioned alias of the public API",
    "v1/multisig/inspect": "versioned alias of the public API",
    "presign/signing/verify-approval": "called by a dApp's server to check a sealed approval",
  };
  const routes = readdirSync("app/api", { recursive: true, encoding: "utf8" })
    .map((p) => p.replaceAll("\\", "/"))
    .filter((p) => p.endsWith("/route.ts"))
    .map((p) => ({ name: p.slice(0, -"/route.ts".length), source: readFileSync(`app/api/${p}`, "utf8") }))
    .filter((r) => /export\s+(const|async function|function)\s+(POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(POST|PUT|PATCH|DELETE)\b/.test(r.source));

  it("every POST / PUT / PATCH / DELETE route checks the origin or is on the public list", () => {
    expect(routes.length).toBeGreaterThan(15);
    const unchecked = routes.filter((r) => !/^\s*assertSameOriginRequest\(request/m.test(r.source)).map((r) => r.name);
    expect(unchecked.sort()).toEqual(Object.keys(PUBLIC).sort());
  });
});
