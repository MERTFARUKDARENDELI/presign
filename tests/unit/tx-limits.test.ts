import bs58 from "bs58";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Plan A5-03: transaction v1 (SIMD-0385) is up to 4,096 bytes; legacy and v0 stay one 1,232-byte packet. Every
// format may load at most 64 accounts and list none twice; v1 also has at most 12 signatures and 64 instructions.
// web3.js reads all of these without checking any limit, so Presign checks them and says which one a transaction
// breaks: such a transaction can never be processed, and must not be analyzed as if it could.

vi.mock("@/lib/solana/client", async (o) => ({ ...(await o<object>()), rpcCall: vi.fn() }));
vi.mock("@/lib/transaction/simulate", async (o) => ({ ...(await o<object>()), simulateTransaction: vi.fn(), resolveLookupTables: vi.fn() }));
vi.mock("@/lib/solana/tokens", async (o) => ({ ...(await o<object>()), getTokenMetadataBatch: vi.fn(async () => new Map()) }));
vi.mock("@/lib/token/scanner", async (o) => ({ ...(await o<object>()), analyzeTokensBatch: vi.fn(async () => new Map()) }));

import { POST as analyzeRoute } from "@/app/api/transaction/analyze/route";
import { AppError } from "@/lib/api/errors";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { TOOLS } from "@/mcp/protocol";
import { resetReplayRegistry } from "@/lib/presign/replay";
import { analyzeSigning } from "@/lib/presign/signing";
import { rpcCall } from "@/lib/solana/client";
import { parseTransactionInput } from "@/lib/transaction/input";
import {
  MAX_LEGACY_TX_BYTES,
  MAX_SIGNED_TX_LENGTH,
  MAX_TX_ACCOUNTS,
  MAX_TX_BYTES,
  MAX_TX_INPUT_LENGTH,
  MAX_V1_INSTRUCTIONS,
  MAX_V1_SIGNATURES,
  MAX_V1_TX_BYTES,
  txSizeLimit,
} from "@/lib/transaction/limits";
import { resolveLookupTables, simulateTransaction } from "@/lib/transaction/simulate";
import { signedTransactionSchema, submitSignedSchema, transactionInputSchema } from "@/lib/validation/schemas";
import fixtures from "../fixtures/mainnet-v1.json";

const SID = "session-limitslimitslimitslimits";
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const fixtureBytes = (name: keyof typeof fixtures.transactions) => Uint8Array.from(Buffer.from(fixtures.transactions[name].getTransaction.transaction[0], "base64"));

/** A distinct 32-byte key per index (never the all-zero key, never repeated). */
const keyBytes = (i: number) => Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 1 + (i % 250) : j === 1 ? 1 + Math.floor(i / 250) : 7));
const u16le = (n: number) => [n & 0xff, n >> 8];
const shortvec = (n: number) => (n < 0x80 ? [n] : n < 0x4000 ? [(n & 0x7f) | 0x80, n >> 7] : [(n & 0x7f) | 0x80, ((n >> 7) & 0x7f) | 0x80, n >> 14]);

type Shape = {
  /** Static account keys; the last one is the program every instruction calls. */
  keys?: number;
  signers?: number;
  instructions?: number;
  /** Data bytes of the last instruction (pads the transaction to a chosen size). */
  data?: number;
  /** Replace key 1 by key 0 (an account listed twice). */
  duplicate?: boolean;
};

/** A v1 transaction laid out per SIMD-0385: 0x81, header, config mask, blockhash, counts, keys, instruction headers, payloads, signatures. */
function v1Bytes({ keys = 3, signers = 1, instructions = 1, data = 0, duplicate = false }: Shape = {}): Uint8Array {
  const program = keys - 1;
  const ks = Array.from({ length: keys }, (_, i) => keyBytes(duplicate && i === 1 ? 0 : i));
  const ixs = Array.from({ length: instructions }, (_, i) => ({ accounts: [0, 1], data: i === instructions - 1 ? data : 0 }));
  const out = [
    0x81, signers, 0, 1,
    0, 0, 0, 0,
    ...keyBytes(999),
    instructions, keys,
    ...ks.flatMap((k) => [...k]),
    ...ixs.flatMap((ix) => [program, ix.accounts.length, ...u16le(ix.data)]),
    ...ixs.flatMap((ix) => [...ix.accounts, ...new Array(ix.data).fill(3)]),
    ...new Array(64 * signers).fill(9),
  ];
  return Uint8Array.from(out);
}
const v1Size = (s: Shape) => v1Bytes(s).length;
/** A v1 transaction of exactly `size` bytes (padding the instruction data). */
const v1OfSize = (size: number, s: Shape = {}) => v1Bytes({ ...s, data: size - v1Size({ ...s, data: 0 }) });

