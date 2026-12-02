/**
 * Jupiter's Doves oracle (DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e): the program that owns the price accounts
 * Jupiter Perps reads. Orders built by Jupiter's Perps API refresh prices in the same transaction: a signed Pyth Lazer
 * update (checked through an Ed25519 instruction) and an aggregated-price update.
 *
 * Instruction table from the program's on-chain Anchor IDL (spec 0.1.0, discriminators included), read 2026-12-03.
 * Only instructions whose whole argument layout is known are reported as parsed.
 */

type Args = "none" | "pythLazer" | "unparsed";

export const JUPITER_DOVES_IX: Record<string, { name: string; accounts: string[]; args: Args }> = {
  afaf6d1f0d989bed: { name: "initialize", accounts: ["admin", "feed", "systemProgram"], args: "unparsed" },
  f4bbd2095432ff89: { name: "initializePythLazerPriceFeed", accounts: ["signer", "feed", "systemProgram"], args: "unparsed" },
  "3d413ce5eb8efa75": { name: "updateAgPrice2", accounts: ["signer", "agPriceFeed", "pythLazerFeed", "clFeed", "redstoneFeed"], args: "none" },
  b5e6926274acf91b: { name: "updateAgPriceFeed", accounts: ["signer", "agPriceFeed", "edgeFeed", "clFeed", "pythFeed"], args: "none" },
  a62d2512c669e835: { name: "updateAgPriceFeedToV2", accounts: ["signer", "agPriceFeed", "pythLazerFeed", "redstoneFeed"], args: "none" },
  cb3b5fb0ec154999: { name: "updateManyWithPythLazer", accounts: ["signer", "pythLazerStorage", "pythLazerTreasury", "pythLazerProgram", "systemProgram", "instructionsSysvar"], args: "pythLazer" },
  "759f52c5cf55ed2d": { name: "updateWithSigner", accounts: ["signer", "feed", "systemProgram"], args: "unparsed" },
};

export interface DovesDecode {
  type: string;
  parsed: boolean;
  accountNames: string[];
  info: Record<string, string | null>;
}

export function decodeJupiterDoves(data: Uint8Array, accounts: Array<string | null>): DovesDecode | null {
  if (data.length < 8) return null;
  const spec = JUPITER_DOVES_IX[Buffer.from(data.subarray(0, 8)).toString("hex")];
  if (!spec) return null;
  const type = `jupiterDoves:${spec.name}`;
  // Accounts after the IDL's list (the price feeds being updated) keep generic names.
  const info: Record<string, string | null> = { signer: accounts[0] ?? null };
  if (spec.args === "none") return { type, parsed: data.length === 8, accountNames: spec.accounts, info };
  if (spec.args === "pythLazer") {
    // message_data: bytes (u32 LE length + bytes), ed25519_instruction_index: u16, signature_index: u8, raise: bool.
    if (data.length < 12) return { type, parsed: false, accountNames: spec.accounts, info };
    const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const len = view.readUInt32LE(8);
    const end = 12 + len;
    if (data.length !== end + 4 || data[end + 3] > 1) return { type, parsed: false, accountNames: spec.accounts, info };
    info.messageBytes = String(len);
    info.ed25519Instruction = String(view.readUInt16LE(end));
    info.signatureIndex = String(data[end + 2]);
    info.feeds = String(Math.max(0, accounts.length - spec.accounts.length));
    return { type, parsed: true, accountNames: spec.accounts, info };
  }
  return { type, parsed: false, accountNames: spec.accounts, info };
}
