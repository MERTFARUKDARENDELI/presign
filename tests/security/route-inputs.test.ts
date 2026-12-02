import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { historyLimitSchema } from "@/lib/validation/schemas";

/**
 * Static guard (plan A3-09): every API route goes through withApi (rate limit, error mapping, no internal details),
 * reads its input only through readJsonBody (a size limit) or the query string, passes every input it reads straight
 * into a zod schema, and answers only through ok() / fail() (the { success, data, error } envelope, bigint-safe).
 * A new route that skips any of this fails here.
 */
const ROOT = path.resolve(import.meta.dirname, "../..");
const routes = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? routes(full) : name === "route.ts" ? [full] : [];
  });
const files = routes(path.join(ROOT, "app", "api")).map((f) => ({ rel: path.relative(ROOT, f).replaceAll("\\", "/"), src: readFileSync(f, "utf8") }));
const code = (src: string) => src.replace(/^import .*$/gm, "");

describe("API routes: input and output contracts (plan A3-09)", () => {
  it("finds the routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(25);
  });

  // A versioned route (plan A3-22) is only an alias: it binds the handler of the unversioned route at the same path,
  // which every other check here covers. It can never be a second implementation.
  const isVersionAlias = (rel: string) => rel.startsWith("app/api/v1/");

  it("every exported handler is wrapped in withApi", () => {
    for (const { rel, src } of files) {
      const handlers = src.match(/^export (const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b.*$/gm) ?? [];
      expect(handlers.length, rel).toBeGreaterThan(0);
      if (isVersionAlias(rel)) continue;
      for (const h of handlers) expect(h, rel).toMatch(/^export const (GET|POST|PUT|PATCH|DELETE) = withApi\(/);
    }
  });

  it("a /api/v1 route only re-exports the unversioned route at the same path (plan A3-22)", () => {
    const aliases = files.filter((f) => isVersionAlias(f.rel));
    expect(aliases.map((f) => f.rel).sort()).toEqual(["app/api/v1/health/route.ts", "app/api/v1/multisig/inspect/route.ts", "app/api/v1/token/route.ts", "app/api/v1/transaction/analyze/route.ts"]);
    for (const { rel, src } of aliases) {
      const target = rel.replace("app/api/v1/", "@/app/api/").replace(/\.ts$/, "");
      const lines = code(src).split(/\r?\n/).filter((l) => l.trim() && !/^\s*(\/\/|\/\*\*|\*)/.test(l));
      const method = src.match(/^import \{ (GET|POST) as handler \} from "([^"]+)";$/m);
      expect(method?.[2], rel).toBe(target);
      expect(files.some((f) => f.rel === `${target.replace("@/", "")}.ts`), `${rel}: the unversioned route exists`).toBe(true);
      // Nothing else: the handler, and at most the same maxDuration as a literal.
      for (const l of lines) expect(l, rel).toMatch(new RegExp(`^export const (${method?.[1]} = handler|maxDuration = \\d+);$`));
    }
  });

  it("input is read only through readJsonBody or the query string, never another body reader", () => {
    for (const { rel, src } of files) expect(code(src), rel).not.toMatch(/\.(json|text|formData|arrayBuffer|blob)\(\)|\.body\b(?!\s*:)/);
  });

  it("every body and every query parameter a route reads goes straight into a zod schema", () => {
    let inputs = 0;
    for (const { rel, src } of files) {
      const body = code(src);
      const reads = body.match(/readJsonBody\(/g)?.length ?? 0;
      const parsed = body.match(/\.parse\(await readJsonBody\(/g)?.length ?? 0;
      expect(parsed, `${rel}: every readJsonBody(...) is the argument of a schema's .parse(...)`).toBe(reads);
      for (const line of body.split("\n").filter((l) => /\.get\(/.test(l) && /params|searchParams/i.test(l))) expect(line.trim(), `${rel}: a query parameter read outside a schema`).toMatch(/\.parse\(/);
      inputs += reads + (body.match(/searchParams/g)?.length ?? 0);
    }
    expect(inputs).toBeGreaterThan(20);
  });

  it("every route answers through ok() / fail() or a thrown AppError, never a hand-made Response", () => {
    for (const { rel, src } of files) {
      expect(code(src), rel).not.toMatch(/new Response\(|NextResponse|Response\.json\(|Response\.redirect\(/);
      if (!isVersionAlias(rel)) expect(src, rel).toMatch(/\bok\(|\bfail\(|throw new AppError\(/);
    }
  });

  it("errors sent to clients carry no internals: no AppError is built from a caught error's message, stack or text (plan A3-12)", () => {
    const sources = [...routes(path.join(ROOT, "app", "api")), ...(function all(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        return statSync(full).isDirectory() ? all(full) : /\.ts$/.test(name) ? [full] : [];
      });
    })(path.join(ROOT, "lib"))];
    expect(sources.length).toBeGreaterThan(100);
    for (const f of sources) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/new AppError\(([\s\S]*?)\);/g)) expect(m[1], path.relative(ROOT, f)).not.toMatch(/\b(error|err|e|cause|reason)\.(message|stack)\b|String\((error|err|e)\)|`[^`]*\$\{(error|err|e)\}/);
    }
  });

  it("the history limit is a schema with the route's old behavior: an integer clamped to 1–50, default 20", () => {
    expect([null, "", "abc", "0", "-5", "1", "20", "37", "50", "51", "9999", "7.9"].map((v) => historyLimitSchema.parse(v))).toEqual([20, 20, 20, 20, 1, 1, 20, 37, 50, 50, 50, 7]);
  });
});
