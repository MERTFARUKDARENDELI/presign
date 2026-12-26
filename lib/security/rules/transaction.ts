import { findPrivilegedActions, toSnake } from "@/lib/multisig/privileged";
import type { MultisigAnalysis } from "@/lib/multisig/types";
import { programInfo, SYSTEM_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAMS, tradingVenueRead, undecodedTradingVenue, WSOL_MINT } from "@/lib/solana/constants";
import { formatLamports, formatRawAmount } from "@/lib/token/amount";
import { formatTxVersion } from "@/lib/transaction/decoder";
import { idlUnverifiedInstructions } from "@/lib/transaction/unverified";
import { envelopeEvidence, envelopeLabel } from "@/lib/transaction/offline-signers";
import { MAX_STACK_HEIGHT } from "@/lib/transaction/inner";
import { boundedOutflow, walletNetChanges } from "@/lib/transaction/effects";
import type { DecodedInstruction, DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import { buildAssessment } from "../engine";
import type { RiskAssessment, RiskSignal } from "../risk";
import { hasLink, scanText } from "../text-signals";
import type { AnalysisStatus, DataSourceStatus, Evidence } from "../types";
import { assessLinksInText, urlEvidenceText, worstUrlLevel } from "../url-reputation";
import { dflowWorldOrderInput } from "./dflow-flows";
import { actionEvidence, multisigSignals } from "./multisig";
import { phoenixConsumedApproval, phoenixTemporaryClose } from "./phoenix-flows";
import { depositSignal, tradeAccounts, tradeDeposits, tradeSignals, tradeWrappedSol } from "./trade";
import { extraTransactionSignals } from "./transaction-extra";

type EvFn = (e: Omit<Evidence, "id">) => string;

/**
 * Token-2022 extension instructions with direct wallet-security impact.
 * Only instructions of the Token-2022 program count; names alone never do.
 */
function token2022Signals(decoded: DecodedTransaction, wallet: string, ev: EvFn, signals: RiskSignal[], unknownProgramEvidence: string | null) {
  const all = [...decoded.instructions, ...decoded.innerInstructions].filter((i) => i.programId === TOKEN_2022_PROGRAM_ID);

  const guardOff = all.filter((i) => i.type === "token-2022:disableCpiGuard" && i.info.owner === wallet);
  if (guardOff.length > 0) {
    const id = ev({ source: "TRANSACTION_DECODER", label: "Token-2022 DisableCpiGuard", observed: guardOff.map((i) => i.info.account).join(", "), condition: "CPI Guard on a wallet token account is turned off" });
    signals.push({ code: "TX_CPI_GUARD_DISABLED", title: "CPI Guard disabled", description: "Removes a Token-2022 protection that stops other programs from moving tokens out of this account on your behalf.", severity: "MEDIUM", evidenceIds: [id] });
    if (unknownProgramEvidence) {
      signals.push({ code: "TX_CPI_GUARD_DISABLED_WITH_UNKNOWN_PROGRAM", title: "CPI Guard disabled alongside an unverified program", description: "The protection is removed in the same transaction that calls an unidentified program — a drainer pattern.", severity: "HIGH", evidenceIds: [id, unknownProgramEvidence] });
    }
  }

  const confidential = all.filter((i) => i.type.startsWith("token-2022:confidential"));
  if (confidential.length > 0) {
    const id = ev({ source: "TRANSACTION_DECODER", label: "Token-2022 confidential-transfer instructions", observed: String(confidential.length), condition: "encrypted amounts cannot be decoded or simulated as balance changes" });
    signals.push({ code: "TX_TOKEN2022_CONFIDENTIAL", title: "Confidential transfer (amounts hidden)", description: "Encrypted Token-2022 balances are involved; the amounts moved cannot be shown.", severity: "LOW", evidenceIds: [id] });
  }
}

/** Links in memo instructions: flagged only when a deterministic phishing pattern matches. */
function memoLinkSignals(decoded: DecodedTransaction, ev: EvFn, signals: RiskSignal[]) {
  const links = decoded.instructions
    .filter((i) => i.type === "memo" && i.info.memo)
    .flatMap((i) => {
      const s = scanText(i.info.memo);
      return hasLink(s) ? [...s.urls, ...s.domains] : [];
    });
  if (links.length === 0) return;
  const flagged = assessLinksInText(links).filter((a) => a.level === "MEDIUM" || a.level === "HIGH");
  if (flagged.length === 0) return;
  const id = ev({ source: "DETERMINISTIC_RULE", label: "Link in memo (pattern checks)", observed: flagged.map(urlEvidenceText).join("; ").slice(0, 300), condition: "phishing URL patterns; no external reputation service" });
  // A memo cannot move assets itself, so it stays at MEDIUM.
  signals.push({ code: "TX_MEMO_SUSPICIOUS_LINK", title: "Suspicious link in memo", description: `A memo carries a link matching phishing patterns (${worstUrlLevel(flagged)} pattern level). Do not open it.`, severity: "MEDIUM", evidenceIds: [id] });
}

/**
 * An instruction named from an on-chain Anchor IDL is decoded by name and argument layout only. That is
 * enough to read an identified program's intent, not to verify what an unidentified program does — its
 * author wrote the IDL — and a decode that stopped early (`_complete` false) did not read every argument.
 * Either way the analysis is not complete.
 */
export { idlUnverifiedInstructions };

function idlCompletenessCheck(decoded: DecodedTransaction, ev: EvFn, statuses: AnalysisStatus[]) {
  const unverified = idlUnverifiedInstructions(decoded);
  if (unverified.length === 0) return;
  statuses.push("PARTIAL");
  ev({
    source: "ANCHOR_IDL",
    label: "Instructions named only from an IDL",
    observed: unverified.map((i) => `${i.type} (${i.programTrust === "unknown" ? "unidentified program" : "arguments not fully decoded"})`).join(", ").slice(0, 300),
    condition: "an IDL states intent; an unidentified program's own IDL, or a partial decode, is not verified behavior",
  });
}

/**
 * Privileged actions the wallet authorizes directly, outside a multisig: an Anchor instruction (named from its
 * program's IDL) that hands an admin / authority / owner role to another key, removes it, or changes protocol
 * settings, signed by this wallet (or, in a program call, given this wallet's account). The same classification as
 * a multisig payload (lib/multisig/privileged.ts), with the wallet as the only controlled key, except that the
 * wallet's signature alone is no sign of privilege: every transaction has it. Built-in authority changes (BPF loader,
 * SPL Token, System) have their own rules above.
 */
function directPrivilegedSignals(decoded: DecodedTransaction, wallet: string, ev: EvFn, signals: RiskSignal[]) {
  const involves = (i: DecodedInstruction) =>
    i.type.startsWith("anchor:") && (i.parentIndex === undefined ? i.accounts.some((a) => a.signer && a.address === wallet) : i.accounts.some((a) => a.address === wallet));
  const actions = findPrivilegedActions(decoded, "", new Set([wallet]), new Set(), involves, "wallet");
  for (const [i, p] of actions.entries()) {
    if (p.newAuthority !== undefined && p.control === "multisig") continue; // stays with this wallet
    const id = actionEvidence(p, ev);
    const what = `${p.programName} ${p.action}`;
    if (p.kind === "admin-transfer" && p.newAuthority === undefined) {
      signals.push({ code: `TX_ADMIN_CHANGE_UNKNOWN_TARGET:${i}`, title: "Admin change with an unidentified new holder", description: `${what} is named like an authority change signed with your key, but the new holder could not be read from the program's IDL. Verify it before signing.`, severity: "HIGH", evidenceIds: [id] });
    } else if (p.newAuthority === null) {
      signals.push({ code: `TX_ADMIN_AUTHORITY_REMOVED:${i}`, title: "Admin authority removed", description: `${what} removes the role your key holds. This is usually irreversible.`, severity: "HIGH", evidenceIds: [id] });
    } else if (p.newAuthority !== undefined) {
      signals.push({ code: `TX_ADMIN_AUTHORITY_TRANSFER:${i}`, title: "Admin authority handed to another key", description: `${what} makes ${p.newAuthority} the new holder of a role your key holds (read from the program's own IDL: names state intent). Whoever holds it controls the program's privileged functions — confirm the new key through a separate channel.`, severity: "HIGH", evidenceIds: [id] });
    } else {
      signals.push({ code: `TX_ADMIN_ACTION:${i}`, title: "Administrative action signed with your key", description: `${what} is named like an administrative or settings change made with your key's authority (names state intent). Confirm the values before signing.`, severity: "MEDIUM", evidenceIds: [id] });
    }
  }
}

/** IDL names of calls that pay the caller back (`withdraw`, `claimReward`, `decreaseLiquidityV2`). */
const PAYOUT_IX = /^(withdraw|claim|collect|harvest|redeem|(liquid_)?unstake|decrease|remove|close)(_|\d|$)/;

/** What others may receive next to the wallet's own payout before it is reported: a protocol or referral fee, as a share of the total. */
const PAYOUT_FEE_SHARE_PCT = 10n;
/** Rent of a plain token account (165 bytes). */
const TOKEN_ACCOUNT_RENT = 2_039_280n;

/** Stands for the mint of a transfer that names none and touches no account whose mint is known. */
const UNKNOWN_TOKEN = "an unknown token";

type Net = Map<string, bigint>;
const addTo = (net: Net, account: string, amount: bigint) => net.set(account, (net.get(account) ?? 0n) + amount);

/** Token amounts the decoded transfers, mints and burns moved, as net change per account. A mint is no account here. */
function tokenMoves(decoded: DecodedTransaction, mintOf: (account: string) => string | null): Array<{ instruction: number; cpi: boolean; mint: string | null; from: string | null; to: string | null; amount: bigint }> {
  const out = decoded.tokenTransfers.map((t) => ({ instruction: t.instruction, cpi: t.cpi === true, mint: t.mint ?? mintOf(t.destination) ?? mintOf(t.source), from: t.source as string | null, to: t.destination as string | null, amount: BigInt(t.amountRaw) }));
  for (const i of [...decoded.instructions, ...decoded.innerInstructions]) {
    const kind = /^token(?:-2022)?:(mintTo|burn)(?:Checked)?$/.exec(i.type)?.[1];
    // The raw decoder names a mint's receiver `destination`, the simulation's parsed form `account`.
    const account = i.info.account ?? i.info.destination;
    if (!kind || !account || !/^\d+$/.test(i.info.amount ?? "")) continue;
    out.push({ instruction: i.parentIndex ?? i.index, cpi: i.parentIndex !== undefined, mint: i.info.mint ?? mintOf(account), from: kind === "burn" ? account : null, to: kind === "burn" ? null : account, amount: BigInt(i.info.amount!) });
  }
  return out;
}

/**
 * Token accounts this transaction opens for the wallet and closes to it again: the usual way to receive wrapped SOL. No balance names their owner, before or after. An account is left out when an opening names
 * someone else, a close pays someone else, an authority over it changes, or a token instruction on it is not read.
 */
function temporaryAccounts(decoded: DecodedTransaction, wallet: string): Set<string> {
  const opened = new Set<string>();
  const refused = new Set(decoded.authorityChanges.map((c) => c.account));
  for (const i of [...decoded.instructions, ...decoded.innerInstructions]) {
    if (!TOKEN_PROGRAMS.has(i.programId)) continue;
    if (!i.parsed) for (const a of i.accounts) if (a.address) refused.add(a.address);
    if (!/:initializeAccount[23]?$/.test(i.type) || !i.info.account) continue;
    if (i.info.owner === wallet) opened.add(i.info.account);
    else refused.add(i.info.account);
  }
  for (const c of decoded.closes) if (c.destination !== wallet) refused.add(c.account);
  return new Set([...opened].filter((account) => !refused.has(account) && decoded.closes.some((c) => c.account === account)));
}

/**
 * A withdrawal or claim this wallet signs should pay this wallet. A dApp can name another receiver in the same
 * ordinary-looking call, and nothing leaves the wallet itself, so no outflow rule sees it (audit 2026-12-25, AUD-01).
 * Judged in three places, each per token or SOL, so that a gain of one kind does not hide a redirected payout of
 * another: what each payout call transfers or mints, token balances that changed without a decoded transfer, and SOL a
 * program released by changing balances directly (which names no call, so it is judged over the whole transaction).
 * What the wallet itself pays is taken off what others gained; the outflow rules judge that part. A receiver whose
 * owner is unknown is not the wallet, except an account opened for it and closed to it here (temporaryAccounts). Not raised without a successful simulation: the analysis is not complete then.
 */
function payoutSignals(decoded: DecodedTransaction, effects: TransactionEffects, wallet: string, ownerOf: (tokenAccount: string) => string | null, effSource: "ONCHAIN_RPC" | "SIMULATION", ev: EvFn, signals: RiskSignal[]) {
  const payouts = [...decoded.instructions, ...decoded.innerInstructions].filter(
    (i) => i.type.startsWith("anchor:") && PAYOUT_IX.test(toSnake(i.type.slice("anchor:".length))) && i.accounts.some((a) => a.address === wallet && (a.signer || i.parentIndex !== undefined)),
  );
  if (payouts.length === 0) return;
  // A plain transfer names no mint. It is known from the account's balance, or from another transfer that touches it.
  const temporary = temporaryAccounts(decoded, wallet);
  const mints = new Map(effects.tokenChanges.map((c) => [c.tokenAccount, c.mint]));
  for (let found = true; found; ) {
    found = false;
    for (const t of decoded.tokenTransfers) {
      const mint = t.mint ?? mints.get(t.source) ?? mints.get(t.destination);
      for (const account of [t.source, t.destination]) {
        if (!mint || mints.has(account)) continue;
        mints.set(account, mint);
        found = true;
      }
    }
  }
  const mintOf = (account: string) => mints.get(account) ?? null;
  const isOwn = (account: string) => account === wallet || (ownerOf(account) ?? (temporary.has(account) ? wallet : null)) === wallet;
  const moves = tokenMoves(decoded, mintOf);
  const payoutCalls = new Set(payouts.map((i) => i.parentIndex ?? i.index));

  /** Who else gained, when that is more than a fee-like share of what the wallet did not pay itself. */
  const judge = (unit: string, net: Net, ownShare?: bigint): string[] => {
    let own = 0n;
    let others = 0n;
    const gained: Array<[string, bigint]> = [];
    for (const [account, n] of net) {
      if (isOwn(account)) own += n;
      else if (n > 0n) {
        others += n;
        gained.push([account, n]);
      }
    }
    if (own < 0n) others += own;
    const share = ownShare ?? own;
    const wallets = share > 0n ? share : 0n;
    if (others <= (unit === "SOL" ? TX_THRESHOLDS.solNoiseLamports : 0n) || others * 100n <= (others + wallets) * PAYOUT_FEE_SHARE_PCT) return [];
    return gained.map(([a, n]) => `${n} ${unit === "SOL" ? "lamports" : `raw units of ${unit}`} to ${ownerOf(a) ?? a}`);
  };
  const judgeAll = (byUnit: Map<string, Net>) => [...byUnit].flatMap(([unit, net]) => judge(unit, net));
  const netOf = (byUnit: Map<string, Net>, unit: string) => byUnit.get(unit) ?? byUnit.set(unit, new Map()).get(unit)!;

  /**
   * The tokens (and SOL) the payout calls inside instruction `top` moved themselves; null: judge all it moved. A swap
   * that closes a small account on the way is not a payout, but a program that takes a payout and passes it on is
   * judged over the whole instruction. SOL and wrapped SOL stand for each other: either can become the other in between.
   */
  const unitsOf = (top: number): Set<string> | null => {
    const calls = payouts.filter((i) => (i.parentIndex ?? i.index) === top);
    const inside = decoded.innerInstructions.filter((i) => i.parentIndex === top);
    if (calls.some((i) => i.parentIndex === undefined) || inside.some((i) => i.callerIndex === undefined)) return null;
    const below = new Set(calls.map((i) => i.index));
    const units = new Set<string>();
    for (const i of inside) {
      if (i.callerIndex === undefined || i.callerIndex === null || !below.has(i.callerIndex)) continue;
      below.add(i.index);
      if (i.programId === SYSTEM_PROGRAM_ID) units.add("SOL");
      if (!TOKEN_PROGRAMS.has(i.programId)) continue;
      const named = [i.info.source, i.info.destination, i.info.account].map((a) => (a ? mintOf(a) : null));
      units.add(i.info.mint ?? named.find((m) => m !== null) ?? UNKNOWN_TOKEN);
    }
    if (units.has("SOL") || units.has(WSOL_MINT)) units.add("SOL").add(WSOL_MINT);
    return units;
  };

  /** What one call transferred or minted. An account that only passes value on ends at zero. */
  const redirected = (top: number): string[] => {
    const byUnit = new Map<string, Net>();
    for (const m of moves) {
      if (m.instruction !== top || !m.cpi) continue;
      const net = netOf(byUnit, m.mint ?? UNKNOWN_TOKEN);
      if (m.from) addTo(net, m.from, -m.amount);
      if (m.to) addTo(net, m.to, m.amount);
    }
    for (const t of decoded.solTransfers) {
      if (t.instruction !== top || !t.cpi) continue;
      addTo(netOf(byUnit, "SOL"), t.from, -BigInt(t.lamports));
      addTo(netOf(byUnit, "SOL"), t.to, BigInt(t.lamports));
    }
    const units = unitsOf(top);
    return judgeAll(units ? new Map([...byUnit].filter(([unit]) => units.has(unit))) : byUnit);
  };

  /** Net token change per account that the decoded transfers, mints and burns explain. */
  const explained: Net = new Map();
  for (const m of moves) {
    if (m.from) addTo(explained, m.from, -m.amount);
    if (m.to) addTo(explained, m.to, m.amount);
  }

  /** Token balances that changed by more than what was decoded. Wrapped SOL is judged as SOL. */
  const tokensElsewhere = (): string[] => {
    const byUnit = new Map<string, Net>();
    for (const c of effects.tokenChanges) if (c.mint !== WSOL_MINT) addTo(netOf(byUnit, c.mint), c.tokenAccount, BigInt(c.deltaRaw) - (explained.get(c.tokenAccount) ?? 0n));
    return judgeAll(byUnit);
  };

  /** SOL and wrapped SOL that calls without a payout gave the wallet, less what they took; its own instructions aside. */
  const fromOtherCalls = [
    ...decoded.solTransfers.map((t) => ({ instruction: t.instruction, cpi: t.cpi === true, from: t.from as string | null, to: t.to as string | null, amount: BigInt(t.lamports) })),
    ...moves.filter((m) => m.mint === WSOL_MINT),
  ].reduce((sum, m) => {
    const [out, into] = [m.from !== null && isOwn(m.from), m.to !== null && isOwn(m.to)];
    if (payoutCalls.has(m.instruction) || out === into) return sum;
    return into ? sum + m.amount : m.cpi ? sum - m.amount : sum;
  }, 0n);

  /** Wrapped SOL the wallet's own instructions sent to others. */
  const ownWrapped = moves.filter((m) => m.mint === WSOL_MINT && !m.cpi && m.from && m.to && isOwn(m.from) && !isOwn(m.to)).map((m) => ({ to: m.to!, amount: m.amount }));

  /**
   * A payout that reaches the wallet and is sent on by an instruction of its own: the wallet ends without it, so no
   * outflow rule sees it. Reported when half of it or more goes on; a
   * smaller transfer is one the user sees as such. What the wallet moves into a program (staking a
   * claimed reward, a swap) is that program's call: an unidentified one makes the analysis incomplete anyway.
   */
  const sentOn = (): string[] => {
    const out: string[] = [];
    const sent = (unit: string, paid: bigint, transfers: Array<{ to: string; amount: bigint }>) => {
      const total = transfers.reduce((sum, t) => sum + t.amount, 0n);
      if (paid <= (unit === "SOL" ? TX_THRESHOLDS.solNoiseLamports : 0n) || total * 2n < paid) return;
      out.push(...transfers.map((t) => `${t.amount} ${unit === "SOL" ? "lamports" : `raw units of ${unit}`} sent on to ${ownerOf(t.to) ?? t.to}`));
    };
    for (const mint of new Set(moves.map((m) => m.mint))) {
      if (mint === null) continue;
      const own = (m: (typeof moves)[number]) => (m.to && isOwn(m.to) ? m.amount : 0n) - (m.from && isOwn(m.from) ? m.amount : 0n);
      const ofMint = moves.filter((m) => m.mint === mint);
      const paid = ofMint.filter((m) => m.cpi && payoutCalls.has(m.instruction)).reduce((sum, m) => sum + own(m), 0n);
      sent(mint, paid, ofMint.filter((m) => !m.cpi && m.from && m.to && isOwn(m.from) && !isOwn(m.to)).map((m) => ({ to: m.to!, amount: m.amount })));
    }
    // SOL and wrapped SOL are one asset here: wrapping in between must not hide that a payout went on.
    const lamports = [...decoded.solTransfers.filter((t) => !t.cpi && isOwn(t.from) && !isOwn(t.to)).map((t) => ({ to: t.to, amount: BigInt(t.lamports) })), ...ownWrapped];
    const keptSol = effects.solChanges.filter((c) => isOwn(c.address)).reduce((sum, c) => sum + BigInt(c.deltaLamports), decoded.feePayer === wallet && effects.feeLamports ? BigInt(effects.feeLamports) : 0n);
    // A transfer out of an unknown token may be that wrapped SOL going back: then what came in is not taken off.
    const unknownOut = moves.some((m) => m.mint === null && !m.cpi && m.from !== null && isOwn(m.from));
    sent("SOL", keptSol + lamports.reduce((sum, t) => sum + t.amount, 0n) - (unknownOut && fromOtherCalls > 0n ? 0n : fromOtherCalls), lamports);
    return out;
  };

  /** SOL that changed hands outside wrapped-SOL transfers, after the wallet's fee and what it sent in its own instructions. */
  const solElsewhere = (): string[] => {
    const wrapped = new Set(effects.tokenChanges.filter((c) => c.mint === WSOL_MINT).map((c) => c.tokenAccount));
    const tokenAccounts = new Set(effects.tokenChanges.map((c) => c.tokenAccount));
    const net: Net = new Map();
    let total = 0n;
    for (const c of effects.solChanges) {
      const delta = BigInt(c.deltaLamports);
      if (isOwn(c.address)) total += delta;
      addTo(net, c.address, delta - (wrapped.has(c.address) ? (explained.get(c.address) ?? 0n) : 0n));
    }
    const fee = decoded.feePayer === wallet && effects.feeLamports ? BigInt(effects.feeLamports) : 0n;
    addTo(net, wallet, fee);
    // The wallet's share is what the payout can have given it: not SOL that other calls transferred to it or took.
    total += fee;
    total += ownWrapped.reduce((sum, m) => sum + m.amount, 0n) - fromOtherCalls;
    for (const c of effects.solChanges) {
      const gain = net.get(c.address) ?? 0n;
      if (isOwn(c.address) || gain <= 0n) continue;
      const between = (cpi: boolean) => decoded.solTransfers.filter((t) => (t.cpi === true) === cpi).reduce((sum, t) => sum + (t.to === c.address && t.from === wallet ? BigInt(t.lamports) : t.from === c.address && isOwn(t.to) ? -BigInt(t.lamports) : 0n), 0n);
      const least = (a: bigint, b: bigint) => (a < b ? a : b);
      // Sent by the wallet's own instruction (a tip, a payment): the user sees it as a transfer.
      const sent = least(gain, between(false) > 0n ? between(false) : 0n);
      const paid = between(true) > 0n ? between(true) : 0n;
      // The rent of an account this transaction opened: of a token account whoever paid it, of any other what the wallet paid.
      const rent = c.preLamports !== "0" ? 0n : tokenAccounts.has(c.address) ? least(gain - sent, TOKEN_ACCOUNT_RENT) : least(gain - sent, least(paid, openedRentCap(decoded, c.address)));
      const rentPaid = least(rent, paid);
      addTo(net, c.address, -(sent + rent));
      addTo(net, wallet, sent + rentPaid);
      total += sent;
    }
    return judge("SOL", net, total);
  };

  const seen = new Set<number>();
  for (const call of payouts) {
    const top = call.parentIndex ?? call.index;
    if (seen.has(top)) continue;
    // Findings over the whole transaction are reported once, with the first payout call.
    const observed = [...redirected(top), ...(seen.size === 0 ? [...tokensElsewhere(), ...solElsewhere(), ...sentOn()] : [])];
    seen.add(top);
    if (observed.length === 0) continue;
    const what = `${call.programName} ${call.type.slice("anchor:".length)}`;
    const id = ev({ source: effSource, label: `Instruction #${top} ${what}: who is paid`, observed: [...new Set(observed)].join("; ").slice(0, 300), condition: `a withdrawal or claim pays the wallet that signs it; others receive at most ${PAYOUT_FEE_SHARE_PCT}%` });
    signals.push({ code: `TX_PAYOUT_NOT_TO_WALLET:${top}`, title: "A payout goes to someone else", description: `${what} is named like a withdrawal or claim, but in the simulation someone other than your wallet receives all or a large part of it. Check that you know the receiver.`, severity: "MEDIUM", evidenceIds: [id] });
  }
}

/**
 * Deterministic transaction risk rules evaluated from the perspective of one
 * wallet. Simulation success is only an input here — it never implies SAFE.
 * Unknown destinations/programs are reported as "unverified", not malicious.
 */

export const TX_THRESHOLDS = {
  /** Ignore SOL dust below this (lamports). */
  solNoiseLamports: 10_000n,
  drainRatioPct: 90n,
  multiAssetDrainMints: 3,
} as const;

export interface TxRuleInput {
  decoded: DecodedTransaction;
  effects: TransactionEffects | null;
  wallet: string;
  /** token account → owner, from pre-state (lets rules attribute approvals/closes). */
  tokenAccountOwners?: Record<string, string>;
  /** Extra status for effect collection (e.g. INSUFFICIENT_DATA when simulation could not run). */
  effectsStatus: AnalysisStatus;
  /** Squads multisig layer (proposal contents, configuration), when the transaction touches a multisig. */
  multisig?: MultisigAnalysis | null;
  demo?: boolean;
  now?: Date;
  /**
   * When the transaction's orders execute, ms since the epoch: an executed transaction's block time. Defaults to
   * `now` (a transaction about to be signed), or null when it uses a durable nonce (it can execute at any later
   * time). null: unknown, so no signed oracle price counts as current.
   */
  orderTimeMs?: number | null;
}

export function evaluateTransactionRisk(input: TxRuleInput): RiskAssessment {
  const { decoded, effects, wallet } = input;
  const evidence: Evidence[] = [];
  const signals: RiskSignal[] = [];
  const statuses: AnalysisStatus[] = [];
  const sources: DataSourceStatus[] = [];
  const src = (s: Evidence["source"]) => (input.demo ? "DEMO" : s);
  let n = 0;
  const ev = (e: Omit<Evidence, "id">) => {
    const id = `tx:e${++n}`;
    evidence.push({ id, ...e, source: src(e.source) });
    return id;
  };
  const owners = input.tokenAccountOwners ?? {};
  const ownedByWallet = (tokenAccount: string) =>
    owners[tokenAccount] === wallet ||
    effects?.tokenChanges.some((t) => t.tokenAccount === tokenAccount && t.owner === wallet) === true;
  const ownerOf = (tokenAccount: string): string | null =>
    (Object.hasOwn(owners, tokenAccount) ? owners[tokenAccount] : undefined) ?? effects?.tokenChanges.find((t) => t.tokenAccount === tokenAccount && t.owner)?.owner ?? null;

  // ---------- Decoder facts ----------
  sources.push({ source: input.demo ? "DEMO" : "TRANSACTION_DECODER", status: "OK", detail: `${decoded.instructions.length} instruction(s), ${formatTxVersion(decoded.version)}` });
  if (!decoded.lookupTablesResolved) {
    statuses.push("PARTIAL");
    ev({ source: "TRANSACTION_DECODER", label: "Address lookup tables", observed: "unresolved", condition: "some accounts unknown" });
  } else if (decoded.undecodedInstructions.length > 0) {
    statuses.push("PARTIAL");
  } else {
    statuses.push("COMPLETE");
  }

  // Plan A5-02: every inner (CPI) record must sit one level below a call that is there. A skipped or impossible
  // level means a call may be missing from what was decoded, so the analysis is PARTIAL, never COMPLETE.
  const tree = decoded.cpiTree;
  if (tree && tree.unplaced > 0) {
    statuses.push("PARTIAL");
    const id = ev({
      source: decoded.innerInstructionsSource === "EXECUTED" ? "ONCHAIN_RPC" : "SIMULATION",
      label: "Inner (CPI) call tree",
      observed: `${tree.unplaced} record(s) not placed; deepest placed call ${tree.maxDepth} level(s) down`,
      condition: `each call one level below the call that made it, at most ${MAX_STACK_HEIGHT - 1} levels (SIMD-0268)`,
    });
    signals.push({ code: "TX_CPI_DEPTH_UNVERIFIED", title: "Call depth could not be verified", description: "Some of the program calls this transaction makes could not be placed in its call tree (a level is skipped or impossible). A call may be missing from what is shown, so its effect cannot be fully verified.", severity: "MEDIUM", evidenceIds: [id] });
  }

  const envelope = decoded.offlineSigner ?? null;
  if (envelope) {
    const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${envelope.instruction} ${envelopeLabel(envelope)}`, observed: envelopeEvidence(envelope), condition: "offline signature with no blockhash: valid until used or cancelled" });
    signals.push({ code: "TX_DURABLE_NONCE", title: "Signature that never expires", description: `The authorizing signature travels in ${envelopeLabel(envelope)}, a durable-nonce replacement: it has no blockhash and stays valid until it is used or cancelled, so whoever holds it can submit it later, a technique used by drainers.`, severity: "MEDIUM", evidenceIds: [id] });
  } else if (decoded.usesDurableNonce) {
    const id = ev({ source: "TRANSACTION_DECODER", label: "First instruction", observed: "AdvanceNonceAccount", condition: "durable nonce" });
    signals.push({ code: "TX_DURABLE_NONCE", title: "Durable nonce transaction", description: "This signed transaction never expires and could be submitted later, a technique used by drainers.", severity: "MEDIUM", evidenceIds: [id] });
  }

  for (const ch of decoded.authorityChanges) {
    if (ch.kind === "system-assign" && ch.authorityType === "ProgramOwner" && ch.account === wallet && ch.newAuthority !== SYSTEM_PROGRAM_ID) {
      const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${ch.instruction} System assign`, observed: `${ch.account} → program ${ch.newAuthority}`, condition: "wallet reassigned to another program" });
      signals.push({ code: "TX_WALLET_OWNER_REASSIGN", title: "Wallet ownership transfer", description: "Your wallet account would be assigned to another program — you could permanently lose control of it.", severity: "CRITICAL", evidenceIds: [id] });
    }
    if (ch.kind === "system-assign" && ch.authorityType === "NonceAuthority" && ch.currentAuthority === wallet) {
      const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${ch.instruction} nonce authority`, observed: ch.newAuthority, condition: "authority leaves wallet" });
      signals.push({ code: "TX_NONCE_AUTHORITY_CHANGE", title: "Nonce authority change", description: "Control of a durable nonce account moves to another address.", severity: "HIGH", evidenceIds: [id] });
    }
    if (ch.kind === "program-upgrade-authority" && ch.currentAuthority === wallet && ch.newAuthority !== wallet) {
      const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${ch.instruction} BPF loader SetAuthority`, observed: `${ch.account} → ${ch.newAuthority ?? "none (immutable)"}`, condition: "upgrade authority held by wallet is reassigned" });
      signals.push({ code: "TX_UPGRADE_AUTHORITY_CHANGE", title: ch.newAuthority ? "Program upgrade authority transfer" : "Program made immutable", description: ch.newAuthority ? "Control over upgrading a program you own moves to another address — whoever holds it can replace the program's code." : "Removes the upgrade authority permanently; the program can never be upgraded again.", severity: ch.newAuthority ? "CRITICAL" : "HIGH", evidenceIds: [id] });
    }
    if (ch.kind === "token-authority" && ch.currentAuthority === wallet && ch.newAuthority !== wallet) {
      const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${ch.instruction} SetAuthority(${ch.authorityType})`, observed: `${ch.account} → ${ch.newAuthority ?? "none"}`, condition: "authority held by wallet is reassigned" });
      if (ch.authorityType === "AccountOwner") {
        signals.push({ code: "TX_TOKEN_ACCOUNT_OWNER_CHANGE", title: "Token account ownership transfer", description: "Ownership of your token account (and all its tokens) moves to another address.", severity: "CRITICAL", evidenceIds: [id] });
      } else if (ch.authorityType === "CloseAccount") {
        signals.push({ code: "TX_CLOSE_AUTHORITY_CHANGE", title: "Close authority transfer", description: "Another address could close your token account and take its rent.", severity: "HIGH", evidenceIds: [id] });
      } else {
        signals.push({ code: "TX_MINT_AUTHORITY_CHANGE", title: `${ch.authorityType} authority change`, description: "A token authority you hold is being reassigned.", severity: "MEDIUM", evidenceIds: [id] });
      }
    }
  }

  for (const ap of decoded.approvals) {
    if (ap.delegate === wallet || (ap.owner !== wallet && !ownedByWallet(ap.account))) continue;
    const consumed = phoenixConsumedApproval(decoded, wallet, ap);
    if (consumed) {
      // CLAUDE.md rule 5 stays: the level comes from this deterministic check, which only lowers the exact Phoenix pattern.
      const id = ev({ source: decoded.innerInstructionsSource === "EXECUTED" ? "ONCHAIN_RPC" : "SIMULATION", label: `Instruction #${ap.instruction}${ap.cpi ? " (inside Ember's call)" : ""} token approval, used by Ember withdraw #${consumed.emberWithdraw}`, observed: `delegate ${ap.delegate} (Ember's state account), amount ${ap.amountRaw}; no delegation left on ${ap.account} after the transaction`, condition: "approval of the wallet's Phoenix USD account to Ember for exactly the amount its withdraw takes, used up in the same transaction" });
      signals.push({ code: "TX_TOKEN_APPROVAL_CONSUMED", title: "Spending approval used up in this transaction", description: `Lets Phoenix's Ember swap take exactly ${ap.amountRaw} (raw units) of Phoenix USD from your account for this withdrawal. The transaction uses all of it, so no approval remains afterwards.`, severity: "LOW", evidenceIds: [id] });
      continue;
    }
    const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${ap.instruction} token approval`, observed: `delegate ${ap.delegate}, amount ${ap.unlimited ? "UNLIMITED (u64 max)" : ap.amountRaw}`, condition: "delegate is not the wallet" });
    signals.push(
      ap.unlimited
        ? { code: "TX_UNLIMITED_APPROVAL", title: "Unlimited token approval", description: "Grants another address permission to move ALL tokens in this account at any time.", severity: "CRITICAL", evidenceIds: [id] }
        : { code: "TX_TOKEN_APPROVAL", title: "Token spending approval", description: "Grants another address permission to move tokens from your account later.", severity: "HIGH", evidenceIds: [id] },
    );
  }

  for (const c of decoded.closes) {
    if (c.authority === wallet && c.destination !== wallet) {
      const temporary = phoenixTemporaryClose(decoded, wallet, c);
      if (temporary) {
        const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${c.instruction} CloseAccount`, observed: `rent → fee payer ${c.destination}; ${c.account} (your Phoenix USD account) opened by it at #${temporary.opened}; ${temporary.amountRaw} moved in and out at #${temporary.moves.join(", #")}`, condition: "the fee payer opened this Phoenix USD account in this transaction and it closes empty" });
        signals.push({ code: "TX_CLOSE_RENT_TO_FEE_PAYER", title: "Temporary account closed, rent back to the fee payer", description: "Closes the Phoenix USD account the fee payer opened for this deposit or withdrawal; its SOL rent goes back to the fee payer. If you had already opened that account yourself, the rent you paid for it goes to the fee payer.", severity: "LOW", evidenceIds: [id] });
        continue;
      }
      const id = ev({ source: "TRANSACTION_DECODER", label: `Instruction #${c.instruction} CloseAccount`, observed: `rent → ${c.destination}`, condition: "rent destination is not the wallet" });
      signals.push({ code: "TX_CLOSE_RENT_TO_OTHER", title: "Account rent sent elsewhere", description: "Closes your token account and sends its SOL rent to another address.", severity: "HIGH", evidenceIds: [id] });
    }
  }

  const unknownPrograms = decoded.programs.filter((p) => p.trust === "unknown" && !undecodedTradingVenue(p.programId));
  let unknownProgramEvidence: string | null = null;
  if (unknownPrograms.length > 0) {
    const id = ev({ source: "TRANSACTION_DECODER", label: "Unverified programs", observed: unknownPrograms.map((p) => p.programId).join(", "), condition: "program identity not in known list" });
    unknownProgramEvidence = id;
    signals.push({ code: "TX_UNKNOWN_PROGRAM", title: "Unverified program", description: "Calls a program this tool cannot identify. Unknown does not mean malicious, but its behavior is only visible through simulation.", severity: "LOW", evidenceIds: [id] });
  }
  // A recognized trading venue is named, not read: its order's leverage, price limit and payout are not checked, so
  // it stays a LOW that an automated signer may not act on alone, and still counts as unverified for the rules below.
  // A venue counts as not decoded while any of its calls, top level or inside another, is not fully read. A call only
  // the program's own on-chain IDL could name (lib/anchor/source.ts: display, no rules) is not read either: DFlow
  // publishes one, and a swap its dedicated decoder refused must not count as checked (tradingVenueRead).
  const calls = [...decoded.instructions, ...decoded.innerInstructions];
  const recognized = decoded.programs.filter((p) => p.trust === "unknown" && undecodedTradingVenue(p.programId));
  const venues = recognized.filter((p) => !tradingVenueRead(p.programId, calls));
  // A venue whose calls are all read (lib/trade/phoenix.ts, lib/trade/dflow.ts): the orders are checked, the program
  // still is not.
  const readVenues = recognized.filter((p) => tradingVenueRead(p.programId, calls));
  if (readVenues.length > 0) {
    const names = [...new Set(readVenues.map((p) => undecodedTradingVenue(p.programId)!.name))];
    const id = ev({ source: "TRANSACTION_DECODER", label: "Trading venues decoded, programs not verified", observed: readVenues.map((p) => `${undecodedTradingVenue(p.programId)!.name} (${p.programId})`).join(", "), condition: "every call to the program is decoded; the program's identity is recognized by address, its code is not verified" });
    unknownProgramEvidence ??= id;
    signals.push({ code: "TRADE_VENUE_UNVERIFIED", title: "Trading venue read, program not verified", description: `Calls ${names.join(", ")}. Presign reads what these calls ask for (orders, price limits, collateral moves, trading authority) and checks it below, but what the program then does is only visible through the simulation.`, severity: "LOW", evidenceIds: [id] });
  }
  if (venues.length > 0) {
    const names = venues.map((p) => undecodedTradingVenue(p.programId)!.name);
    const id = ev({ source: "TRANSACTION_DECODER", label: "Trading venues Presign does not decode", observed: venues.map((p, i) => `${names[i]} (${p.programId})`).join(", "), condition: "program recognized by address; its instructions are not decoded by Presign" });
    unknownProgramEvidence ??= id;
    signals.push({ code: "TRADE_VENUE_NOT_DECODED", title: "Trading venue Presign cannot read yet", description: `Calls ${[...new Set(names)].join(", ")}. Presign recognizes the program but does not decode its orders yet, so leverage, price limits and where proceeds go are not checked. Only the simulation shows its effect.`, severity: "LOW", evidenceIds: [id] });
  }

  idlCompletenessCheck(decoded, ev, statuses);
  directPrivilegedSignals(decoded, wallet, ev, signals);
  token2022Signals(decoded, wallet, ev, signals, unknownProgramEvidence);
  extraTransactionSignals({ decoded, effects, wallet, ownedByWallet, ev, signals });
  tradeSignals(decoded, wallet, ownedByWallet, ownerOf, ev, signals, input.orderTimeMs !== undefined ? input.orderTimeMs : decoded.usesDurableNonce ? null : (input.now ?? new Date()).getTime());
  memoLinkSignals(decoded, ev, signals);
  if (input.multisig) {
    const nonce = envelope
      ? { nonce: envelope.nonceAccount, authority: envelope.nonceAuthority, via: envelope }
      : decoded.usesDurableNonce
        ? { nonce: decoded.instructions[0]?.info.nonce ?? null, authority: decoded.instructions[0]?.info.authority ?? null }
        : null;
    // Every multisig the transaction acts on, each against its own configuration: the worst finding of any of them stands.
    const all = [input.multisig, ...(input.multisig.others ?? [])];
    for (const ms of all) multisigSignals({ ms, signer: wallet, nonce, history: ms.history ?? null }, ev, signals, statuses, sources);
    if (all.length > 1) {
      const id = ev({ source: "TRANSACTION_DECODER", label: "Multisigs acted on", observed: all.map((m) => m.multisig ?? "unknown").join(", "), condition: "Squads instructions for more than one multisig in one transaction" });
      signals.push({ code: "MS_MULTIPLE_MULTISIGS", title: "Acts on more than one multisig", description: `This transaction carries Squads instructions for ${all.length} different multisigs. Each is analyzed against its own configuration above; confirm you mean to act on every one of them, since an unrelated instruction can be added to make a transaction look routine.`, severity: "MEDIUM", evidenceIds: [id] });
    }
  }

  // ---------- Effects (simulation / executed) ----------
  if (!effects) {
    statuses.push(input.effectsStatus === "COMPLETE" ? "INSUFFICIENT_DATA" : input.effectsStatus);
    sources.push({ source: "SIMULATION", status: "FAILED", detail: "No simulation result — asset movements are unknown" });
  } else {
    const effSource = effects.source === "EXECUTED" ? "ONCHAIN_RPC" : "SIMULATION";
    sources.push({ source: input.demo ? "DEMO" : effSource, status: "OK", detail: effects.source === "EXECUTED" ? "Executed transaction balances" : `Simulation at slot ${effects.slot ?? "?"}` });
    statuses.push(input.effectsStatus);
    if (effects.stale) statuses.push("PARTIAL");
    if (effects.preStateConsistency?.kind === "UNVERIFIED") {
      ev({ source: effSource, label: "Pre-state at simulation slot", observed: "not confirmed", condition: "balance changes may include other transactions' activity" });
      statuses.push("PARTIAL");
    }

    if (!effects.success) {
      const id = ev({ source: effSource, label: effects.source === "EXECUTED" ? "Execution result" : "Simulation result", observed: effects.error ?? "failed", condition: "transaction fails" });
      signals.push({ code: "TX_SIMULATION_FAILED", title: effects.source === "EXECUTED" ? "Transaction failed on-chain" : "Simulation failed", description: "The transaction fails; no balance changes could be observed. If signed it would likely fail and still cost a fee.", severity: "LOW", evidenceIds: [id] });
      statuses.push("PARTIAL");
    } else {
      evaluateEffects(effects, input, ev, signals, statuses, effSource);
      payoutSignals(decoded, effects, wallet, ownerOf, effSource, ev, signals);
    }
  }

  const status = reduce(statuses);
  return buildAssessment({ category: "transaction", signals, evidence, sources, status, now: input.now });
}

