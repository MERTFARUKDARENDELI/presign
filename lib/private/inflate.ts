/** lib/anchor/inflate.ts for the browser: the same call, with the browser's own decompression instead of node:zlib. */
export async function inflate(data: Uint8Array, format: "zlib" | "gzip", maxBytes: number): Promise<Uint8Array> {
  // "deflate" is the zlib format (RFC 1950) here; the raw one is "deflate-raw".
  const reader = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream(format === "zlib" ? "deflate" : "gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new RangeError("Decompressed data is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
