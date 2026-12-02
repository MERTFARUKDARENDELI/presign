import type { DecodedInstruction, DecodedTransaction } from "./types";

/**
 * Instructions named only from an IDL that does not verify them: an unidentified program's own IDL, or a partial
 * decode. Their names are what the program claims, not checked content (audit 2026-10-18, SOL-001).
 */
export function idlUnverifiedInstructions(decoded: DecodedTransaction): DecodedInstruction[] {
  return [...decoded.instructions, ...decoded.innerInstructions].filter((i) => i.info._decodedBy && (i.programTrust === "unknown" || i.info._complete === "false"));
}
