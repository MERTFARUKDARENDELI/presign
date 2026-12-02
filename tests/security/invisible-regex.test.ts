import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanName } from "@/lib/presign/connection";
import { analyzeMessage } from "@/lib/presign/message";

// Audit 2026-10-18 (REGEX-001): the hidden-character classes of connection.ts and message.ts were written with the
// invisible characters themselves, so a reviewer could not see what they matched. They are \uXXXX escapes now; the
// code points are exactly the ones before.

const HIDDEN = [0x00ad, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff];
const INVISIBLE_LITERAL = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/;

describe("hidden-character classes", () => {
  it("contain no literal invisible character in the source", () => {
    for (const f of ["lib/presign/connection.ts", "lib/presign/message.ts"]) expect(INVISIBLE_LITERAL.test(readFileSync(f, "utf8")), f).toBe(false);
  });

  it("no source file anywhere contains a literal invisible or bidi character (2026-12-02: watchtower, mcp, well-known tokens had some)", () => {
    // Built from code points, so this test file adds none of its own.
    const literal = new RegExp(`[${[[0xad, 0xad], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("")}]`);
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx|mjs|js)$/.test(name) ? [full] : [];
      });
    const files = ["lib", "app", "components", "watchtower", "mcp", path.join("extension", "src"), "scripts"].flatMap((d) => walk(d));
    expect(files.length).toBeGreaterThan(200);
    for (const f of files) expect(literal.test(readFileSync(f, "utf8")), f).toBe(false);
  });

  it.each(HIDDEN.map((c) => [`U+${c.toString(16).toUpperCase().padStart(4, "0")}`, c]))("%s is removed from a connection name and flagged in a message", (_, c) => {
    const ch = String.fromCharCode(c as number);
    expect(cleanName(`Pay${ch}Pal`)).toBe("PayPal");
    const r = analyzeMessage(new TextEncoder().encode(`Sign in to dapp.example${ch} now`), { expectedHost: null });
    expect(r.risk.signals.map((s) => s.code)).toContain("MSG_HIDDEN_CHARACTERS");
  });

  it("ordinary text is untouched", () => {
    expect(cleanName("Jupiter Exchange")).toBe("Jupiter Exchange");
    expect(analyzeMessage(new TextEncoder().encode("Sign in to dapp.example"), { expectedHost: null }).risk.signals.map((s) => s.code)).not.toContain("MSG_HIDDEN_CHARACTERS");
  });
});
