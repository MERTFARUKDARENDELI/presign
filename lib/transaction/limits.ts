/**
 * Network limits a serialized transaction must meet to be accepted at all (sanitization), by format. Checked before
 * analysis: a transaction over them can never be processed, and Presign says why instead of analyzing it. Pure
 * constants with no imports, safe for client and server and for the MCP server (mcp/protocol.ts imports this file).
 *
 * Followed under plan A5-07 (network watch): SIMD-0742 (draft) would raise the v1 size to 8,192 bytes, SIMD-0596
 * (draft) the v1 account limit to 96 and SIMD-0743 (draft) to 128. Until one activates, the values below are the
 * network's.
 */

/** Legacy and v0: one 1,232-byte packet (the IPv6 minimum MTU less the IP and UDP headers). */
export const MAX_LEGACY_TX_BYTES = 1232;
/** v1 (SIMD-0385, plan A5-03): the whole transaction, version byte to last signature. */
export const MAX_V1_TX_BYTES = 4096;
/** The largest transaction of any format. */
export const MAX_TX_BYTES = MAX_V1_TX_BYTES;
/** Accounts a transaction may load, every format: static keys plus lookup-table entries (the runtime's lock limit). */
export const MAX_TX_ACCOUNTS = 64;
/** v1 (SIMD-0385): signatures and instructions per transaction. */
export const MAX_V1_SIGNATURES = 12;
export const MAX_V1_INSTRUCTIONS = 64;

/**
 * Characters of a serialized transaction as text: base58 of MAX_TX_BYTES is at most 5,594 characters (base64 5,464).
 * A signature is 88 at most.
 */
export const MAX_TX_INPUT_LENGTH = 6_000;
/**
 * A signed transaction Presign relays: legacy or v0 only (a v1 transaction cannot be signed through Presign yet), so
 * base64 of 1,232 bytes, 1,644 characters, with slack.
 */
export const MAX_SIGNED_TX_LENGTH = 2_000;

/** The size limit of a transaction format. */
export function txSizeLimit(version: "legacy" | number): number {
  return version === 1 ? MAX_V1_TX_BYTES : MAX_LEGACY_TX_BYTES;
}
