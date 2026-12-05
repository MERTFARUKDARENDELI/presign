/**
 * The native Ed25519 signature-verification program (a precompile). It takes no accounts and cannot change any
 * state: the transaction fails unless every listed signature is valid. Programs such as price oracles read it
 * through the instructions sysvar to trust signed data (e.g. a Pyth Lazer price) in another instruction.
 *
 * Layout: u8 signature count, u8 padding, then per signature seven u16 LE values: signature offset, signature
 * instruction index, public key offset, public key instruction index, message offset, message size, message
 * instruction index. An index of 0xFFFF means this instruction's own data.
 */

const OFFSETS_START = 2;
const OFFSETS_SIZE = 14;
const SIGNATURE_SIZE = 64;
const PUBKEY_SIZE = 32;
const THIS_INSTRUCTION = 0xffff;

export interface Ed25519Check {
  /** Instruction the public key / message / signature live in (its index in the transaction). */
  publicKeyInstruction: number;
  messageInstruction: number;
  signatureInstruction: number;
  /** Base58 public key, when its bytes could be read. */
  publicKey: string | null;
  messageBytes: number;
  /** The exact bytes the signature is checked over. */
  message: Uint8Array;
}

export interface Ed25519Decode {
  type: "ed25519:verify";
  /** False when the header or an offset does not fit the data it points into (the runtime rejects such a transaction). */
  parsed: boolean;
  checks: Ed25519Check[];
  info: Record<string, string | null>;
}

/**
 * `index` is this instruction's position; `dataOf(i)` returns another top-level instruction's data (or null when it
 * does not exist). Inner (CPI) calls cannot reach a precompile, so only top-level data is ever referenced.
 */
export function decodeEd25519(data: Uint8Array, index: number, dataOf: (i: number) => Uint8Array | null, encodePubkey: (bytes: Uint8Array) => string): Ed25519Decode {
  const fail = (): Ed25519Decode => ({ type: "ed25519:verify", parsed: false, checks: [], info: { signatures: data.length > 0 ? String(data[0]) : null } });
  if (data.length < OFFSETS_START) return fail();
  const count = data[0];
  // The offsets table must fit; signature, key and message usually follow it in the same data.
  if (count === 0 || data.length < OFFSETS_START + count * OFFSETS_SIZE) return fail();
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const checks: Ed25519Check[] = [];
  for (let s = 0; s < count; s++) {
    const o = OFFSETS_START + s * OFFSETS_SIZE;
    const [sigOff, sigIx, keyOff, keyIx, msgOff, msgSize, msgIx] = [0, 2, 4, 6, 8, 10, 12].map((k) => view.readUInt16LE(o + k));
    const resolve = (ix: number) => (ix === THIS_INSTRUCTION ? index : ix);
    const bytesOf = (ix: number) => (resolve(ix) === index ? data : dataOf(resolve(ix)));
    const fits = (ix: number, off: number, size: number) => {
      const d = bytesOf(ix);
      return d !== null && off + size <= d.length;
    };
    if (!fits(sigIx, sigOff, SIGNATURE_SIZE) || !fits(keyIx, keyOff, PUBKEY_SIZE) || !fits(msgIx, msgOff, msgSize)) return fail();
    const keyBytes = bytesOf(keyIx)!.subarray(keyOff, keyOff + PUBKEY_SIZE);
    checks.push({ publicKeyInstruction: resolve(keyIx), messageInstruction: resolve(msgIx), signatureInstruction: resolve(sigIx), publicKey: encodePubkey(keyBytes), messageBytes: msgSize, message: bytesOf(msgIx)!.subarray(msgOff, msgOff + msgSize) });
  }
  const info: Record<string, string | null> = { signatures: String(count) };
  checks.forEach((c, i) => {
    info[`signature${i + 1}`] = `key ${c.publicKey} over ${c.messageBytes} bytes of instruction #${c.messageInstruction}`;
  });
  return { type: "ed25519:verify", parsed: true, checks, info };
}
