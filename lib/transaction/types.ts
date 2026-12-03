import type { Gate } from "@/lib/agent/gate";
import type { IdlEnrichment } from "@/lib/anchor/source";
import type { SignerBrief } from "@/lib/multisig/brief";
import type { MultisigAnalysis } from "@/lib/multisig/types";
import type { PolicyReport } from "@/lib/policy/types";
import type { RiskAssessment } from "@/lib/security/risk";
import type { AnalysisStatus } from "@/lib/security/types";
import type { PriceReference, TradeIntent } from "@/lib/trade/types";
import type { OfflineSignerEnvelope } from "./offline-signers";

/** All lamport/token amounts are raw u64 decimal strings. */

export type TxInputKind = "signature" | "serialized-base64" | "serialized-base58" | "demo";

export interface DecodedAccountMeta {
  index: number;
  /** null when the key comes from an address lookup table that could not be resolved. */
  address: string | null;
  signer: boolean;
  writable: boolean;
  source: "static" | "lookup";
}

export interface InstructionAccountRef {
  name: string;
  address: string | null;
  signer: boolean;
  writable: boolean;
  /**
   * CPI (inner) instructions only, plan A5-02: the privileges the transaction itself gives this account. RPC does not
   * report a call's own flags, but they are bounded by these at every depth: a call can never write an account the
   * transaction does not mark writable, and a wallet's signature reaches a call only if the wallet signs the
   * transaction. (A program can also sign for its own PDAs at any depth with invoke_signed; RPC does not show that.)
   */
  txSigner?: boolean;
  txWritable?: boolean;
}

export interface DecodedInstruction {
  index: number;
  programId: string;
  programName: string;
  programTrust: "core" | "known" | "unknown";
  /** e.g. "system:transfer", "token:transferChecked", "unknown". */
  type: string;
  parsed: boolean;
  accounts: InstructionAccountRef[];
  /** Decoded fields; values serialized as strings. Memo text is UNTRUSTED. */
  info: Record<string, string | null>;
  dataLength: number;
  /** For inner (CPI) instructions: index of the top-level instruction that invoked it. */
  parentIndex?: number;
  /** Runtime stack height as reported by RPC: 1 is a top-level instruction, 2 a call it makes, up to 9 (SIMD-0268). */
  stackHeight?: number | null;
  /**
   * For inner (CPI) instructions placed in the call tree (plan A5-02): index in `innerInstructions` of the call that
   * made this one, or null when the top-level instruction `parentIndex` made it. Absent when the caller is not known
   * (no stack heights reported, the caller's record could not be decoded, or this record could not be placed).
   */
  callerIndex?: number | null;
  /**
   * Base64 instruction data, kept for undecoded instructions so a later pass (Anchor IDL) can decode
   * them, and for Squads CPI instructions so the multisig analysis can read votes cast through a program.
   */
  rawData?: string;
}

export interface SolTransfer {
  instruction: number;
  /** True when performed by a program via CPI (inner instruction of `instruction`). */
  cpi?: boolean;
  from: string;
  to: string;
  lamports: string;
}

export interface TokenTransfer {
  instruction: number;
  /** True when performed by a program via CPI (inner instruction of `instruction`). */
  cpi?: boolean;
  program: "spl-token" | "token-2022";
  source: string;
  destination: string;
  authority: string;
  amountRaw: string;
  /** Known only for *Checked instructions; otherwise resolved from account state. */
  mint: string | null;
  decimals: number | null;
}

export interface TokenApproval {
  instruction: number;
  /** True when performed by a program via CPI (inner instruction of `instruction`). */
  cpi?: boolean;
  account: string;
  delegate: string;
  owner: string;
  amountRaw: string;
  unlimited: boolean;
}

export interface AuthorityChange {
  instruction: number;
  /** True when performed by a program via CPI (inner instruction of `instruction`). */
  cpi?: boolean;
  kind: "token-authority" | "system-assign" | "program-upgrade-authority";
  account: string;
  authorityType: string;
  currentAuthority: string | null;
  newAuthority: string | null;
}

