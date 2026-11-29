import type { Gate } from "@/lib/agent/gate";
import type { PolicyReport } from "@/lib/policy/types";
import type { GuardActionInspection, GuardOverview, ScheduledActions } from "@/lib/guard/types";
import type { RiskAssessment, RiskVerdict } from "@/lib/security/risk";
import type { UpgradeCheck } from "@/lib/verify/upgrade";
import type { SignerBrief } from "./brief";
import type { AnalysisStatus } from "@/lib/security/types";
import type { ConfigAction, MultisigAccount, ProposalAccount, ProposalStatusName } from "@/lib/squads/types";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";

/** Serializable result of analyzing the Squads multisig side of a transaction. */

export type PrivilegedKind =
  | "program-upgrade"
  | "upgrade-authority"
  | "program-close"
  | "token-authority"
  | "account-reassign"
  | "admin-transfer"
  | "admin-action";

/** Who controls an authority after the change. */
/** "guard": a Presign Guard whose proposer is this multisig's vault (controlled by the multisig, with a delay and a veto). */
export type AuthorityControl = "multisig" | "guard" | "member" | "outside" | "none";

export interface PrivilegedAction {
  kind: PrivilegedKind;
  /** Human-readable location, e.g. "proposal #12, instruction 0" or "executed CPI of instruction 2". */
  origin: string;
  programId: string;
  programName: string;
  /** e.g. "updateAdmin", "setAuthority(MintTokens)", "upgrade". */
  action: string;
  target: string | null;
  /** undefined = not an authority change; null = authority removed (irreversible). */
  newAuthority?: string | null;
  control: AuthorityControl | null;
  /** Argument or account the new authority was read from (evidence). */
  authorityField: string | null;
  source: "TRANSACTION_DECODER" | "ANCHOR_IDL";
  /** Set when control is "guard": the guard that receives the authority. */
  guard?: { address: string; delaySeconds: number; guardians: number };
}

export interface VaultPayload {
  source: "INSTRUCTION" | "TRANSACTION_ACCOUNT" | "BUFFER_ACCOUNT" | "EXECUTION_CPI";
  /** VaultTransaction PDA, when known. */
  transaction: string | null;
  transactionIndex: string | null;
  vaultIndex: number | null;
  vault: string | null;
  status: "DECODED" | "PARTIAL" | "UNAVAILABLE" | "MALFORMED";
  detail: string | null;
  decoded: DecodedTransaction | null;
  privileged: PrivilegedAction[];
  /** Simulation of the vault executing this payload now (fee paid by an executing member). */
  effects?: TransactionEffects | null;
  effectsStatus?: AnalysisStatus;
  /** Address that paid the fee in the simulation (not part of the proposal). */
  simulatedFeePayer?: string | null;
  /** Why the payload could not be simulated, when it was not. */
  simulationNote?: string | null;
  /** Required signers the multisig cannot sign for (neither the vault nor this transaction's ephemeral signers). */
  foreignSigners?: string[];
  /** Actions this payload schedules through Presign Guard (they run after the guard's delay, unless vetoed). */
  scheduled?: ScheduledActions[];
  /** Program upgrades: hash of the new code and the verified-builds registry status. */
  upgrades?: UpgradeCheck[];
  /** Deterministic risk of the payload from the vault's perspective (asset outflows, approvals). */
  risk?: RiskAssessment | null;
}

export interface MultisigInstructionRef {
  /** Index in the analyzed transaction's top-level instructions. */
  index: number;
  name: string;
  kind: string;
  vote: "approve" | "reject" | "cancel" | null;
  proposal: string | null;
  transactionIndex: string | null;
  member: string | null;
  /** spendingLimitUse: what leaves the vault without a vote (audit 2026-10-18, SOL-009). */
  spend?: { vault: string | null; destination: string | null; mint: string | null; spendingLimit: string | null; amount: string; decimals: number };
}

export interface ProposalRef {
  address: string;
  transactionIndex: string | null;
  status: "OK" | "CREATED_IN_THIS_TX" | "NOT_FOUND" | "FAILED";
  account: ProposalAccount | null;
}

