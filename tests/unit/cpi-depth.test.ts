import { createApproveInstruction, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID as SPL_TOKEN_PROGRAM } from "@solana/spl-token";
import { SystemProgram, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RULE_CATALOG } from "@/lib/security/catalog";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { TOKEN_PROGRAM_ID } from "@/lib/solana/constants";
import { decodeTransaction, U64_MAX } from "@/lib/transaction/decoder";
import { applyInnerInstructions, MAX_STACK_HEIGHT, noteIncompleteInner } from "@/lib/transaction/inner";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import { ATTACKER, buildTx, key, MINT, WALLET, WALLET_ATA } from "../helpers/fixtures";

// Plan A5-02: SIMD-0268 raises the CPI nesting limit from 4 to 8 (stack height 5 → 9). Every inner record must be
// decoded and placed at whatever depth it runs, and a record that cannot be placed makes the analysis PARTIAL.

const W = WALLET.toBase58();
const A = ATTACKER.toBase58();
/** Eight programs that call each other: P[0] is called by the top-level instruction, P[7] at the deepest level. */
const P = Array.from({ length: 8 }, (_, i) => key(100 + i));
const READONLY_ACCOUNT = key(120);

/** A top-level call into P[0]; every account the calls below touch is in the transaction, as the runtime requires. */
function topLevelCall(): DecodedTransaction {
  const ix = new TransactionInstruction({
    programId: P[0],
    keys: [
      { pubkey: WALLET, isSigner: true, isWritable: true },
      { pubkey: ATTACKER, isSigner: false, isWritable: true },
      { pubkey: WALLET_ATA, isSigner: false, isWritable: true },
      { pubkey: READONLY_ACCOUNT, isSigner: false, isWritable: false },
      { pubkey: SPL_TOKEN_PROGRAM, isSigner: false, isWritable: false },
      ...P.slice(1).map((p) => ({ pubkey: p, isSigner: false, isWritable: false })),
    ],
    data: Buffer.from([1]),
  });
  return decodeTransaction(VersionedTransaction.deserialize(buildTx([ix]).bytes));
}

/**
 * A transaction every part of which Presign identifies (an associated-token-account creation), so that its analysis is
 * COMPLETE and any PARTIAL comes from the call tree alone. (A call into an unknown program is PARTIAL by itself.)
 */
function identifiedCall(): DecodedTransaction {
  const ix = createAssociatedTokenAccountIdempotentInstruction(WALLET, WALLET_ATA, WALLET, MINT);
  return decodeTransaction(VersionedTransaction.deserialize(buildTx([ix]).bytes));
}
const systemTransfer = (stackHeight: unknown) => {
  const t = SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: WALLET_ATA, lamports: 2_039_280 });
  return { programId: t.programId.toBase58(), accounts: t.keys.map((k) => k.pubkey.toBase58()), data: bs58.encode(t.data), stackHeight };
};

/** A raw inner record (simulateTransaction's shape for a program the RPC does not parse) at a given stack height. */
const call = (program: string, stackHeight: unknown, accounts = [W]) => ({ programId: program, accounts, data: bs58.encode([7]), stackHeight });
const approve = createApproveInstruction(WALLET_ATA, ATTACKER, WALLET, U64_MAX, [], SPL_TOKEN_PROGRAM);
const deepApprove = (stackHeight: number) => ({ programId: TOKEN_PROGRAM_ID, accounts: approve.keys.map((k) => k.pubkey.toBase58()), data: bs58.encode(approve.data), stackHeight });
const malformed = (stackHeight: number) => ({ programId: TOKEN_PROGRAM_ID, accounts: [W], data: "0OIl", stackHeight });

/** The eight-level fixture: P[1]..P[7] each one level below the last (heights 2..8), then an unlimited approval at 9. */
function eightLevels() {
  return [{ index: 0, instructions: [...P.slice(1).map((p, i) => call(p.toBase58(), i + 2)), deepApprove(9)] }];
}

