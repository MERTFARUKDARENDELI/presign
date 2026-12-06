import { guardProgramId } from "@/lib/guard/constants";
import { MESSAGE_EXECUTOR_PROGRAM_ID, PROGRAMMATIC_SIGNER_PROGRAM_ID, SPL_NONCE_PROGRAM_ID, VECTOR_PROGRAMS } from "@/lib/transaction/offline-signers";

/** Well-known Solana program ids. Pure constants — safe for client and server. */

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const MEMO_V1_PROGRAM_ID = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
/** Jupiter Prediction Market (YES/NO contracts), the program behind api.jup.ag/prediction/v1. */
export const JUPITER_PREDICTION_PROGRAM_ID = "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp";
/** Jupiter Perpetuals (JLP pool), the program behind perps-api.jup.ag. */
export const JUPITER_PERPS_PROGRAM_ID = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
/** Jupiter's Doves oracle: owns the price accounts the Perps custodies read (checked on chain 2026-12-03). */
export const JUPITER_DOVES_PROGRAM_ID = "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e";
/** Native program that verifies Ed25519 signatures listed in its instruction (Jupiter Perps uses it for signed prices). */
export const ED25519_PROGRAM_ID = "Ed25519SigVerify111111111111111111111111111";
export const BPF_LOADER_UPGRADEABLE_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
export const BUBBLEGUM_PROGRAM_ID = "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY";
export const METAPLEX_CORE_PROGRAM_ID = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";
export const ADDRESS_LOOKUP_TABLE_PROGRAM_ID = "AddressLookupTab1e1111111111111111111111111";
export const STAKE_PROGRAM_ID = "Stake11111111111111111111111111111111111111";
export const VOTE_PROGRAM_ID = "Vote111111111111111111111111111111111111111";

export const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);

export const LAMPORTS_PER_SOL = 1_000_000_000n;
/** Default base fee per signature. */
export const BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000n;

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export type ProgramTrust = "core" | "known" | "unknown";

export interface KnownProgram {
  name: string;
  trust: ProgramTrust;
}

/**
 * Programs whose identity is known. "known" is identity only — it is not a
 * safety endorsement; an unknown program is not automatically malicious.
 */
export const KNOWN_PROGRAMS: Record<string, KnownProgram> = {
  [SYSTEM_PROGRAM_ID]: { name: "System Program", trust: "core" },
  [TOKEN_PROGRAM_ID]: { name: "SPL Token", trust: "core" },
  [TOKEN_2022_PROGRAM_ID]: { name: "SPL Token-2022", trust: "core" },
  [ASSOCIATED_TOKEN_PROGRAM_ID]: { name: "Associated Token Account", trust: "core" },
  [COMPUTE_BUDGET_PROGRAM_ID]: { name: "Compute Budget", trust: "core" },
  [MEMO_PROGRAM_ID]: { name: "Memo", trust: "core" },
  [MEMO_V1_PROGRAM_ID]: { name: "Memo (v1)", trust: "core" },
  [ADDRESS_LOOKUP_TABLE_PROGRAM_ID]: { name: "Address Lookup Table", trust: "core" },
  [STAKE_PROGRAM_ID]: { name: "Stake Program", trust: "core" },
  [VOTE_PROGRAM_ID]: { name: "Vote Program", trust: "core" },
  [BPF_LOADER_UPGRADEABLE_ID]: { name: "BPF Upgradeable Loader", trust: "core" },
  [BUBBLEGUM_PROGRAM_ID]: { name: "Metaplex Bubblegum (cNFT)", trust: "known" },
  [METAPLEX_CORE_PROGRAM_ID]: { name: "Metaplex Core (NFT)", trust: "known" },
  SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf: { name: "Squads Multisig v4", trust: "known" },
  dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH: { name: "Drift Protocol v2", trust: "known" },
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: { name: "Metaplex Token Metadata", trust: "known" },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { name: "Jupiter Aggregator v6", trust: "known" },
  [JUPITER_PREDICTION_PROGRAM_ID]: { name: "Jupiter Prediction Market", trust: "known" },
  [JUPITER_PERPS_PROGRAM_ID]: { name: "Jupiter Perpetuals", trust: "known" },
  [JUPITER_DOVES_PROGRAM_ID]: { name: "Jupiter Doves Oracle", trust: "known" },
  // The Doves oracle's on-chain IDL fixes `pyth_lazer_program` to this address (read 2026-12-03); Doves calls it to
  // verify signed Pyth Lazer prices.
  pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt: { name: "Pyth Lazer", trust: "known" },
  [ED25519_PROGRAM_ID]: { name: "Ed25519 Signature Verify", trust: "core" },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { name: "Orca Whirlpools", trust: "known" },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { name: "Raydium AMM v4", trust: "known" },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { name: "Raydium CLMM", trust: "known" },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { name: "Meteora DLMM", trust: "known" },
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": { name: "Pump.fun", trust: "known" },
  // Durable-nonce replacements: messages signed with no blockhash, valid until used or cancelled.
  [PROGRAMMATIC_SIGNER_PROGRAM_ID]: { name: "Anza Ed25519 Programmatic Signer (pre-audit)", trust: "known" },
  [MESSAGE_EXECUTOR_PROGRAM_ID]: { name: "Anza Message Executor (pre-audit)", trust: "known" },
  [SPL_NONCE_PROGRAM_ID]: { name: "SPL Nonce (pre-audit)", trust: "known" },
  ...Object.fromEntries(Object.entries(VECTOR_PROGRAMS).map(([id, scheme]) => [id, { name: `Blueshift Vector (${scheme})`, trust: "known" as const }])),
};