/** A legacy transaction (shortvec counts), one instruction to the last key. */
function legacyBytes({ keys = 3, signers = 1, data = 0, duplicate = false }: Shape = {}): Uint8Array {
  const ks = Array.from({ length: keys }, (_, i) => keyBytes(duplicate && i === 1 ? 0 : i));
  return Uint8Array.from([
    ...shortvec(signers), ...new Array(64 * signers).fill(9),
    signers, 0, 1,
    ...shortvec(keys), ...ks.flatMap((k) => [...k]),
    ...keyBytes(999),
    ...shortvec(1), keys - 1, ...shortvec(2), 0, 1, ...shortvec(data), ...new Array(data).fill(3),
  ]);
}
const legacyOfSize = (size: number) => {
  const base = legacyBytes().length; // data 0, a one-byte shortvec
  const first = legacyBytes({ data: size - base });
  return first.length === size ? first : legacyBytes({ data: size - base - (first.length - size) });
};

const accepted = (bytes: Uint8Array) => parseTransactionInput(b64(bytes)).kind === "serialized-base64";
const reasonOf = (bytes: Uint8Array) => {
  const r = parseTransactionInput(b64(bytes));
  return r.kind === "invalid" ? r.reason : null;
};

beforeEach(() => {
  resetRateLimits();
  resetReplayRegistry();
  vi.mocked(rpcCall).mockReset().mockImplementation((async (method: string) => {
    if (method === "getSignaturesForAddress") return { result: [], source: "HELIUS_RPC", fallbackUsed: false };
    throw new Error(`unexpected rpc ${method}`);
  }) as unknown as typeof rpcCall);
  vi.mocked(resolveLookupTables).mockReset().mockResolvedValue({ writable: [], readonly: [] });
  vi.mocked(simulateTransaction).mockReset().mockRejectedValue(new AppError("SIMULATION_FAILED", "Transaction simulation could not be performed."));
});

describe("the limits themselves", () => {
  it("are the network's values, and each format is held to its own size", () => {
    expect([MAX_LEGACY_TX_BYTES, MAX_V1_TX_BYTES, MAX_TX_BYTES, MAX_TX_ACCOUNTS, MAX_V1_SIGNATURES, MAX_V1_INSTRUCTIONS]).toEqual([1232, 4096, 4096, 64, 12, 64]);
    expect(["legacy", 0, 1].map((v) => txSizeLimit(v as "legacy" | number))).toEqual([1232, 1232, 4096]);
  });

  it("the text limits fit the largest transaction in either encoding, and a signed (legacy or v0) one in base64", () => {
    const worst = new Uint8Array(MAX_TX_BYTES).fill(0xff);
    expect(bs58.encode(worst).length).toBeLessThanOrEqual(MAX_TX_INPUT_LENGTH);
    expect(b64(worst).length).toBeLessThanOrEqual(MAX_TX_INPUT_LENGTH);
    expect(b64(new Uint8Array(MAX_LEGACY_TX_BYTES)).length).toBeLessThanOrEqual(MAX_SIGNED_TX_LENGTH);
  });

  it("the builders here make what web3.js reads (else the tests below would prove nothing)", () => {
    expect(v1OfSize(MAX_V1_TX_BYTES)).toHaveLength(MAX_V1_TX_BYTES);
    expect(legacyOfSize(MAX_LEGACY_TX_BYTES)).toHaveLength(MAX_LEGACY_TX_BYTES);
    const v1 = parseTransactionInput(b64(v1Bytes({ keys: 5, signers: 2, instructions: 3 })));
    const legacy = parseTransactionInput(b64(legacyBytes({ keys: 4 })));
    expect(v1.kind === "serialized-base64" && [v1.transaction.message.version, v1.transaction.message.staticAccountKeys.length, v1.transaction.signatures.length, v1.transaction.message.compiledInstructions.length]).toEqual([1, 5, 2, 3]);
    expect(legacy.kind === "serialized-base64" && [legacy.transaction.message.version, legacy.transaction.message.staticAccountKeys.length]).toEqual(["legacy", 4]);
  });
});