const risk = (d: DecodedTransaction) => evaluateTransactionRisk({ decoded: d, effects: null, wallet: W, effectsStatus: "COMPLETE" });
/** A complete, uneventful simulation, so the analysis status reflects the call tree alone. */
const simEffects = (): TransactionEffects => ({ source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 2, preStateSlot: 1, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: W, preLamports: "1000000000", postLamports: "999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [] });
const simulated = (d: DecodedTransaction) => evaluateTransactionRisk({ decoded: d, effects: simEffects(), wallet: W, effectsStatus: "COMPLETE" });
const codes = (d: DecodedTransaction) => risk(d).signals.map((s) => s.code);

describe("A5-02 — eight levels of CPI (SIMD-0268)", () => {
  it("the limit is stack height 9: eight calls below the top-level instruction", () => {
    expect(MAX_STACK_HEIGHT).toBe(9);
  });

  it("places all eight levels: each call points at the one above it, depth 8 at the bottom", () => {
    const d = topLevelCall();
    expect(applyInnerInstructions(d, eightLevels(), "SIMULATION")).toEqual({ applied: 8, malformed: 0, unplaced: 0 });
    expect(d.cpiTree).toEqual({ maxDepth: 8, unplaced: 0, heightsReported: true });
    expect(d.innerInstructions.map((i) => i.stackHeight)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(d.innerInstructions.map((i) => i.callerIndex)).toEqual([null, 0, 1, 2, 3, 4, 5, 6]);
    expect(d.innerInstructions.every((i) => i.parentIndex === 0)).toBe(true);
  });

  it("an approval at depth 8 is judged like one at the top level, and the tree raises nothing", () => {
    const d = topLevelCall();
    applyInnerInstructions(d, eightLevels(), "SIMULATION");
    expect(d.approvals).toContainEqual(expect.objectContaining({ delegate: A, unlimited: true, cpi: true }));
    const r = risk(d);
    expect(r.signals.map((s) => s.code)).toContain("TX_UNLIMITED_APPROVAL");
    expect(r.signals.map((s) => s.code)).not.toContain("TX_CPI_DEPTH_UNVERIFIED");
  });

  it("follows calls back up: siblings share a caller, and a return to level 1 starts from the top-level instruction", () => {
    const d = topLevelCall();
    const [p1, p2, p3, p4] = P.slice(1).map((p) => p.toBase58());
    applyInnerInstructions(d, [{ index: 0, instructions: [call(p1, 2), call(p2, 3), call(p3, 4), call(p4, 3), call(p1, 2), call(p2, 3)] }], "SIMULATION");
    expect(d.innerInstructions.map((i) => i.callerIndex)).toEqual([null, 0, 1, 0, null, 4]);
    expect(d.cpiTree).toMatchObject({ maxDepth: 3, unplaced: 0 });
  });

  it("each top-level instruction's calls form their own tree", () => {
    const d = topLevelCall();
    const [p1, p2] = P.slice(1).map((p) => p.toBase58());
    applyInnerInstructions(d, [{ index: 0, instructions: [call(p1, 2), call(p2, 3)] }, { index: 1, instructions: [call(p1, 2), call(p2, 3)] }], "SIMULATION");
    expect(d.innerInstructions.map((i) => [i.parentIndex, i.callerIndex])).toEqual([[0, null], [0, 0], [1, null], [1, 2]]);
  });

  it("records per call what the transaction lets each account do (signer, writable)", () => {
    const d = topLevelCall();
    applyInnerInstructions(d, [{ index: 0, instructions: [call(P[1].toBase58(), 2, [W, READONLY_ACCOUNT.toBase58(), key(121).toBase58()])] }], "SIMULATION");
    const [wallet, readonly, absent] = d.innerInstructions[0].accounts;
    expect(wallet).toMatchObject({ address: W, txSigner: true, txWritable: true });
    expect(readonly).toMatchObject({ txSigner: false, txWritable: false });
    // An account the transaction does not list gets no privilege (the runtime would refuse the call).
    expect(absent).toMatchObject({ txSigner: false, txWritable: false });
  });
});

describe("A5-02 — a call that cannot be placed makes the analysis PARTIAL (TX_CPI_DEPTH_UNVERIFIED)", () => {
  it("control: identified calls at heights the runtime produces leave the analysis COMPLETE", () => {
    const d = identifiedCall();
    applyInnerInstructions(d, [{ index: 0, instructions: [systemTransfer(2), systemTransfer(3)] }], "SIMULATION");
    const assessment = simulated(d);
    expect(assessment.status).toBe("COMPLETE");
    expect(assessment.signals.map((s) => s.code)).not.toContain("TX_CPI_DEPTH_UNVERIFIED");
  });

  it("the same identified calls with a skipped level: PARTIAL, from the call tree alone", () => {
    const d = identifiedCall();
    applyInnerInstructions(d, [{ index: 0, instructions: [systemTransfer(2), systemTransfer(4)] }], "SIMULATION");
    const assessment = simulated(d);
    expect(assessment.status).toBe("PARTIAL");
    expect(assessment.signals.map((s) => s.code)).toContain("TX_CPI_DEPTH_UNVERIFIED");
    // Not a verdict on its own: a human may continue after reading it; automation waits for review.
    expect(assessment.level).toBe("MEDIUM");
  });

  it.each([
    ["a skipped level (2 → 4)", [2, 4]],
    ["a first call below level 1 (3)", [3]],
    ["a depth beyond SIMD-0268 (stack height 10)", [2, 3, 4, 5, 6, 7, 8, 9, 10]],
    ["an impossible height (1)", [1]],
    ["a fractional height", [2, 2.5]],
    ["a height missing while others have one", [2, null]],
  ])("%s", (_name, heights) => {
    const d = identifiedCall();
    const r = applyInnerInstructions(d, [{ index: 0, instructions: heights.map((h) => systemTransfer(h)) }], "SIMULATION");
    expect(r.unplaced).toBe(1);
    expect(d.cpiTree?.unplaced).toBe(1);
    // The record is still decoded and its effects still count; only its place in the tree is unknown.
    expect(r.applied).toBe(heights.length);
    const assessment = simulated(d);
    expect(assessment.status).toBe("PARTIAL");
    const signal = assessment.signals.find((s) => s.code === "TX_CPI_DEPTH_UNVERIFIED");
    expect(signal).toMatchObject({ severity: "MEDIUM" });
    expect(assessment.evidence.find((e) => e.id === signal!.evidenceIds[0])).toMatchObject({ source: "SIMULATION", label: "Inner (CPI) call tree" });
  });

  it("a call made by an unplaced call is still placed under it", () => {
    const d = topLevelCall();
    applyInnerInstructions(d, [{ index: 0, instructions: [call(P[1].toBase58(), 2), call(P[2].toBase58(), 4), call(P[3].toBase58(), 5)] }], "SIMULATION");
    expect(d.innerInstructions.map((i) => i.callerIndex)).toEqual([null, undefined, 1]);
    expect(d.cpiTree).toMatchObject({ unplaced: 1, maxDepth: 4 });
  });

  it("the effects note says so, and the pipeline marks the effects PARTIAL", () => {
    const effects = { notes: [] } as unknown as TransactionEffects;
    expect(noteIncompleteInner({ malformed: 0, unplaced: 2 }, effects)).toBe(true);
    expect(effects.notes.join(" ")).toMatch(/2 inner \(CPI\) instruction record\(s\) could not be placed in the call tree/);
    expect(noteIncompleteInner({ malformed: 0, unplaced: 0 }, { notes: [] } as unknown as TransactionEffects)).toBe(false);
  });

  it("the catalog lists the rule", () => {
    expect(RULE_CATALOG.find((r) => r.code === "TX_CPI_DEPTH_UNVERIFIED")).toMatchObject({ severity: "MEDIUM", family: "transaction" });
  });
});

describe("A5-02 — near misses that must not fire", () => {
  it("no stack heights at all (older records): calls are listed and judged, depth unknown, nothing unplaced", () => {
    const d = topLevelCall();
    const records = eightLevels()[0].instructions.map((r) => ({ ...r, stackHeight: undefined }));
    expect(applyInnerInstructions(d, [{ index: 0, instructions: records }], "EXECUTED")).toEqual({ applied: 8, malformed: 0, unplaced: 0 });
    expect(d.cpiTree).toEqual({ maxDepth: 0, unplaced: 0, heightsReported: false });
    expect(d.innerInstructions.every((i) => i.callerIndex === undefined)).toBe(true);
    expect(codes(d)).toContain("TX_UNLIMITED_APPROVAL");
    expect(codes(d)).not.toContain("TX_CPI_DEPTH_UNVERIFIED");
  });

  it("an undecodable caller is malformed (already PARTIAL), not unplaced: the call below it keeps its level", () => {
    const d = topLevelCall();
    const r = applyInnerInstructions(d, [{ index: 0, instructions: [malformed(2), call(P[2].toBase58(), 3)] }], "SIMULATION");
    expect(r).toEqual({ applied: 1, malformed: 1, unplaced: 0 });
    expect(d.innerInstructions[0].callerIndex).toBeUndefined();
    expect(d.cpiTree).toMatchObject({ maxDepth: 2, unplaced: 0 });
    expect(codes(d)).not.toContain("TX_CPI_DEPTH_UNVERIFIED");
  });

  it("a plain CPI at depth 1 next to a System transfer raises nothing about depth", () => {
    const d = topLevelCall();
    const t = SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 });
    applyInnerInstructions(d, [{ index: 0, instructions: [{ programId: t.programId.toBase58(), accounts: t.keys.map((k) => k.pubkey.toBase58()), data: bs58.encode(t.data), stackHeight: 2 }] }], "SIMULATION");
    expect(d.cpiTree).toEqual({ maxDepth: 1, unplaced: 0, heightsReported: true });
    expect(codes(d)).not.toContain("TX_CPI_DEPTH_UNVERIFIED");
  });
});

/** A stack walk the runtime can produce: start at 2, then go one deeper (up to 9) or back up to any level ≥ 2. */
const validWalk = fc.array(fc.nat(), { minLength: 1, maxLength: 40 }).map((choices) => {
  const heights: number[] = [];
  let h = 1;
  for (const c of choices) {
    h = c % 3 === 0 && h < MAX_STACK_HEIGHT ? h + 1 : h === 1 ? 2 : 2 + (c % (h - 1));
    heights.push(h);
  }
  return heights;
});

describe("A5-02 — fuzz", () => {
  it("any input: never throws, every record is applied or malformed, and every caller sits one level up in the same tree", () => {
    const height = fc.oneof(fc.integer({ min: -2, max: 12 }), fc.constant(null), fc.constant(2.5), fc.constant("3"));
    const record = fc.oneof(
      height.map((h) => call(P[1].toBase58(), h)),
      height.map((h) => (typeof h === "number" && h >= 0 ? malformed(h) : { stackHeight: h })),
      fc.constant(null),
    );
    const group = fc.record({ index: fc.oneof(fc.nat({ max: 2 }), fc.constant(-1)), instructions: fc.array(record, { maxLength: 15 }) });
    fc.assert(
      fc.property(fc.array(group, { maxLength: 4 }), (groups) => {
        const d = topLevelCall();
        const r = applyInnerInstructions(d, groups, "SIMULATION");
        const records = groups.filter((g) => g.index >= 0).reduce((n, g) => n + g.instructions.length, 0);
        const badGroups = groups.filter((g) => g.index < 0).length;
        expect(r.applied + r.malformed).toBe(records + badGroups);
        expect(r.unplaced).toBeLessThanOrEqual(records);
        expect(d.cpiTree!.maxDepth).toBeLessThanOrEqual(MAX_STACK_HEIGHT - 1);
        for (const ix of d.innerInstructions) {
          if (ix.callerIndex === undefined || ix.callerIndex === null) continue;
          const caller = d.innerInstructions[ix.callerIndex];
          expect(ix.callerIndex).toBeLessThan(ix.index);
          expect(caller.parentIndex).toBe(ix.parentIndex);
          expect(caller.stackHeight).toBe((ix.stackHeight as number) - 1);
        }
      }),
      { numRuns: 400 },
    );
  });

  it("any walk the runtime can produce is placed completely, as deep as it goes", () => {
    fc.assert(
      fc.property(validWalk, (heights) => {
        const d = topLevelCall();
        const r = applyInnerInstructions(d, [{ index: 0, instructions: heights.map((h) => call(P[1].toBase58(), h)) }], "SIMULATION");
        expect(r).toEqual({ applied: heights.length, malformed: 0, unplaced: 0 });
        expect(d.cpiTree!.maxDepth).toBe(Math.max(...heights) - 1);
        expect(d.innerInstructions.filter((i) => i.stackHeight === 2).every((i) => i.callerIndex === null)).toBe(true);
        expect(d.innerInstructions.filter((i) => (i.stackHeight as number) > 2).every((i) => typeof i.callerIndex === "number")).toBe(true);
      }),
      { numRuns: 400 },
    );
  });

  it("skipping a level anywhere in such a walk is always caught", () => {
    fc.assert(
      fc.property(validWalk, fc.nat(), (heights, at) => {
        const i = at % heights.length;
        const skipped = heights[i] + 2;
        fc.pre(skipped <= MAX_STACK_HEIGHT);
        const walk = [...heights.slice(0, i + 1), skipped, ...heights.slice(i + 1)];
        const d = topLevelCall();
        expect(applyInnerInstructions(d, [{ index: 0, instructions: walk.map((h) => call(P[1].toBase58(), h)) }], "SIMULATION").unplaced).toBeGreaterThanOrEqual(1);
        expect(codes(d)).toContain("TX_CPI_DEPTH_UNVERIFIED");
      }),
      { numRuns: 300 },
    );
  });
});