function reduce(statuses: AnalysisStatus[]): AnalysisStatus {
  if (statuses.includes("UNAVAILABLE") || statuses.includes("INSUFFICIENT_DATA")) return "INSUFFICIENT_DATA";
  return statuses.every((s) => s === "COMPLETE") ? "COMPLETE" : "PARTIAL";
}

/** Rent-exempt minimum (lamports) for an account of `space` bytes: (space + 128) × 3480 × 2. */
export function rentExemptMinimum(space: bigint): bigint {
  return (space + 128n) * 6960n;
}

/**
 * Whether a new account's lamports stay out of an arbitrary program's reach. A program can move lamports out of
 * any account it owns, so rent paid into an account an unverified program owns is SOL that program can take; so
 * is rent for a System-owned account with data (only a program-derived address of the caller can be one). Accounts
 * owned by a core or identified program (SPL Token, Token-2022, Squads, …) and plain System accounts qualify.
 */
function rentOwnerTrusted(owner: string | null | undefined, space: bigint): boolean {
  if (!owner) return false;
  if (owner === SYSTEM_PROGRAM_ID) return space === 0n;
  return programInfo(owner).trust !== "unknown";
}

/** The most lamports that count as rent of `account`: its rent-exempt minimum when a program call opens it here, for a trusted owner. */
function openedRentCap(decoded: DecodedTransaction, account: string): bigint {
  const created = decoded.innerInstructions.find((i) => /^system:createAccount(WithSeed)?$/.test(i.type) && i.info.newAccount === account);
  if (!created?.info.space || !/^\d+$/.test(created.info.space)) return 0n;
  const space = BigInt(created.info.space);
  return rentOwnerTrusted(created.info.owner, space) ? rentExemptMinimum(space) : 0n;
}

