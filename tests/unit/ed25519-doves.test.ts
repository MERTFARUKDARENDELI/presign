import { createHash } from "node:crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { decodeJupiterDoves, JUPITER_DOVES_IX } from "@/lib/trade/jupiter-doves";
import { decodeEd25519 } from "@/lib/transaction/ed25519";
import fixture from "../fixtures/jupiter-perps-2026-12-03.json";

// The Ed25519 and Doves oracle instructions inside an order Jupiter's Perps API built (public data, never signed).
const api = fixture.api["short5-btc"];
const tx = VersionedTransaction.deserialize(Buffer.from(api.response.serializedTxBase64, "base64"));
const keys = [...tx.message.staticAccountKeys.map((k) => k.toBase58()), ...api.loadedAddresses.writable, ...api.loadedAddresses.readonly];
const ixs = tx.message.compiledInstructions;
const byProgram = (id: string) => {
  const i = ixs.findIndex((c) => keys[c.programIdIndex] === id && (id !== "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e" || c.data.length > 8));
  return { index: i, data: Uint8Array.from(ixs[i].data), accounts: ixs[i].accountKeyIndexes.map((k) => keys[k]) };
};
const ed = byProgram("Ed25519SigVerify111111111111111111111111111");
const lazer = byProgram("DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e");
const dataOf = (i: number) => (ixs[i] ? Uint8Array.from(ixs[i].data) : null);
const b58 = (b: Uint8Array) => new PublicKey(b).toBase58();

describe("Ed25519 signature verification", () => {
  it("reads the key and message it checks from the instruction they live in", () => {
    const d = decodeEd25519(ed.data, ed.index, dataOf, b58);
    expect(d.parsed).toBe(true);
    expect(d.checks).toEqual([{ publicKeyInstruction: lazer.index, messageInstruction: lazer.index, signatureInstruction: lazer.index, publicKey: b58(lazer.data.subarray(80, 112)), messageBytes: 50, message: lazer.data.subarray(114, 164) }]);
  });

  it("0xFFFF points at its own data", () => {
    const own = Buffer.alloc(2 + 14 + 64 + 32 + 5);
    own[0] = 1;
    [16, 0xffff, 80, 0xffff, 112, 5, 0xffff].forEach((v, k) => own.writeUInt16LE(v, 2 + k * 2));
    own.fill(7, 80, 112);
    const d = decodeEd25519(Uint8Array.from(own), 3, () => null, b58);
    expect(d).toMatchObject({ parsed: true, checks: [{ publicKeyInstruction: 3, publicKey: b58(Buffer.alloc(32, 7)), messageBytes: 5 }] });
  });

  it.each([
    ["no signatures", () => Uint8Array.from([0, 0])],
    ["a count the data does not hold", () => Uint8Array.from([...ed.data.subarray(0, 1).map(() => 2), ...ed.data.subarray(1)])],
    ["an offsets table cut short", () => ed.data.subarray(0, 10)],
    ["a message past the end of its instruction", () => {
      const c = Buffer.from(ed.data);
      c.writeUInt16LE(200, 2 + 10);
      return Uint8Array.from(c);
    }],
    ["an instruction that does not exist", () => {
      const c = Buffer.from(ed.data);
      c.writeUInt16LE(40, 2 + 6);
      return Uint8Array.from(c);
    }],
    ["empty data", () => new Uint8Array()],
  ])("%s: not parsed", (_label, make) => {
    expect(decodeEd25519(make(), ed.index, dataOf, b58)).toMatchObject({ type: "ed25519:verify", parsed: false, checks: [] });
  });
});

describe("Jupiter Doves oracle", () => {
  it("every discriminator is Anchor's sha256('global:<snake_case name>')[..8]", () => {
    for (const [hex, spec] of Object.entries(JUPITER_DOVES_IX)) {
      const snake = spec.name.replace(/([A-Z])/g, "_$1").toLowerCase();
      expect(createHash("sha256").update(`global:${snake}`).digest().subarray(0, 8).toString("hex"), spec.name).toBe(hex);
    }
  });

  it("a Pyth Lazer update: message size, the Ed25519 instruction it relies on, and the feeds it writes", () => {
    expect(decodeJupiterDoves(lazer.data, lazer.accounts)).toMatchObject({ type: "jupiterDoves:updateManyWithPythLazer", parsed: true, info: { messageBytes: "152", ed25519Instruction: String(ed.index), signatureIndex: "0", feeds: "1" } });
  });

  it.each([
    ["truncated", (b: Buffer) => b.subarray(0, 100)],
    ["a trailing byte", (b: Buffer) => Buffer.concat([b, Buffer.from([0])])],
    ["a length prefix that does not match", (b: Buffer) => {
      const c = Buffer.from(b);
      c.writeUInt32LE(151, 8);
      return c;
    }],
    ["a bool that is not 0 or 1", (b: Buffer) => {
      const c = Buffer.from(b);
      c[c.length - 1] = 2;
      return c;
    }],
  ])("%s: named, not parsed", (_label, mutate) => {
    expect(decodeJupiterDoves(Uint8Array.from(mutate(Buffer.from(lazer.data))), lazer.accounts)).toMatchObject({ type: "jupiterDoves:updateManyWithPythLazer", parsed: false });
  });

  it("an argument-free update with extra bytes is not parsed; one whose arguments are not modeled is named only", () => {
    expect(decodeJupiterDoves(Uint8Array.from([...Buffer.from("3d413ce5eb8efa75", "hex"), 1]), [])?.parsed).toBe(false);
    expect(decodeJupiterDoves(Uint8Array.from(Buffer.from("3d413ce5eb8efa75", "hex")), [])?.parsed).toBe(true);
    expect(decodeJupiterDoves(Uint8Array.from([...Buffer.from("759f52c5cf55ed2d", "hex"), 1, 2, 3]), [])).toMatchObject({ type: "jupiterDoves:updateWithSigner", parsed: false });
    expect(decodeJupiterDoves(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), [])).toBeNull();
  });
});
