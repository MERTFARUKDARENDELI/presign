import { VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { isBase64, isValidSignature } from "@/lib/validation/schemas";
import { MAX_TX_ACCOUNTS, MAX_TX_BYTES, MAX_V1_INSTRUCTIONS, MAX_V1_SIGNATURES, txSizeLimit } from "./limits";

/**
 * Classifies user-provided transaction input. Accepts a transaction signature
 * or a fully serialized (legacy, v0 or v1) transaction in base64/base58.
 * Anything else is rejected — nothing is guessed.
 */

export type ParsedTxInput =
  | { kind: "signature"; signature: string }
  | { kind: "serialized-base64" | "serialized-base58"; bytes: Uint8Array; transaction: VersionedTransaction }
  | { kind: "invalid"; reason: string };

export { MAX_TX_BYTES } from "./limits";

const FORMAT_NAME = (version: "legacy" | number) => (version === "legacy" ? "legacy" : `v${version}`);

/**
 * A transaction the network can accept, a reason it cannot (it deserializes, but breaks a network limit: it could
 * never be processed), or null when the bytes are not a well-formed transaction at all.
 */
function tryDeserialize(bytes: Uint8Array): { tx: VersionedTransaction } | { reason: string } | null {
  // Bytes far past the largest format are not read at all; up to twice it they are, so a transaction just over its
  // limit is named as one (with the limit) rather than as unreadable.
  if (bytes.length < 65 || bytes.length > 2 * MAX_TX_BYTES) return null;
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(bytes);
  } catch {
    return null;
  }
  // Sanity: must have instructions and a fee payer.
  if (tx.message.staticAccountKeys.length === 0) return null;
  if (tx.message.header.numRequiredSignatures < 1) return null;
  if (tx.signatures.length !== tx.message.header.numRequiredSignatures) return null;
  // Every account index must point into the account list (static keys + lookup-table entries): an index past
  // it is a malformed transaction, rejected here instead of failing later in the decoder.
  const lookups = "addressTableLookups" in tx.message ? tx.message.addressTableLookups : [];
  const total = tx.message.staticAccountKeys.length + lookups.reduce((n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length, 0);
  for (const ix of tx.message.compiledInstructions) {
    if (ix.programIdIndex >= total || ix.accountKeyIndexes.some((k) => k >= total)) return null;
  }

  // Network limits (plan A5-03). web3.js reads a format without checking them.
  const version = tx.message.version;
  const format = FORMAT_NAME(version);
  const never = "so the network would never process it.";
  const sizeLimit = txSizeLimit(version);
  if (bytes.length > sizeLimit) return { reason: `The transaction is ${bytes.length} bytes; a ${format} transaction may be at most ${sizeLimit}, ${never}` };
  if (total > MAX_TX_ACCOUNTS) return { reason: `The transaction loads ${total} accounts; at most ${MAX_TX_ACCOUNTS} are allowed, ${never}` };
  // Every format: an account listed twice is refused before execution (v1 at sanitization, legacy and v0 when the
  // accounts are locked). Lookup-table entries are only known once resolved; the simulation reports those.
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  if (new Set(keys).size !== keys.length) return { reason: `The transaction lists the same account twice, ${never}` };
  if (version === 1) {
    if (tx.signatures.length > MAX_V1_SIGNATURES) return { reason: `The transaction needs ${tx.signatures.length} signatures; a v1 transaction may have at most ${MAX_V1_SIGNATURES}, ${never}` };
    if (tx.message.compiledInstructions.length > MAX_V1_INSTRUCTIONS) return { reason: `The transaction has ${tx.message.compiledInstructions.length} instructions; a v1 transaction may have at most ${MAX_V1_INSTRUCTIONS}, ${never}` };
  }
  return { tx };
}

function base64ToBytes(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function parseTransactionInput(raw: string): ParsedTxInput {
  const input = raw.trim();
  if (!input) return { kind: "invalid", reason: "Empty input." };

  if (isValidSignature(input)) return { kind: "signature", signature: input };

  // A transaction that is well formed but over a network limit is reported with its reason, unless the text also
  // reads as a valid transaction in the other encoding.
  let overLimit: string | null = null;
  if (isBase64(input)) {
    try {
      const bytes = base64ToBytes(input);
      const r = tryDeserialize(bytes);
      if (r && "tx" in r) return { kind: "serialized-base64", bytes, transaction: r.tx };
      if (r) overLimit = r.reason;
    } catch {
      // fall through
    }
  }

  if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(input)) {
    try {
      const bytes = bs58.decode(input);
      const r = tryDeserialize(bytes);
      if (r && "tx" in r) return { kind: "serialized-base58", bytes, transaction: r.tx };
      if (r) overLimit ??= r.reason;
    } catch {
      // fall through
    }
  }

  if (overLimit) return { kind: "invalid", reason: overLimit };
  return {
    kind: "invalid",
    reason: "Input is neither a transaction signature nor a valid serialized Solana transaction (legacy, v0 or v1).",
  };
}
