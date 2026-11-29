import { createTransferInstruction, TOKEN_PROGRAM_ID as SPL_TOKEN_PROGRAM } from "@solana/spl-token";
import { AddressLookupTableAccount, MessageV0, PublicKey, SystemProgram, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { BPF_LOADER_UPGRADEABLE_ID, MEMO_PROGRAM_ID, STAKE_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "@/lib/solana/constants";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import { parseTransactionInput } from "@/lib/transaction/input";
import type { TransactionEffects } from "@/lib/transaction/types";
import { ATTACKER, ATTACKER_ATA, buildTx, key, MINT, WALLET, WALLET_ATA } from "../helpers/fixtures";

/**
 * Audit 2026-10-18/19: SOL-003 (jsonParsed CPI shapes), SOL-004 (token outflow amounts), SOL-016 (decoder gaps),
 * SOL-017 (durable nonce behind a lookup table), SOL-018 (swap false positive), SOL-023 (out-of-range index).
 */

const W = WALLET.toBase58();
const A = ATTACKER.toBase58();
const UNKNOWN = key(77);
const JUPITER = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const USDC_LIKE = key(50).toBase58();

function effects(o: Partial<TransactionEffects> = {}): TransactionEffects {
  return { source: "SIMULATION", success: true, error: null, logs: [], logsTruncated: false, unitsConsumed: 1, slot: 1, preStateSlot: 1, stale: false, blockhashValid: true, feeLamports: "5000", solChanges: [{ address: W, preLamports: "10000000000", postLamports: "9999995000", deltaLamports: "-5000" }], tokenChanges: [], accountChanges: [], notes: [], ...o };
}
const decodeOf = (ixs: TransactionInstruction[]) => decodeTransaction(VersionedTransaction.deserialize(buildTx(ixs).bytes));
const callOf = (program: PublicKey) => new TransactionInstruction({ programId: program, keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }, { pubkey: WALLET_ATA, isSigner: false, isWritable: true }], data: Buffer.from([1]) });
const codes = (r: { signals: Array<{ code: string }> }) => r.signals.map((s) => s.code);

