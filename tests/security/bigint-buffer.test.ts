import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createTransferCheckedInstruction, decodeTransferCheckedInstruction } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { toBigIntBE, toBigIntLE, toBufferBE, toBufferLE } from "bigint-buffer";

// GHSA-3gc7-fjrx-p6mg (plan A5-13): bigint-buffer's native toBigIntLE() can overflow a buffer and no release fixes it.
// package.json overrides it, for every package in the tree, with vendor/bigint-buffer.
describe("bigint-buffer is Presign's own JavaScript version", () => {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as { packages: Record<string, { resolved?: string; link?: boolean; name?: string }> };

  it("no copy of the original, nor of its native loader, is in the lockfile", () => {
    const copies = Object.entries(lock.packages).filter(([path]) => /(^|\/)bigint-buffer$/.test(path));
    expect(copies.map(([path]) => path).sort()).toEqual(["node_modules/bigint-buffer", "vendor/bigint-buffer"]);
    expect(lock.packages["node_modules/bigint-buffer"]).toEqual({ resolved: "vendor/bigint-buffer", link: true });
    expect(JSON.stringify(lock)).not.toContain("registry.npmjs.org/bigint-buffer");
    expect(lock.packages["node_modules/bindings"]).toBeUndefined();
  });

  it("the token library loads this version", () => {
    const fromTokenLibrary = createRequire(createRequire(import.meta.url).resolve("@solana/buffer-layout-utils"));
    expect(fromTokenLibrary.resolve("bigint-buffer").replaceAll("\\", "/")).toContain("/vendor/bigint-buffer/index.js");
  });

  it("reads and writes the values Node's own u64 functions do", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }), (n) => {
        const le = Buffer.alloc(8);
        const be = Buffer.alloc(8);
        le.writeBigUInt64LE(n);
        be.writeBigUInt64BE(n);
        expect(toBufferLE(n, 8).equals(le) && toBufferBE(n, 8).equals(be)).toBe(true);
        expect([toBigIntLE(le), toBigIntBE(be)]).toEqual([n, n]);
      }),
    );
  });

  it("any length round-trips (u128 and wider, and the empty buffer), and the input is not changed", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), (bytes) => {
        const before = Uint8Array.from(bytes);
        expect(Uint8Array.from(toBufferLE(toBigIntLE(bytes), bytes.length))).toEqual(before);
        expect(Uint8Array.from(toBufferBE(toBigIntBE(bytes), bytes.length))).toEqual(before);
        expect(bytes).toEqual(before);
      }),
    );
  });

  it.each([2n ** 64n, 2n ** 80n, -1n])("%s does not fit in 8 bytes: an error, never other digits", (n) => {
    expect(() => toBufferLE(n, 8)).toThrow(RangeError);
    expect(() => toBufferBE(n, 8)).toThrow(RangeError);
  });

  it("a token transfer carries exactly its amount, and one above u64 cannot be built", () => {
    const [a, b, c, d] = Array.from({ length: 4 }, () => Keypair.generate().publicKey);
    for (const amount of [0n, 1n, 1_000_000n, 2n ** 64n - 1n]) {
      const ix = createTransferCheckedInstruction(a, b, c, d, amount, 6);
      expect(ix.data.readBigUInt64LE(1)).toBe(amount);
      expect(decodeTransferCheckedInstruction(ix).data.amount).toBe(amount);
    }
    expect(() => createTransferCheckedInstruction(a, b, c, d, 2n ** 64n, 6)).toThrow(RangeError);
  });
});

describe("the self-host image gets the local package", () => {
  it("every path the Dockerfile copies by name is let through by .dockerignore", () => {
    const allowed = readFileSync(".dockerignore", "utf8").split(/\r?\n/).filter((l) => l.startsWith("!")).map((l) => l.slice(1));
    const copied = [...readFileSync("Dockerfile", "utf8").matchAll(/^COPY (.+)$/gm)].flatMap((m) => m[1].trim().split(/\s+/).slice(0, -1)).filter((p) => p !== ".");
    expect(copied).toContain("vendor");
    for (const path of copied) expect(allowed.some((a) => a === path || a.startsWith(`${path}/`)), path).toBe(true);
    // The lockfile resolves the package from this directory, so exactly it has to be in the context.
    const local = Object.values((JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> }).dependencies).filter((v) => v.startsWith("file:")).map((v) => v.slice(5));
    expect(local.length).toBeGreaterThan(0);
    for (const path of local) expect(allowed).toContain(path);
  });
});
