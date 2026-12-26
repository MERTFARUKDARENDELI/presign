import "server-only";
import { gunzipSync, inflateSync } from "node:zlib";

/**
 * Decompresses an on-chain IDL, refusing more than `maxBytes` of output. In a module of its own because the browser
 * build of the analysis (scripts/build-private-engine.mjs) has no node:zlib and uses lib/private/inflate.ts instead.
 */
export async function inflate(data: Uint8Array, format: "zlib" | "gzip", maxBytes: number): Promise<Uint8Array> {
  return (format === "zlib" ? inflateSync : gunzipSync)(data, { maxOutputLength: maxBytes });
}