export interface AccountClose {
  instruction: number;
  /** True when performed by a program via CPI (inner instruction of `instruction`). */
  cpi?: boolean;
  account: string;
  destination: string;
  authority: string;
}

/**
 * v1 messages carry the compute budget in the message itself instead of
 * ComputeBudget instructions. Unset fields are null; never inferred.
 */
export interface TransactionConfigV1 {
  computeUnitLimit: number | null;
  heapSize: number | null;
  loadedAccountsDataSizeLimit: number | null;
  /** TOTAL priority fee in lamports (not micro-lamports per CU). */
  priorityFeeLamports: string | null;
}

export interface DecodedTransaction {
  version: "legacy" | 0 | 1;
  /** v1 only; null for legacy and v0. */
  transactionConfig: TransactionConfigV1 | null;
  feePayer: string;
  signers: string[];
  signaturesPresent: number;
  recentBlockhash: string;
  accounts: DecodedAccountMeta[];
  instructions: DecodedInstruction[];
  programs: Array<{ programId: string; name: string; trust: "core" | "known" | "unknown" }>;
  solTransfers: SolTransfer[];
  tokenTransfers: TokenTransfer[];
  approvals: TokenApproval[];
  authorityChanges: AuthorityChange[];
  closes: AccountClose[];
  /** Trading orders read from instruction bytes (Trade Guard, lib/trade/). Absent where nothing decoded them. */
  trades?: TradeIntent[];
  /**
   * Market prices for judging perps price limits: those the transaction carries signed by Pyth's trusted key, plus,
   * for a transaction about to be signed, Jupiter's oracle prices read at analysis (lib/trade/doves-price.ts).
   */
  priceReferences?: PriceReference[];
  /**
   * The authorizing signature does not expire with a blockhash: a System durable nonce (first
   * instruction AdvanceNonceAccount) or an offline-signer envelope (`offlineSigner`).
   */
  usesDurableNonce: boolean;
  /** Durable-nonce replacement that carries the authorizing signature (lib/transaction/offline-signers.ts); null or absent when none. */
  offlineSigner?: OfflineSignerEnvelope | null;
  lookupTablesResolved: boolean;
  /** Instructions whose program is recognized but whose data could not be decoded. */
  undecodedInstructions: number[];
  /** CPI instructions, when known from simulation or the executed transaction record. */
  innerInstructions: DecodedInstruction[];
  innerInstructionsSource: "SIMULATION" | "EXECUTED" | "NONE";
  /** The shape of the CPI call tree (plan A5-02); absent until inner instructions are applied. */
  cpiTree?: CpiTreeSummary;
}

/**
 * How deep the calls go and whether every inner record could be placed in the call tree. SIMD-0268 allows 8 nested
 * calls (stack height 9) once its feature gate is active; 4 before. A record that cannot be placed (a skipped level,
 * a height out of range, a height missing while others have one) means a call may be missing from what was decoded.
 */
export interface CpiTreeSummary {
  /** Deepest nesting placed: 1 = called by a top-level instruction, 8 = the SIMD-0268 limit. 0 when none. */
  maxDepth: number;
  /** Inner records that could not be placed in the call tree. Any makes the analysis PARTIAL (TX_CPI_DEPTH_UNVERIFIED). */
  unplaced: number;
  /** False when the RPC reported no stack heights at all: the calls are listed, but their depth is unknown. */
  heightsReported: boolean;
}

export interface SolBalanceChange {
  address: string;
  preLamports: string;
  postLamports: string;
  deltaLamports: string;
}

export interface TokenBalanceChange {
  tokenAccount: string;
  owner: string | null;
  mint: string;
  decimals: number;
  preRaw: string;
  postRaw: string;
  deltaRaw: string;
}

export interface AccountStateChange {
  address: string;
  ownerBefore: string | null;
  ownerAfter: string | null;
  created: boolean;
  closed: boolean;
  /** Token account delegate change (parsed accounts only). */
  delegateBefore?: string | null;
  delegateAfter?: string | null;
  /** Token account authority change (parsed accounts only). */
  tokenOwnerBefore?: string | null;
  tokenOwnerAfter?: string | null;
}