describe("SOL-003 — jsonParsed CPI records mean the same as raw ones", () => {
  it("a parsed bpf-upgradeable-loader setAuthority (the wallet's upgrade authority → attacker) is an authority change: CRITICAL", () => {
    const d = decodeOf([callOf(UNKNOWN)]);
    applyInnerInstructions(d, [{ index: 0, instructions: [{ program: "bpf-upgradeable-loader", programId: BPF_LOADER_UPGRADEABLE_ID, parsed: { type: "setAuthority", info: { account: key(90).toBase58(), authority: W, newAuthority: A } } }] }], "SIMULATION");
    expect(d.innerInstructions[0].type).toBe("bpfLoader:setAuthority");
    expect(d.authorityChanges).toEqual([expect.objectContaining({ kind: "program-upgrade-authority", currentAuthority: W, newAuthority: A, cpi: true })]);
    const r = evaluateTransactionRisk({ decoded: d, effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(r.signals.find((s) => s.code === "TX_UPGRADE_AUTHORITY_CHANGE")?.severity).toBe("CRITICAL");
  });

  it("a parsed bpf-upgradeable-loader upgrade signed by the wallet's authority is a program upgrade (HIGH)", () => {
    const d = decodeOf([callOf(UNKNOWN)]);
    applyInnerInstructions(d, [{ index: 0, instructions: [{ program: "bpf-upgradeable-loader", programId: BPF_LOADER_UPGRADEABLE_ID, parsed: { type: "upgrade", info: { programDataAccount: key(91).toBase58(), programAccount: key(90).toBase58(), bufferAccount: key(92).toBase58(), spillAccount: W, authority: W } } }] }], "SIMULATION");
    const r = evaluateTransactionRisk({ decoded: d, effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(codes(r)).toContain("TX_PROGRAM_UPGRADE");
  });

  it("a parsed stake withdraw to another address (destination / withdrawAuthority) is staked SOL leaving (HIGH)", () => {
    const d = decodeOf([callOf(UNKNOWN)]);
    applyInnerInstructions(d, [{ index: 0, instructions: [{ program: "stake", programId: STAKE_PROGRAM_ID, parsed: { type: "withdraw", info: { stakeAccount: key(93).toBase58(), destination: A, withdrawAuthority: W, lamports: 5_000_000_000 } } }] }], "SIMULATION");
    const r = evaluateTransactionRisk({ decoded: d, effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(codes(r)).toContain("TX_STAKE_WITHDRAW_TO_OTHER");
  });

  it("parsed nonce authorize / withdraw and createAccountWithSeed are recorded", () => {
    const d = decodeOf([callOf(UNKNOWN)]);
    applyInnerInstructions(d, [{ index: 0, instructions: [
      { program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "authorizeNonce", info: { nonceAccount: key(94).toBase58(), nonceAuthority: W, newAuthorized: A } } },
      { program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "withdrawFromNonce", info: { nonceAccount: key(94).toBase58(), destination: A, nonceAuthority: W, lamports: 1_000 } } },
      { program: "system", programId: SYSTEM_PROGRAM_ID, parsed: { type: "createAccountWithSeed", info: { source: W, newAccount: key(95).toBase58(), base: W, seed: "s", lamports: 2_000, space: 0, owner: SYSTEM_PROGRAM_ID } } },
    ] }], "SIMULATION");
    expect(d.authorityChanges).toEqual([expect.objectContaining({ authorityType: "NonceAuthority", currentAuthority: W, newAuthority: A })]);
    expect(d.solTransfers.map((t) => [t.from, t.to, t.lamports])).toEqual([[key(94).toBase58(), A, "1000"], [W, key(95).toBase58(), "2000"]]);
    expect(d.innerInstructions.map((i) => i.type)).toEqual(["system:authorizeNonce", "system:withdrawNonce", "system:createAccountWithSeed"]);
    const r = evaluateTransactionRisk({ decoded: d, effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(codes(r)).toContain("TX_NONCE_AUTHORITY_CHANGE");
  });
});

describe("SOL-016 — decoder gaps", () => {
  it("System createAccountWithSeed / assignWithSeed are decoded with their effects (not an empty 'parsed')", () => {
    const seedAccount = PublicKey.findProgramAddressSync([Buffer.from("x")], SystemProgram.programId)[0];
    const d = decodeOf([
      SystemProgram.createAccountWithSeed({ fromPubkey: WALLET, basePubkey: WALLET, seed: "vault", newAccountPubkey: seedAccount, lamports: 3_000_000, space: 0, programId: UNKNOWN }),
      SystemProgram.assign({ accountPubkey: seedAccount, basePubkey: WALLET, seed: "vault", programId: UNKNOWN }),
    ]);
    expect(d.instructions.map((i) => i.type)).toEqual(["system:createAccountWithSeed", "system:assignWithSeed"]);
    expect(d.solTransfers).toEqual([expect.objectContaining({ from: W, to: seedAccount.toBase58(), lamports: "3000000" })]);
    expect(d.authorityChanges).toEqual([expect.objectContaining({ kind: "system-assign", account: seedAccount.toBase58(), newAuthority: UNKNOWN.toBase58() })]);
  });

  it("stake MoveStake / MoveLamports are decoded (they were undecoded and made every analysis PARTIAL)", () => {
    const move = (tag: number) => {
      const data = Buffer.alloc(12);
      data.writeUInt32LE(tag, 0);
      data.writeBigUInt64LE(2_000_000_000n, 4);
      return new TransactionInstruction({ programId: new PublicKey(STAKE_PROGRAM_ID), keys: [key(93), key(96), WALLET].map((pubkey, i) => ({ pubkey, isSigner: i === 2, isWritable: i < 2 })), data });
    };
    const d = decodeOf([move(16), move(17)]);
    expect(d.instructions.map((i) => [i.type, i.parsed, i.info.lamports, i.info.authority])).toEqual([["stake:moveStake", true, "2000000000", W], ["stake:moveLamports", true, "2000000000", W]]);
    expect(d.undecodedInstructions).toEqual([]);
  });

  it("a phishing link after the first 200 characters of a memo is still scanned", () => {
    const filler = "Thanks for using our app. ".repeat(10);
    expect(filler.length).toBeGreaterThan(205);
    const memo = (text: string) => new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from(text) });
    const r = evaluateTransactionRisk({ decoded: decodeOf([memo(`${filler} claim your airdrop at https://phantom-wallet-claim.xyz/airdrop`)]), effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(codes(r)).toContain("TX_MEMO_SUSPICIOUS_LINK");
  });

  it("a program upgrade or close made through a program call is flagged like a top-level one", () => {
    const d = decodeOf([callOf(UNKNOWN)]);
    // Raw CPI record: Upgrade (tag 3) with the wallet as authority (account 6).
    applyInnerInstructions(d, [{ index: 0, instructions: [{ programId: BPF_LOADER_UPGRADEABLE_ID, accounts: [key(91).toBase58(), key(90).toBase58(), key(92).toBase58(), W, key(1).toBase58(), key(2).toBase58(), W], data: "5Sxr3" }] }], "SIMULATION");
    expect(d.innerInstructions[0].type).toBe("bpfLoader:upgrade");
    const r = evaluateTransactionRisk({ decoded: d, effects: effects(), wallet: W, effectsStatus: "COMPLETE" });
    expect(codes(r)).toContain("TX_PROGRAM_UPGRADE");
  });
});

describe("SOL-017 — durable nonce whose accounts come from an unresolved lookup table", () => {
  it("AdvanceNonceAccount is recognized from instruction 0's data", () => {
    const alt = new AddressLookupTableAccount({ key: key(31), state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [new PublicKey("SysvarRecentB1ockHashes11111111111111111111")] } });
    const msg = MessageV0.compile({ payerKey: WALLET, recentBlockhash: key(9).toBase58(), instructions: [SystemProgram.nonceAdvance({ noncePubkey: key(30), authorizedPubkey: WALLET }), SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 5 })], addressLookupTableAccounts: [alt] });
    const d = decodeTransaction(new VersionedTransaction(msg));
    expect(d.lookupTablesResolved).toBe(false);
    expect(d.usesDurableNonce).toBe(true);
    const r = evaluateTransactionRisk({ decoded: d, effects: null, wallet: W, effectsStatus: "INSUFFICIENT_DATA" });
    expect(codes(r)).toContain("TX_DURABLE_NONCE");
  });
});

describe("SOL-023 — out-of-range account index", () => {
  it("is rejected as an invalid transaction at parse time, not a decoder crash", () => {
    const { bytes } = buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 5 })]);
    const tx = VersionedTransaction.deserialize(bytes);
    tx.message.compiledInstructions[0].accountKeyIndexes[1] = 40;
    const tampered = Buffer.from(tx.serialize()).toString("base64");
    expect(parseTransactionInput(tampered).kind).toBe("invalid");
  });
});

