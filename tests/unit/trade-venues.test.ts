import { PublicKey, SystemProgram, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor } from "@/lib/agent/gate";
import { RULE_CATALOG } from "@/lib/security/catalog";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { programInfo, UNDECODED_TRADING_VENUES, undecodedTradingVenue } from "@/lib/solana/constants";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { describeInstruction } from "@/lib/transaction/explain";
import { buildTx, key, WALLET } from "../helpers/fixtures";

const W = WALLET.toBase58();
const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const DFLOW = "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH";
const WORLD = "prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM";
const UNKNOWN = key(61).toBase58();

const call = (programId: string) =>
  new TransactionInstruction({ programId: new PublicKey(programId), keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }], data: Buffer.from([1, 2, 3]) });
const decode = (...ixs: TransactionInstruction[]) => decodeTransaction(VersionedTransaction.deserialize(buildTx(ixs).bytes));
const risk = (d: ReturnType<typeof decode>) => evaluateTransactionRisk({ decoded: d, effects: null, wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: {} });
const codes = (d: ReturnType<typeof decode>) => risk(d).signals.map((s) => s.code);

describe("trading venues Presign recognizes but does not decode", () => {
  it("are named, but keep trust \"unknown\" so the rules about unverifiable programs still apply", () => {
    for (const [id, venue] of Object.entries(UNDECODED_TRADING_VENUES)) {
      expect(programInfo(id)).toEqual({ name: venue.name, trust: "unknown" });
      expect(() => new PublicKey(id)).not.toThrow();
    }
    expect(programInfo(UNKNOWN)).toEqual({ name: "Unknown program", trust: "unknown" });
    // Inherited object keys are not venues.
    expect(undecodedTradingVenue("toString")).toBeUndefined();
    expect(undecodedTradingVenue("__proto__")).toBeUndefined();
  });

  it("a Phoenix Perps call raises TRADE_VENUE_NOT_DECODED (LOW) with evidence, not TX_UNKNOWN_PROGRAM", () => {
    const d = decode(call(PHOENIX));
    expect(d.programs.find((p) => p.programId === PHOENIX)).toMatchObject({ name: "Phoenix Perps", trust: "unknown" });
    const r = risk(d);
    const s = r.signals.find((x) => x.code === "TRADE_VENUE_NOT_DECODED");
    expect(s?.severity).toBe("LOW");
    expect(s?.description).toContain("Phoenix Perps");
    const ev = r.evidence.find((e) => e.id === s?.evidenceIds[0]);
    expect(ev?.observed).toContain(PHOENIX);
    expect(codes(d)).not.toContain("TX_UNKNOWN_PROGRAM");
  });

  it("an automated signer may still not act on a venue call alone", () => {
    for (const venue of [PHOENIX, DFLOW, WORLD]) {
      const r = risk(decode(call(venue)));
      expect(r.level).toBe("LOW");
      expect(gateFor(r.level, "COMPLETE", r.signals)).toBe("require_human_review");
    }
  });

  it("a durable-nonce signature for a venue call is still HIGH", () => {
    const d = decode(SystemProgram.nonceAdvance({ noncePubkey: key(80), authorizedPubkey: WALLET }), call(PHOENIX));
    expect(d.usesDurableNonce).toBe(true);
    const r = risk(d);
    expect(r.signals.find((s) => s.code === "TX_UNKNOWN_PROGRAM_DURABLE_NONCE")?.severity).toBe("HIGH");
    expect(gateFor(r.level, "COMPLETE", r.signals)).toBe("block");
  });

  it("near miss: an unrecognized program still gets TX_UNKNOWN_PROGRAM and no venue signal", () => {
    const d = decode(call(UNKNOWN));
    expect(codes(d)).toContain("TX_UNKNOWN_PROGRAM");
    expect(codes(d)).not.toContain("TRADE_VENUE_NOT_DECODED");
  });

  it("a venue next to an unknown program raises both signals", () => {
    const c = codes(decode(call(DFLOW), call(UNKNOWN)));
    expect(c).toContain("TX_UNKNOWN_PROGRAM");
    expect(c).toContain("TRADE_VENUE_NOT_DECODED");
  });

  it("the explanation names the venue and says the order is not checked", () => {
    const d = decode(call(WORLD));
    expect(describeInstruction(d.instructions[0])).toMatch(/World prediction market .* does not decode yet/);
    expect(describeInstruction(decode(call(UNKNOWN)).instructions[0])).toMatch(/an unverified program/);
  });

  it("is listed in the public rule catalog as LOW", () => {
    expect(RULE_CATALOG.find((r) => r.code === "TRADE_VENUE_NOT_DECODED")?.severity).toBe("LOW");
  });
});