/**
 * Lamports the wallet deposits into accounts created by program calls, capped at each account's rent-exempt minimum.
 * Only accounts whose owner program cannot simply take the lamports back count as rent (rentOwnerTrusted).
 */
function rentDeposits(decoded: DecodedTransaction, wallet: string, include: (newAccount: string | null) => boolean = () => true): bigint {
  let total = 0n;
  for (const i of decoded.innerInstructions) {
    if ((i.type !== "system:createAccount" && i.type !== "system:createAccountWithSeed") || (i.info.source ?? i.info.from) !== wallet) continue;
    if (!include(i.info.newAccount ?? null)) continue;
    if (!i.info.lamports || !/^\d+$/.test(i.info.lamports) || !i.info.space || !/^\d+$/.test(i.info.space)) continue;
    if (!rentOwnerTrusted(i.info.owner, BigInt(i.info.space))) continue;
    const lamports = BigInt(i.info.lamports);
    const cap = rentExemptMinimum(BigInt(i.info.space));
    total += lamports < cap ? lamports : cap;
  }
  return total;
}

function evaluateEffects(
  effects: TransactionEffects,
  input: TxRuleInput,
  ev: (e: Omit<Evidence, "id">) => string,
  signals: RiskSignal[],
  statuses: AnalysisStatus[],
  effSource: "ONCHAIN_RPC" | "SIMULATION",
) {
  const { decoded, wallet } = input;
  const { solDelta, tokenDeltas } = walletNetChanges(wallet, effects.solChanges, effects.tokenChanges);
  const concurrent = effects.preStateConsistency?.concurrent ?? [];
  const slots = `slots ${effects.preStateSlot ?? "?"}–${effects.preStateConsistency?.laterSlot ?? "?"}`;

  // SOL
  const fee = decoded.feePayer === wallet && effects.feeLamports ? BigInt(effects.feeLamports) : 0n;
  // Only top-level transfers count as "explained"; CPI transfers are moved by a program on your behalf.
  const destinations = decoded.solTransfers.filter((t) => t.from === wallet && !t.cpi);
  const cpiDestinations = decoded.solTransfers.filter((t) => t.from === wallet && t.cpi);
  // The network fee (`fee`, which already includes the priority fee the tx sets: getFeeForMessage, the estimate
  // that stands in for it, and an executed transaction's meta.fee all count it) is taken off the outflow once —
  // not explained a second time (audit 2026-10-19, SOL-022). Rent for accounts a program creates on the wallet's
  // behalf (e.g. a multisig proposal) is explained up to the rent-exempt minimum for the account's size — anything
  // above that is still unexplained outflow.
  //
  // Trade Guard: SOL the wallet wraps only to fund an order's wrapped-SOL deposit and, once an order deposits
  // something, rent for the order's own accounts (position, request, order) belong to that order. They are reported
  // as the order's deposit and taken out of what the rules below rate (tradeDeposits says what qualifies).
  const deposits = tradeDeposits(decoded, wallet);
  const wrapped = tradeWrappedSol(deposits, destinations);
  const orderAccounts = tradeAccounts(decoded, wallet);
  const tradeRent = deposits.length > 0 ? rentDeposits(decoded, wallet, (a) => a !== null && orderAccounts.has(a)) : 0n;
  const tradeSol = wrapped.lamports + tradeRent;
  const plainDestinations = destinations.filter((t) => !wrapped.transfers.includes(t));
  const rent = rentDeposits(decoded, wallet) - tradeRent;
  const explained = plainDestinations.reduce((s, t) => s + BigInt(t.lamports), 0n) + rent;
  let outflow = -solDelta - fee - tradeSol;
  let preLamports = effects.solChanges.find((c) => c.address === wallet)?.preLamports;
  let condition = "wallet SOL decreases beyond network fee";
  const uncertain: string[] = [];
  if (wrapped.lamports > 0n) {
    const wsolDeposits = deposits.filter((d) => wrapped.transfers.some((t) => t.to === d.transfer.source));
    const extra = tradeRent > 0n ? [ev({ source: effSource, label: "Rent for the order's own accounts", observed: `${formatLamports(tradeRent.toString())} SOL`, condition: "accounts the order instruction names, created by the venue program" })] : [];
    signals.push(depositSignal({ mint: null, label: "SOL", amountRaw: wrapped.lamports, preRaw: preLamports ? BigInt(preLamports) : null, isSol: true }, wsolDeposits, ev, effSource, extra));
  }
  const walletConc = concurrent.find((c) => c.address === wallet && c.lamports.pre !== c.lamports.later);
  if (walletConc) {
    statuses.push("PARTIAL");
    const { pre, later, post } = walletConc.lamports;
    const b = boundedOutflow(outflow, BigInt(later) - BigInt(post) - fee - tradeSol, explained);
    outflow = b.value;
    preLamports = BigInt(pre) > BigInt(later) ? pre : later;
    condition += `; other transactions moved your SOL during the simulation, so the outflow is between ${formatLamports(b.lo.toString())} and ${formatLamports(b.hi.toString())} SOL`;
    const id = ev({ source: effSource, label: "Wallet SOL changed by other transactions", observed: `${formatLamports(pre)} → ${formatLamports(later)} SOL (${slots})`, condition: "balance changed between the snapshots around the simulation" });
    uncertain.push(id);
    signals.push({ code: "TX_SOL_CHANGE_UNCERTAIN", title: "SOL change uncertain", description: "Other transactions changed your wallet's SOL balance while this one was simulated, so its exact SOL effect cannot be isolated. Only outflow that this activity cannot explain is reported as unexpected.", severity: "LOW", evidenceIds: [id] });
  }
  if (outflow > TX_THRESHOLDS.solNoiseLamports) {
    const allDest = [...plainDestinations, ...cpiDestinations];
    const destText = allDest.length
      ? [...new Set(allDest.map((d) => `${d.to}${d.cpi ? " (via program call)" : ""}`))].join(", ")
      : "not visible in instructions";
    const id = ev({ source: effSource, label: "Net SOL leaving your wallet", observed: `${formatLamports(outflow.toString())} SOL → ${destText}`, condition });
    const evidenceIds = [id, ...uncertain];
    if (explained >= outflow && plainDestinations.length === 0 && rent > 0n) {
      signals.push({ code: "TX_RENT_DEPOSIT", title: "SOL deposited as account rent", description: "SOL moves into newly created account(s) as their rent-exempt deposit, not to another wallet.", severity: "LOW", evidenceIds });
    } else if (explained >= outflow) {
      signals.push({ code: "TX_SOL_OUTFLOW", title: "SOL leaves your wallet", description: "SOL is sent to the listed destination. Destination addresses without a known label are unverified, not necessarily malicious — confirm you intend to pay them.", severity: "MEDIUM", evidenceIds });
    } else {
      signals.push({ code: "TX_UNEXPECTED_SOL_OUTFLOW", title: "Unexpected SOL outflow", description: "More SOL leaves your wallet than the visible transfer instructions explain (moved by a program call).", severity: "HIGH", evidenceIds });
    }
    if (preLamports && BigInt(preLamports) > 0n && (outflow * 100n) / BigInt(preLamports) >= TX_THRESHOLDS.drainRatioPct) {
      const id2 = ev({ source: effSource, label: "Share of SOL balance leaving", observed: `${((outflow * 100n) / BigInt(preLamports)).toString()}%`, condition: `>= ${TX_THRESHOLDS.drainRatioPct}%` });
      signals.push({ code: "TX_SOL_DRAIN", title: "Near-total SOL drain", description: "Almost all of your SOL leaves the wallet.", severity: "CRITICAL", evidenceIds: [id, id2] });
    }
  }

  // Tokens. A wallet token account other transactions changed has its own outflow between `pre - post` and
  // `later - post` = `pre - post - (pre - later)`. Bounded per account, the mint's net outflow lies between
  // -delta minus what others took from its accounts and -delta plus what they added.
  const othersByMint = new Map<string, { took: bigint; added: bigint; decimals: number; accounts: string[] }>();
  for (const c of concurrent) {
    if (!c.token || c.token.owner !== wallet || c.token.pre === c.token.later) continue;
    const cur = othersByMint.get(c.token.mint) ?? { took: 0n, added: 0n, decimals: c.token.decimals, accounts: [] };
    const shift = BigInt(c.token.pre) - BigInt(c.token.later);
    if (shift > 0n) cur.took += shift;
    else cur.added -= shift;
    cur.accounts.push(`${c.address}: ${formatRawAmount(c.token.pre, c.token.decimals)} → ${formatRawAmount(c.token.later, c.token.decimals)}`);
    othersByMint.set(c.token.mint, cur);
  }
  const outMints: string[] = [];
  const tokensLeaving = [...tokenDeltas.values()].filter((d) => d.delta < 0n).length;
  for (const mint of new Set([...tokenDeltas.keys(), ...othersByMint.keys()])) {
    const conc = othersByMint.get(mint);
    let delta = tokenDeltas.get(mint)?.delta ?? 0n;
    const decimals = tokenDeltas.get(mint)?.decimals ?? conc?.decimals ?? 0;
    const transfers = decoded.tokenTransfers.filter((t) => t.authority === wallet && !t.cpi && (t.mint === mint || t.mint === null));
    const cpiTransfers = decoded.tokenTransfers.filter((t) => t.authority === wallet && t.cpi && (t.mint === mint || t.mint === null));
    const burns = decoded.instructions.filter((i) => /:burn/.test(i.type) && i.info.owner === wallet && i.info.mint === mint);
    const evidenceIds: string[] = [];
    if (conc) {
      statuses.push("PARTIAL");
      const visible = [...transfers.map((t) => t.amountRaw), ...burns.map((i) => i.info.amount ?? "0")].reduce((s, a) => s + BigInt(a), 0n);
      delta = -boundedOutflow(-delta - conc.took, -delta + conc.added, visible).value;
      const id = ev({ source: effSource, label: `Token balance changed by other transactions (mint ${mint})`, observed: `${conc.accounts.join("; ")} (${slots})`, condition: "balance changed between the snapshots around the simulation" });
      evidenceIds.push(id);
      signals.push({ code: `TX_TOKEN_CHANGE_UNCERTAIN:${mint}`, title: "Token change uncertain", description: "Other transactions changed this token balance in your wallet while this one was simulated, so the exact amount moved cannot be isolated. Only outflow that this activity cannot explain is reported as unexpected.", severity: "LOW", evidenceIds: [id] });
    }
    if (delta >= 0n) continue;
    outMints.push(mint);
    // Trade Guard: an outflow that order deposits account for exactly, and nothing else of this mint leaves.
    const fromWallet = (account: string) => effects.tokenChanges.some((c) => c.tokenAccount === account && c.owner === wallet && c.mint === mint);
    const mintDeposits = deposits.filter((d) => d.mint === mint && fromWallet(d.transfer.source));
    const otherCpi = cpiTransfers.filter((t) => !mintDeposits.some((d) => d.transfer === t));
    const deposited = mintDeposits.reduce((sum, d) => sum + BigInt(d.transfer.amountRaw), 0n);
    if (!conc && mintDeposits.length > 0 && transfers.length === 0 && burns.length === 0 && otherCpi.length === 0 && deposited === -delta) {
      const pre = effects.tokenChanges.filter((c) => c.owner === wallet && c.mint === mint).reduce((sum, c) => sum + BigInt(c.preRaw), 0n);
      signals.push(depositSignal({ mint, label: "Tokens", amountRaw: deposited, preRaw: pre, isSol: false }, mintDeposits, ev, effSource));
      continue;
    }
    const amount = formatRawAmount((-delta).toString(), decimals);
    const dest = [...new Set([...transfers, ...cpiTransfers].map((t) => t.destination))];
    const destOwners = dest.map((d) => effects.tokenChanges.find((c) => c.tokenAccount === d)?.owner ?? d);
    const id = ev({ source: effSource, label: `Token leaving your wallet (mint ${mint})`, observed: `${amount} → ${destOwners.length ? destOwners.join(", ") : burns.length ? "burned" : "unknown destination"}`, condition: "wallet token balance decreases" });
    evidenceIds.unshift(id);

    // What the visible (top-level) transfers and burns of this mint account for. Only that amount is explained:
    // a 1-unit visible transfer must not explain a drain of the same mint by a program call (audit 2026-10-19, SOL-004).
    const visibleOut = [...transfers.map((t) => t.amountRaw), ...burns.map((i) => i.info.amount ?? "0")].reduce((sum, a) => sum + (/^\d+$/.test(a) ? BigInt(a) : 0n), 0n);
    const unexplained = -delta - visibleOut;
    // A swap: the tokens leave through program calls of identified programs only, and the wallet receives something
    // in the same transaction (another token, or SOL beyond the fee). Rated like a visible transfer — the amounts are
    // the user's to check — instead of an unexplained drain (SOL-018). An unidentified program never qualifies.
    const cpiParents = [...new Set(cpiTransfers.map((t) => t.instruction))].map((i) => decoded.instructions[i]);
    const swapProgramsTrusted = cpiParents.length > 0 && cpiParents.every((ix) => ix !== undefined && ix.programTrust !== "unknown");
    const receivedOther = [...tokenDeltas].filter(([m, d]) => m !== mint && d.delta > 0n).map(([m]) => m);
    const receivesSol = solDelta + fee > 0n;
    // A World trade through DFlow's router whose stated amount is exactly what leaves (lib/security/rules/dflow-flows.ts);
    // not when other transactions changed any of the wallet's token balances during the simulation, and only on complete,
    // current effects: "no other token leaves" is read from them, so an untracked account must not hide a second outflow.
    const effectsComplete = input.effectsStatus === "COMPLETE" && !effects.stale && effects.preStateConsistency?.kind !== "UNVERIFIED";
    const world =
      effectsComplete && othersByMint.size === 0 && transfers.length === 0 && burns.length === 0
        ? dflowWorldOrderInput({ decoded, wallet, mint, outflowRaw: -delta, cpiTransfers, walletAccountOf: (a, m) => effects.tokenChanges.some((c) => c.tokenAccount === a && c.owner === wallet && c.mint === m), tokensLeaving })
        : null;
    if ((transfers.length > 0 || burns.length > 0) && unexplained <= 0n) {
      signals.push({ code: `TX_TOKEN_OUTFLOW:${mint}`, title: burns.length && !transfers.length ? "Tokens burned" : "Tokens leave your wallet", description: burns.length && !transfers.length ? `${amount} tokens are permanently burned.` : `${amount} tokens are sent to ${destOwners.join(", ")}. Unlabeled destinations are unverified — confirm the recipient.`, severity: "MEDIUM", evidenceIds });
    } else if (transfers.length === 0 && burns.length === 0 && swapProgramsTrusted && (receivedOther.length > 0 || receivesSol)) {
      const via = [...new Set(cpiParents.map((ix) => ix!.programName))].join(", ");
      const got = [...receivedOther.map((m) => `${formatRawAmount(tokenDeltas.get(m)!.delta.toString(), tokenDeltas.get(m)!.decimals)} of ${m}`), ...(receivesSol ? [`${formatLamports((solDelta + fee).toString())} SOL`] : [])].join(", ");
      const id2 = ev({ source: effSource, label: `Swap through ${via}`, observed: `you receive ${got}`, condition: "tokens leave through calls of identified programs and the wallet receives another asset" });
      signals.push({ code: `TX_TOKEN_SWAP_OUTFLOW:${mint}`, title: "Tokens leave in a swap", description: `${amount} tokens leave through ${via}, and your wallet receives ${got}. Check both amounts against what you expect before signing.`, severity: "MEDIUM", evidenceIds: [...evidenceIds, id2] });
    } else if (world) {
      // CLAUDE.md rule 5 stays: the level comes from this deterministic check, which only rates the exact World pattern.
      const id2 = ev({ source: effSource, label: `World trade through DFlow (instruction #${world.swap.instruction})`, observed: `${amount} stated by the call's World action and moved by ${world.transfers.length} transfer${world.transfers.length === 1 ? "" : "s"} inside it; no other token leaves your wallet`, condition: "the only token leaving goes through the router call's own transfers, in exactly the World amount the call states" });
      signals.push({ code: `DFLOW_WORLD_ORDER_INPUT:${mint}`, title: "Tokens go into a World trade", description: `${amount} tokens leave your wallet into the World prediction-market trade this DFlow request states: the amount it names, moved inside that call. DFlow's router is not a verified build, so Presign shows what leaves, not what the program does with it. Check the amount and where the trade pays out.`, severity: "MEDIUM", evidenceIds: [...evidenceIds, id2] });
    } else {
      const part = transfers.length > 0 || burns.length > 0 ? ` Visible instructions account for ${formatRawAmount(visibleOut.toString(), decimals)}; ${formatRawAmount(unexplained.toString(), decimals)} more leaves through a program call.` : "";
      signals.push({ code: `TX_UNEXPECTED_TOKEN_OUTFLOW:${mint}`, title: "Unexpected token outflow", description: `Tokens leave your wallet through a program call that is not a visible transfer instruction.${part}`, severity: "HIGH", evidenceIds });
    }

    const walletAccounts = effects.tokenChanges.filter((c) => c.owner === wallet && c.mint === mint);
    if (walletAccounts.length > 0 && walletAccounts.every((c) => BigInt(c.postRaw) === 0n) && transfers.length > 0) {
      const id2 = ev({ source: effSource, label: `Remaining balance of ${mint}`, observed: "0", condition: "entire balance moved" });
      signals.push({ code: `TX_FULL_BALANCE_TRANSFER:${mint}`, title: "Entire token balance moved", description: "Your whole balance of this token leaves the wallet.", severity: "HIGH", evidenceIds: [id, id2] });
    }
  }

  if (outMints.length >= TX_THRESHOLDS.multiAssetDrainMints) {
    const id = ev({ source: effSource, label: "Distinct tokens leaving wallet", observed: String(outMints.length), condition: `>= ${TX_THRESHOLDS.multiAssetDrainMints}` });
    signals.push({ code: "TX_MULTI_ASSET_DRAIN", title: "Multiple assets drained", description: "Several different tokens leave your wallet in one transaction — a typical drainer pattern.", severity: "CRITICAL", evidenceIds: [id] });
  }

  // Account state changes that happened via CPI (not visible in top-level decode)
  for (const ch of effects.accountChanges) {
    if (ch.address === wallet && ch.ownerBefore && ch.ownerAfter && ch.ownerBefore !== ch.ownerAfter) {
      const id = ev({ source: effSource, label: "Wallet account owner program", observed: `${ch.ownerBefore} → ${ch.ownerAfter}`, condition: "owner changes" });
      signals.push({ code: "TX_WALLET_OWNER_REASSIGN", title: "Wallet ownership transfer", description: "Your wallet account's owner program changes.", severity: "CRITICAL", evidenceIds: [id] });
    }
    if (ch.tokenOwnerBefore === wallet && ch.tokenOwnerAfter && ch.tokenOwnerAfter !== wallet) {
      const id = ev({ source: effSource, label: `Token account ${ch.address} owner`, observed: `${ch.tokenOwnerBefore} → ${ch.tokenOwnerAfter}`, condition: "token account owner changes" });
      signals.push({ code: "TX_TOKEN_ACCOUNT_OWNER_CHANGE", title: "Token account ownership transfer", description: "Ownership of your token account moves to another address.", severity: "CRITICAL", evidenceIds: [id] });
    }
    if (ch.tokenOwnerBefore === wallet && ch.delegateAfter && ch.delegateAfter !== ch.delegateBefore && ch.delegateAfter !== wallet) {
      const id = ev({ source: effSource, label: `Token account ${ch.address} delegate`, observed: ch.delegateAfter, condition: "new delegate set" });
      signals.push({ code: "TX_TOKEN_APPROVAL", title: "Token spending approval", description: "A new delegate can move tokens from your account.", severity: "HIGH", evidenceIds: [id] });
    }
  }
}