describe("SOL-004 / SOL-018 — token outflow is explained by amount, swaps are not drains", () => {
  const out = (deltaRaw: string, extra: TransactionEffects["tokenChanges"] = []): TransactionEffects["tokenChanges"] => [
    { tokenAccount: WALLET_ATA.toBase58(), owner: W, mint: MINT.toBase58(), decimals: 6, preRaw: "10000000000", postRaw: (10_000_000_000n + BigInt(deltaRaw)).toString(), deltaRaw },
    ...extra,
  ];
  const cpiTransfer = (amount: number) => ({ program: "spl-token", programId: SPL_TOKEN_PROGRAM.toBase58(), parsed: { type: "transfer", info: { source: WALLET_ATA.toBase58(), destination: ATTACKER_ATA.toBase58(), authority: W, amount: String(amount) } } });

  it("a visible 1-unit transfer does not explain a 9,999.999999-token drain of the same mint by a program call (was MEDIUM)", () => {
    const d = decodeOf([createTransferInstruction(WALLET_ATA, ATTACKER_ATA, WALLET, 1n, [], SPL_TOKEN_PROGRAM), callOf(UNKNOWN)]);
    d.tokenTransfers.forEach((t) => (t.mint = MINT.toBase58()));
    applyInnerInstructions(d, [{ index: 1, instructions: [cpiTransfer(9_999_999_999)] }], "SIMULATION");
    const r = evaluateTransactionRisk({ decoded: d, effects: effects({ tokenChanges: out("-10000000000") }), wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W } });
    expect(r.signals.find((s) => s.code === `TX_UNEXPECTED_TOKEN_OUTFLOW:${MINT.toBase58()}`)?.severity).toBe("HIGH");
    expect(codes(r)).not.toContain(`TX_TOKEN_OUTFLOW:${MINT.toBase58()}`);
  });

  it("a visible transfer of the whole amount stays an explained MEDIUM outflow", () => {
    const d = decodeOf([createTransferInstruction(WALLET_ATA, ATTACKER_ATA, WALLET, 5_000_000n, [], SPL_TOKEN_PROGRAM)]);
    d.tokenTransfers.forEach((t) => (t.mint = MINT.toBase58()));
    const r = evaluateTransactionRisk({ decoded: d, effects: effects({ tokenChanges: out("-5000000") }), wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W } });
    expect(r.signals.find((s) => s.code === `TX_TOKEN_OUTFLOW:${MINT.toBase58()}`)?.severity).toBe("MEDIUM");
  });

  it("a Jupiter route (identified program) where tokens leave and another token arrives is a swap: MEDIUM, not HIGH/block", () => {
    const d = decodeOf([callOf(JUPITER)]);
    applyInnerInstructions(d, [{ index: 0, instructions: [cpiTransfer(5_000_000)] }], "SIMULATION");
    const received = { tokenAccount: key(60).toBase58(), owner: W, mint: USDC_LIKE, decimals: 6, preRaw: "0", postRaw: "4900000", deltaRaw: "4900000" };
    const r = evaluateTransactionRisk({ decoded: d, effects: effects({ tokenChanges: out("-5000000", [received]) }), wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W } });
    expect(r.signals.find((s) => s.code === `TX_TOKEN_SWAP_OUTFLOW:${MINT.toBase58()}`)?.severity).toBe("MEDIUM");
    expect(r.level).toBe("MEDIUM");
  });

  it("the same flow through an unidentified program, or with nothing received, stays an unexpected outflow (HIGH)", () => {
    const viaUnknown = decodeOf([callOf(UNKNOWN)]);
    applyInnerInstructions(viaUnknown, [{ index: 0, instructions: [cpiTransfer(5_000_000)] }], "SIMULATION");
    const received = { tokenAccount: key(60).toBase58(), owner: W, mint: USDC_LIKE, decimals: 6, preRaw: "0", postRaw: "4900000", deltaRaw: "4900000" };
    const r1 = evaluateTransactionRisk({ decoded: viaUnknown, effects: effects({ tokenChanges: out("-5000000", [received]) }), wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W } });
    expect(codes(r1)).toContain(`TX_UNEXPECTED_TOKEN_OUTFLOW:${MINT.toBase58()}`);

    const viaJupiterNothingBack = decodeOf([callOf(JUPITER)]);
    applyInnerInstructions(viaJupiterNothingBack, [{ index: 0, instructions: [cpiTransfer(5_000_000)] }], "SIMULATION");
    const r2 = evaluateTransactionRisk({ decoded: viaJupiterNothingBack, effects: effects({ tokenChanges: out("-5000000") }), wallet: W, effectsStatus: "COMPLETE", tokenAccountOwners: { [WALLET_ATA.toBase58()]: W } });
    expect(codes(r2)).toContain(`TX_UNEXPECTED_TOKEN_OUTFLOW:${MINT.toBase58()}`);
  });
});
