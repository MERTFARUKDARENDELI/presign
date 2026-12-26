import { Buffer } from "buffer";
import { sha256 } from "@/extension/src/lib/sha256";

/** The one part of node:crypto the analysis uses, for the browser: createHash("sha256").update(data).digest(). */
export function createHash(algorithm: string) {
  if (algorithm !== "sha256") throw new Error(`Not available in private mode: ${algorithm}`);
  const parts: Buffer[] = [];
  const hash = {
    update(data: string | Uint8Array) {
      parts.push(typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data));
      return hash;
    },
    digest(encoding?: "hex"): Buffer | string {
      const out = Buffer.from(sha256(new Uint8Array(Buffer.concat(parts))));
      return encoding ? out.toString(encoding) : out;
    },
  };
  return hash;
}
