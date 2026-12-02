import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Plan A3-20: the self-host image never carries a secret, never runs as root, and uses the same patched base image
// as Watchtower's; CI builds it and checks that it starts.
const read = (f: string) => readFileSync(path.join(import.meta.dirname, "../..", f), "utf8");
const FROM = /^FROM (\S+)$/m;

describe("self-host image (plan A3-20)", () => {
  const web = read("Dockerfile");
  const watchtower = read("Dockerfile.watchtower");

  it("both images use one Node base pinned by digest, at a release with the CVE-2026-111497 fix (24.22.1 or later)", () => {
    const base = web.match(FROM)?.[1];
    expect(base).toMatch(/^node:24\.\d+\.\d+-slim@sha256:[0-9a-f]{64}$/);
    expect(watchtower.match(FROM)?.[1]).toBe(base);
    const [, minor, patch] = base!.match(/^node:24\.(\d+)\.(\d+)/)!.map(Number);
    expect(minor > 22 || (minor === 22 && patch >= 1)).toBe(true);
  });

  it("runs as the image's unprivileged user and bakes no setting into the image", () => {
    expect(web).toMatch(/^USER node$/m);
    expect(web).not.toMatch(/^(ENV|ARG) [A-Z_]*(SECRET|TOKEN|KEY|PASSWORD|URL)\b/m);
    expect(web).not.toMatch(/COPY [^\n]*\.env/);
  });

  it("the build context is deny-by-default: only what the build needs, and secret-like files never, at any depth", () => {
    const lines = read(".dockerignore").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    expect(lines[0]).toBe("*");
    const included = lines.filter((l) => l.startsWith("!")).map((l) => l.slice(1));
    // Each re-include is reviewed: build inputs only. No dotfile, no environment file, no key, no private note.
    expect(included.sort()).toEqual(["app", "components", "docs/research/multisig-census.json", "extension/src", "lib", "next-env.d.ts", "next.config.ts", "package-lock.json", "package.json", "postcss.config.mjs", "proxy.ts", "public", "tsconfig.json"]);
    // The secret-like patterns come after every re-include, so they win even inside an included directory.
    const lastInclude = Math.max(...lines.map((l, i) => (l.startsWith("!") ? i : -1)));
    for (const pattern of ["**/.env*", "**/*.pem", "**/*.key", "**/.vercel", "**/*.db"]) expect(lines.indexOf(pattern), pattern).toBeGreaterThan(lastInclude);
  });

  it("every secret-like pattern of .gitignore is also kept out of the image", () => {
    const gitignore = read(".gitignore").split(/\r?\n/).map((l) => l.trim());
    const docker = read(".dockerignore").split(/\r?\n/).map((l) => l.trim());
    const secretLike = gitignore.filter((l) => !l.startsWith("#") && !l.startsWith("!") && /(^|\/)\.env|\.pem$|\.key$|secret|credential|(^|\/)\.vercel/i.test(l));
    expect(secretLike.length).toBeGreaterThanOrEqual(3);
    // Each must be excluded at any depth: "**/<pattern>" in .dockerignore.
    for (const p of secretLike) expect(docker, `.gitignore ${p}`).toContain(`**/${p.replace(/^\/+|\/+$/g, "").replace(/^\*\*\//, "")}`);
  });

  it("CI builds the image and checks it starts and serves its pages", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/self-host:[\s\S]*docker build -t presign-self-host:ci \.[\s\S]*node scripts\/ops\/smoke\.mjs http:\/\/localhost:3000 --profile basic/);
  });
});
