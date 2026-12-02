import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET as healthV1 } from "@/app/api/v1/health/route";
import { GET as tokenV1 } from "@/app/api/v1/token/route";
import { GET as tokenRoute } from "@/app/api/token/route";
import { openApiDocument } from "@/lib/api/openapi";
import { resetRateLimits } from "@/lib/api/rate-limit";

// Plan A3-22: a versioned API with a published OpenAPI document that cannot drift from the code.
// Regenerate the published file after a contract change: UPDATE_OPENAPI=1 npx vitest run tests/unit/openapi.test.ts
const ROOT = path.resolve(import.meta.dirname, "../..");
const PUBLISHED = path.join(ROOT, "public", "openapi.json");
const doc = openApiDocument();

describe("versioned API and its OpenAPI document (plan A3-22)", () => {
  it("public/openapi.json is exactly the document the code generates", () => {
    const generated = `${JSON.stringify(doc, null, 2)}\n`;
    if (process.env.UPDATE_OPENAPI === "1") writeFileSync(PUBLISHED, generated);
    expect(existsSync(PUBLISHED)).toBe(true);
    expect(readFileSync(PUBLISHED, "utf8").replace(/\r\n/g, "\n")).toBe(generated);
  });

  it("documents exactly the /api/v1 routes that exist", () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? walk(path.join(dir, n)) : n === "route.ts" ? [path.join(dir, n)] : []));
    const routes = walk(path.join(ROOT, "app", "api", "v1")).map((f) => `/${path.relative(path.join(ROOT, "app"), path.dirname(f)).replaceAll("\\", "/")}`).sort();
    expect(Object.keys(doc.paths).sort()).toEqual(routes);
  });

  it("request bodies come from the schemas the routes validate with", () => {
    const analyze = doc.paths["/api/v1/transaction/analyze"].post.requestBody.content["application/json"].schema as { required?: string[]; properties?: Record<string, unknown> };
    expect(analyze.required).toEqual(["input"]);
    expect(Object.keys(analyze.properties ?? {}).sort()).toEqual(["input", "policy", "walletAddress"]);
    const inspect = doc.paths["/api/v1/multisig/inspect"].post.requestBody.content["application/json"].schema as { required?: string[]; properties?: Record<string, unknown> };
    expect(Object.keys(inspect.properties ?? {}).sort()).toEqual(["input", "policy", "signer"]);
  });

  it("the gate and verdict enums are the engine's own", () => {
    const text = JSON.stringify(doc);
    expect(text).toContain(JSON.stringify(["block", "require_human_review", "no_known_risk"]));
    expect(text).toContain(JSON.stringify(["SAFE", "LOW", "MEDIUM", "HIGH", "CRITICAL", "UNKNOWN"]));
  });

  it("a v1 route answers exactly like its unversioned route (the old clients keep working)", async () => {
    resetRateLimits();
    const h = (await (await healthV1(new Request("https://presign-app.vercel.app/api/v1/health", { headers: { "x-forwarded-for": "10.5.5.5" } }))).json()) as { success: boolean; data: Record<string, unknown> };
    expect(h.success).toBe(true);
    expect(h.data).toHaveProperty("cluster");
    const bad = (u: string, f: typeof tokenRoute) => f(new Request(`https://presign-app.vercel.app${u}?mint=not-a-mint`, { headers: { "x-forwarded-for": "10.5.5.6" } }));
    const [v1, old] = await Promise.all([bad("/api/v1/token", tokenV1), bad("/api/token", tokenRoute)]);
    expect(v1.status).toBe(400);
    expect(old.status).toBe(400);
    expect((await v1.json()).error.code).toBe((await old.json()).error.code);
  });
});
