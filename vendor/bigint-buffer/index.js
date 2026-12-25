"use strict";
/*
 * Takes the place of the npm package bigint-buffer 1.1.5 (package.json "overrides"), which @solana/spl-token uses
 * through @solana/buffer-layout-utils to read and write u64 / u128 fields. That package loads a native addon whose
 * toBigIntLE() can overflow a buffer (GHSA-3gc7-fjrx-p6mg) and has no fixed release. This one has no native code.
 *
 * One deliberate difference: a number that does not fit the width throws. The original wrote other digits instead,
 * and a wrong amount in an instruction is worse than an error.
 */
Object.defineProperty(exports, "__esModule", { value: true });

function toBigIntBE(buf) {
  let n = 0n;
  for (let i = 0; i < buf.length; i++) n = (n << 8n) | BigInt(buf[i]);
  return n;
}

function toBigIntLE(buf) {
  let n = 0n;
  for (let i = buf.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(buf[i]);
  return n;
}

function toBufferLE(num, width) {
  if (num < 0n || num >> BigInt(width * 8) !== 0n) throw new RangeError(`The number does not fit in ${width} unsigned byte(s).`);
  const out = Buffer.alloc(width);
  for (let i = 0, rest = num; i < width; i++, rest >>= 8n) out[i] = Number(rest & 0xffn);
  return out;
}

function toBufferBE(num, width) {
  return toBufferLE(num, width).reverse();
}

exports.toBigIntLE = toBigIntLE;
exports.toBigIntBE = toBigIntBE;
exports.toBufferLE = toBufferLE;
exports.toBufferBE = toBufferBE;