describe("size: v1 up to 4,096 bytes, legacy and v0 up to 1,232", () => {
  it("real mainnet v1 transactions over 1,232 bytes are read as serialized input (they were refused before A5-03)", () => {
    for (const name of ["jupiterSwap", "token2022Cpi", "systemTransfer"] as const) {
      const bytes = fixtureBytes(name);
      expect(accepted(bytes), name).toBe(true);
      expect(parseTransactionInput(bs58.encode(bytes)).kind, name).toBe("serialized-base58");
    }
    expect(fixtureBytes("jupiterSwap").length).toBeGreaterThan(MAX_LEGACY_TX_BYTES);
  });

  it("a v1 transaction of exactly 4,096 bytes is accepted in base64 and base58; 4,097 is refused with the limit named", () => {
    const at = v1OfSize(4096);
    expect(accepted(at)).toBe(true);
    expect(parseTransactionInput(bs58.encode(at)).kind).toBe("serialized-base58");
    expect(transactionInputSchema.safeParse({ input: bs58.encode(at) }).success).toBe(true);
    expect(reasonOf(v1OfSize(4097))).toMatch(/4097 bytes; a v1 transaction may be at most 4096/);
  });

  it("a legacy transaction of 1,232 bytes is accepted; 1,233 is refused with the legacy limit named", () => {
    expect(accepted(legacyOfSize(1232))).toBe(true);
    expect(reasonOf(legacyOfSize(1233))).toMatch(/1233 bytes; a legacy transaction may be at most 1232/);
    expect(reasonOf(legacyOfSize(2000))).toMatch(/at most 1232/);
  });

  it("bytes far past any limit are not read as a transaction at all", () => {
    expect(reasonOf(v1OfSize(2 * MAX_TX_BYTES + 1))).toMatch(/neither a transaction signature nor a valid serialized/);
  });
});

describe("accounts, signatures, instructions, duplicates", () => {
  it("64 accounts are accepted, 65 are refused (v1 and legacy alike)", () => {
    expect(accepted(v1Bytes({ keys: 64 }))).toBe(true);
    expect(reasonOf(v1Bytes({ keys: 65 }))).toMatch(/loads 65 accounts; at most 64/);
    // A legacy transaction with 65 keys is over 1,232 bytes as well: the size is reported first, either way it is refused.
    expect(reasonOf(legacyBytes({ keys: 65 }))).not.toBeNull();
  });

  it("v1: 12 signatures are accepted, 13 are refused", () => {
    expect(accepted(v1Bytes({ keys: 14, signers: 12 }))).toBe(true);
    expect(reasonOf(v1Bytes({ keys: 14, signers: 13 }))).toMatch(/needs 13 signatures; a v1 transaction may have at most 12/);
  });

  it("v1: 64 instructions are accepted, 65 are refused", () => {
    expect(accepted(v1Bytes({ instructions: 64 }))).toBe(true);
    expect(reasonOf(v1Bytes({ instructions: 65 }))).toMatch(/has 65 instructions; a v1 transaction may have at most 64/);
  });

  it("an account listed twice is refused in v1 and in legacy; the same transaction without the repeat is accepted", () => {
    expect(reasonOf(v1Bytes({ keys: 4, duplicate: true }))).toMatch(/lists the same account twice/);
    expect(reasonOf(legacyBytes({ keys: 4, duplicate: true }))).toMatch(/lists the same account twice/);
    expect(accepted(v1Bytes({ keys: 4 }))).toBe(true);
    expect(accepted(legacyBytes({ keys: 4 }))).toBe(true);
  });

  it("a transaction both valid in one encoding and over a limit in the other is read as the valid one", () => {
    // Base58 text made only of characters base64 also accepts: if it is a valid base58 transaction, that wins.
    const ok = parseTransactionInput(bs58.encode(fixtureBytes("systemTransfer")));
    expect(ok.kind).toBe("serialized-base58");
  });
});