export interface UndecodedTradingVenue {
  /** Shown in place of "Unknown program". */
  name: string;
  /** Where the address comes from; every entry was also read on mainnet as an executable, upgradeable program. */
  source: string;
}

/**
 * Trading venues Presign recognizes by address. Recognition is a name only: these programs keep trust "unknown", so
 * every rule about what simulation cannot prove (durable nonce, CPI Guard, simulation evasion, IDL-only decoding)
 * still applies. A call Presign does not decode raises TRADE_VENUE_NOT_DECODED; a venue whose calls are all decoded
 * (Phoenix and its Ember and Flight programs, lib/trade/phoenix.ts; DFlow's router, lib/trade/dflow.ts) raises
 * TRADE_VENUE_UNVERIFIED instead. An
 * automated signer may not act on either alone (lib/agent/gate.ts). Addresses read 2026-12-04.
 */
export const UNDECODED_TRADING_VENUES: Readonly<Record<string, UndecodedTradingVenue>> = {
  EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih: { name: "Phoenix Perps", source: "PHOENIX_PROGRAM_ADDRESS in Phoenix's SDK (Ellipsis-Labs/rise-public)" },
  phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf: { name: "Phoenix Perps (beta)", source: "BETA_PHOENIX_PROGRAM_ADDRESS in Phoenix's SDK (Ellipsis-Labs/rise-public)" },
  EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy: { name: "Phoenix Ember (USDC swap)", source: "EMBER_PROGRAM_ID in Phoenix's SDK (Ellipsis-Labs/rise-public); swaps USDC and Phoenix's USD token" },
  F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W: { name: "Phoenix Flight (order proxy)", source: "FLIGHT_PROGRAM_ID in Phoenix's SDK (Ellipsis-Labs/rise-public); forwards Phoenix instructions" },
  DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH: { name: "DFlow order router", source: "DFlow's router, which World's and Kalshi's prediction-market bets go through; IDL published on chain" },
  prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM: { name: "World prediction market", source: "third-party research (chainstacklabs/world-xyz-research); World publishes no IDL" },
};

export function undecodedTradingVenue(programId: string): UndecodedTradingVenue | undefined {
  return Object.hasOwn(UNDECODED_TRADING_VENUES, programId) ? UNDECODED_TRADING_VENUES[programId] : undefined;
}

/**
 * Whether Presign read every call to `programId` among `calls` (top-level and inner instructions) with its own
 * decoder. A call left unparsed, or parsed only for display from the program's on-chain IDL (lib/anchor/source.ts),
 * is not read. The risk rules (TRADE_VENUE_UNVERIFIED vs TRADE_VENUE_NOT_DECODED), the explanation and the report use
 * this one test, so they never disagree.
 */
export function tradingVenueRead(programId: string, calls: ReadonlyArray<{ programId: string; parsed: boolean; info: Record<string, string | null> }>): boolean {
  return calls.every((c) => c.programId !== programId || (c.parsed && c.info._decodedBy !== "on-chain Anchor IDL"));
}

export function programInfo(programId: string): KnownProgram {
  if (programId && programId === guardProgramId()) return { name: "Presign Guard", trust: "known" };
  if (Object.hasOwn(KNOWN_PROGRAMS, programId)) return KNOWN_PROGRAMS[programId];
  const venue = undecodedTradingVenue(programId);
  return venue ? { name: venue.name, trust: "unknown" } : { name: "Unknown program", trust: "unknown" };
}