export interface MultisigAnalysis {
  programId: string;
  multisig: string | null;
  account: MultisigAccount | null;
  accountStatus: "OK" | "NOT_FOUND" | "FAILED";
  instructions: MultisigInstructionRef[];
  proposals: ProposalRef[];
  payloads: VaultPayload[];
  configActions: Array<{ origin: string; action: ConfigAction }>;
  /** Multisig PDA and its first vault PDAs — addresses the multisig controls by construction. */
  controlled: string[];
  /** Instructions that could not be decoded (malformed Squads data). */
  malformed: number[];
  /**
   * Pre-sign approve / execute of proposals already on chain: how their earlier votes landed (durable nonce or not).
   * Absent when the transaction acts on no existing proposal, or was already executed.
   */
  history?: ProposalHistory | null;
  /**
   * Other multisigs the same transaction acts on, each analyzed with its own configuration, vaults and members
   * (audit 2026-10-18, SOL-006). The fields above describe the first one.
   */
  others?: MultisigAnalysis[];
}

/** A landed transaction that acted on a proposal inside a durable nonce or one of its replacements (see lib/multisig/history.ts). */
export interface NonceSignedAction {
  signature: string;
  slot: number;
  blockTime: number | null;
  nonceAccount: string;
  nonceAuthority: string;
  /** The offline-signer envelope that carried the signature, e.g. "Anza Ed25519 Programmatic Signer"; null for a System durable nonce. */
  envelope: string | null;
  /** Squads instructions in that transaction that act on the proposal, e.g. proposalCreate, proposalApprove. */
  actions: string[];
  /** Members (or creators) named by those instructions. */
  members: string[];
  /** Block time of the nonce account's previous transaction: the vote may have been signed any time since (or before). */
  nonceIdleSince: number | null;
}

/** How a proposal's votes reached the chain. */
export interface ProposalHistory {
  /** PARTIAL: some transactions could not be loaded, or there were more than the cap. */
  status: "OK" | "PARTIAL" | "FAILED";
  /** Landed transactions that were checked. */
  checked: number;
  nonceSigned: NonceSignedAction[];
}

/** Proposal inspection and multisig overview results (see lib/multisig/inspect.ts). */

export interface ProposalInspection {
  multisig: string;
  transactionIndex: string;
  proposalAddress: string;
  transactionAddress: string;
  transactionKind: "vault" | "batch" | "config" | "missing";
  stale: boolean;
  analysis: MultisigAnalysis;
  risk: RiskAssessment;
  /** Plain-language proposal brief. */
  brief: SignerBrief | null;
  /** Deterministic action for automated signers. */
  gate: Gate;
  /** Team policy check, when a policy was supplied (its signals are already in `risk`). */
  policy: PolicyReport | null;
  /** Durable-nonce check of the votes already on chain. */
  history: ProposalHistory;
  cluster: "mainnet-beta" | "devnet";
  inspectedAt: string;
}

export interface ProposalSummary {
  transactionIndex: string;
  proposalAddress: string;
  transactionAddress: string;
  status: ProposalStatusName | "NO_PROPOSAL" | "NOT_FOUND" | "UNREADABLE";
  statusTimestamp: string | null;
  approvals: number;
  rejections: number;
  stale: boolean;
  /** Set for pending proposals, which are fully inspected. */
  verdict: RiskVerdict | null;
  topSignal: string | null;
  /** Votes already on chain that landed inside a durable nonce; null when not inspected or the history could not be read. */
  signedInAdvance: number | null;
}

export interface MultisigOverview {
  multisig: string;
  account: MultisigAccount | null;
  accountStatus: MultisigAnalysis["accountStatus"];
  vaults: string[];
  posture: RiskAssessment;
  /** Setup rules of the team policy (time lock, threshold), when a policy was supplied; pending proposals are checked in full. */
  policy: PolicyReport | null;
  proposals: ProposalSummary[];
  /** Pending proposals beyond the inspection cap are listed without a verdict. */
  inspectedLimit: number;
  cluster: "mainnet-beta" | "devnet";
  inspectedAt: string;
}

export type InspectResult =
  | { kind: "proposal"; inspection: ProposalInspection }
  | { kind: "multisig"; overview: MultisigOverview }
  | { kind: "guard"; overview: GuardOverview }
  | { kind: "guard-action"; inspection: GuardActionInspection };
