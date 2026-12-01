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

  it("environment files and local build output never enter the build context", () => {
    const ignore = read(".dockerignore").split(/\r?\n/);
    for (const entry of [".env", ".env.*", "node_modules", ".next", ".git", "docs/internal"]) expect(ignore).toContain(entry);
    expect(ignore).toContain("!.env.example");
  });

  it("CI builds the image and checks it starts and serves its pages", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/self-host:[\s\S]*docker build -t presign-self-host:ci \.[\s\S]*node scripts\/ops\/smoke\.mjs http:\/\/localhost:3000 --profile basic/);
  });
});