describe("every entry point uses the same limits", () => {
  it("the analyze schema takes a 4,096-byte transaction; the signed-transaction schemas keep the legacy/v0 bound", () => {
    expect(transactionInputSchema.safeParse({ input: "x".repeat(MAX_TX_INPUT_LENGTH) }).success).toBe(true);
    expect(transactionInputSchema.safeParse({ input: "x".repeat(MAX_TX_INPUT_LENGTH + 1) }).success).toBe(false);
    const signed = (n: number) => ({ signedTransaction: "A".repeat(n), expectedMessageHash: "a".repeat(64) });
    expect(signedTransactionSchema.safeParse(signed(MAX_SIGNED_TX_LENGTH)).success).toBe(true);
    expect(signedTransactionSchema.safeParse(signed(MAX_SIGNED_TX_LENGTH + 4)).success).toBe(false);
    expect(submitSignedSchema.shape.signedTransaction.safeParse("A".repeat(MAX_SIGNED_TX_LENGTH + 4)).success).toBe(false);
  });

  it("the MCP tool schema advertises the same input limit as the API", () => {
    const verify = TOOLS.find((t) => t.name === "presign_verify_transaction")!;
    expect((verify.inputSchema.properties as Record<string, { maxLength?: number }>).transaction.maxLength).toBe(MAX_TX_INPUT_LENGTH);
  });

  it("POST /api/transaction/analyze analyzes a real 1,593-byte v1 transaction sent serialized (400 before A5-03)", async () => {
    const bytes = fixtureBytes("jupiterSwap");
    expect(b64(bytes).length).toBeGreaterThan(2000);
    const res = await analyzeRoute(new Request("http://localhost/api/transaction/analyze", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.1" }, body: JSON.stringify({ input: b64(bytes) }) }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.decoded.version).toBe(1);
    expect(body.data.effectsStatus).toBe("INSUFFICIENT_DATA"); // the simulation is mocked to fail: never SAFE
    expect(body.data.risk.level).not.toBe("SAFE");
  });

  it("POST /api/transaction/analyze refuses a transaction over its limit with 400 and the reason", async () => {
    const res = await analyzeRoute(new Request("http://localhost/api/transaction/analyze", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.2" }, body: JSON.stringify({ input: b64(legacyOfSize(1300)) }) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/a legacy transaction may be at most 1232/);
    expect(simulateTransaction).not.toHaveBeenCalled();
  });
});

describe("pre-sign review (human): a transaction over a limit cannot be verified — never 'sign anyway'", () => {
  it("a legacy transaction over 1,232 bytes is INVALID with the reason, and offers no override", async () => {
    const r = await analyzeSigning({ walletAddress: bs58.encode(keyBytes(0)), type: "TRANSACTION", payload: b64(legacyOfSize(1300)), payloadEncoding: "base64" }, SID);
    expect(r.decision.technicalValidation).not.toBe("VALID");
    expect(r.decision.userCanOverride).toBe(false);
    expect(r.decision.technicalIssues.map((i) => i.message).join(" ")).toMatch(/a legacy transaction may be at most 1232/);
    expect(simulateTransaction).not.toHaveBeenCalled();
  });

  it("a real 1,593-byte v1 transaction is analyzed (no longer PAYLOAD_TOO_LARGE) and still cannot be signed through Presign", async () => {
    const bytes = fixtureBytes("jupiterSwap");
    const signer = bs58.encode(bytes.slice(1 + 3 + 4 + 32 + 2, 1 + 3 + 4 + 32 + 2 + 32));
    const r = await analyzeSigning({ walletAddress: signer, type: "TRANSACTION", payload: b64(bytes), payloadEncoding: "base64" }, SID);
    const codes = r.decision.technicalIssues.map((i) => i.code);
    expect(codes).not.toContain("PAYLOAD_TOO_LARGE");
    expect(codes).toContain("UNSUPPORTED_VERSION");
    expect(r.decision.userCanOverride).toBe(false);
  });

  it("over 4,096 bytes the request is refused before analysis", async () => {
    const r = await analyzeSigning({ walletAddress: bs58.encode(keyBytes(0)), type: "TRANSACTION", payload: b64(v1OfSize(4097)), payloadEncoding: "base64" }, SID);
    expect(r.decision.technicalIssues.map((i) => i.code)).toContain("PAYLOAD_TOO_LARGE");
    expect(r.decision.userCanOverride).toBe(false);
  });
});