/**
 * An account other transactions changed between the pre-state snapshot and a snapshot taken
 * after the simulation. Its diff above includes that unrelated activity; the transaction's own
 * effect lies between `post - pre` and `post - later`.
 */
export interface ConcurrentChange {
  address: string;
  /** Lamports in the pre-state snapshot, in the later snapshot, and after the simulated transaction. */
  lamports: { pre: string; later: string; post: string };
  /** Token accounts: raw amounts likewise (mint/owner from the pre-state, else the later snapshot). */
  token: { mint: string; owner: string; decimals: number; pre: string; later: string; post: string } | null;
}

/**
 * How the pre-state used for diffs relates to the simulation slot (simulation only).
 * EXACT: the snapshot is from the simulation's own slot. BRACKETED: snapshots before and after the
 * simulation agree for every account not listed in `concurrent`. UNVERIFIED: no snapshot after the
 * simulation could be taken, so changes by other transactions cannot be ruled out.
 */
export interface PreStateConsistency {
  kind: "EXACT" | "BRACKETED" | "UNVERIFIED";
  /** Slot of the snapshot taken after the simulation (BRACKETED only). */
  laterSlot: number | null;
  concurrent: ConcurrentChange[];
}

export interface TransactionEffects {
  /** SIMULATION = pre-sign simulation, EXECUTED = on-chain result of a past tx. */
  source: "SIMULATION" | "EXECUTED" | "DEMO";
  success: boolean;
  error: string | null;
  logs: string[];
  logsTruncated: boolean;
  unitsConsumed: number | null;
  slot: number | null;
  /** Slot of the pre-state snapshot used for diffs (simulation only). */
  preStateSlot: number | null;
  /** Simulation only; absent when no diff was computed (failed simulation, executed or demo effects). */
  preStateConsistency?: PreStateConsistency;
  stale: boolean;
  /** Whether the transaction's own blockhash is still valid (simulation only). */
  blockhashValid: boolean | null;
  feeLamports: string | null;
  solChanges: SolBalanceChange[];
  tokenChanges: TokenBalanceChange[];
  accountChanges: AccountStateChange[];
  notes: string[];
}

export interface TransactionAnalysis {
  inputKind: TxInputKind;
  signature: string | null;
  /** sha256 of the analyzed message bytes (serialized inputs) — lets the client prove it signs exactly what was analyzed. */
  messageHash: string | null;
  cluster: "mainnet-beta" | "devnet";
  perspectiveWallet: string;
  perspectiveSource: "provided" | "fee-payer";
  decoded: DecodedTransaction;
  effects: TransactionEffects | null;
  effectsStatus: AnalysisStatus;
  risk: RiskAssessment;
  /** Squads multisig layer: configuration, proposals and decoded vault payloads. Null when no multisig is involved. */
  multisig: MultisigAnalysis | null;
  /** Programs whose instructions were named from their on-chain Anchor IDL. */
  anchorIdl: IdlEnrichment[];
  /** Plain-language multisig brief (null when no multisig is involved). */
  brief: SignerBrief | null;
  /** Deterministic action for automated signers. */
  gate: Gate;
  /** Team policy check, when a policy was supplied (its signals are already in `risk`). */
  policy?: PolicyReport | null;
  /**
   * When the orders execute, ms since the epoch, as the rules judged their price limits: the block time of an executed
   * transaction, the time of analysis for one about to be signed; null when unknown (durable nonce, no block time).
   * Absent where no analysis ran (demo data).
   */
  orderTimeMs?: number | null;
  demo: boolean;
}

/** Backwards-compatible summary shape. */
export interface Transaction {
  signature: string;
  walletAddress: string;
  blockTime?: number | null;
  status: "success" | "failed" | "unknown";
  instructions: string[];
  balanceChanges: BalanceChange[];
}

export interface BalanceChange {
  asset: string;
  amountRaw: string;
  direction: "in" | "out";
}
