import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_PROGRAMS } from "@/lib/solana/constants";
import { PHOENIX_EMBER_PROGRAM_ID, PHOENIX_PROGRAM_ID, PHOENIX_USD_MINT } from "@/lib/trade/phoenix";
import type { AccountClose, DecodedInstruction, DecodedTransaction, TokenApproval } from "@/lib/transaction/types";

/**
 * Phoenix Perps' retail deposit and withdrawal move Phoenix's USD token (PhUSD) through the trader's own PhUSD account
 * for one transaction (tests/fixtures/phoenix-perps-2026-12-04.json, kinds "deposit", "withdraw", "withdraw-with-fee"):
 *
 *   deposit:  fee payer opens the account → Ember deposit mints X PhUSD into it → deposit_funds moves X to Phoenix →
 *             CloseAccount returns the rent to the fee payer.
 *   withdraw: Approve(account, Ember's state account, X) → withdraw_funds puts X in → Ember withdraw burns X with that
 *             delegation and pays X USDC to the trader → (CloseAccount, rent to the fee payer).
 *
 * The generic rules read the Approve as "may move your tokens later" (TX_TOKEN_APPROVAL, HIGH) and the close as "rent to
 * someone else" (TX_CLOSE_RENT_TO_OTHER, HIGH). Neither consequence holds when every condition below is met, so the two
 * cases are recognized here and rated LOW instead. Anything short of the exact pattern returns null and the HIGH rule
 * stands: another program, another delegate, another account or mint, an approval larger than what is consumed, an
 * amount that is not read, a rent destination other than the fee payer, or a token instruction on the account that
 * cannot be replayed.
 */

/**
 * Ember's state account: the delegate its withdraw burns PhUSD with, and the mint authority of its deposit. The same
 * address in every Ember call of the fixture (deposit, withdraw, withdraw-with-fee, Flight deposits, onboarding).
 */
export const PHOENIX_EMBER_STATE = "6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz";

/** The wallet's associated PhUSD account under the classic Token program (PhUSD is a classic SPL token, not native SOL). */
export function phoenixUsdAccountOf(wallet: string): string | null {
  try {
    return getAssociatedTokenAddressSync(new PublicKey(PHOENIX_USD_MINT), new PublicKey(wallet), true, new PublicKey(TOKEN_PROGRAM_ID)).toBase58();
  } catch {
    return null;
  }
}

const addr = (i: DecodedInstruction, n: number) => i.accounts[n]?.address ?? null;
const signs = (i: DecodedInstruction, wallet: string) => i.accounts.some((a) => a.address === wallet && a.signer);
const amountOf = (i: DecodedInstruction): bigint | null => {
  const a = i.info.amountRaw;
  return a !== null && a !== undefined && /^\d+$/.test(a) ? BigInt(a) : null;
};

/** A top-level, fully read Ember call by `wallet` through Ember's state account, with the PhUSD account it uses. */
function emberCall(i: DecodedInstruction, wallet: string, name: "deposit" | "withdraw") {
  if (i.parentIndex !== undefined || !i.parsed || i.programId !== PHOENIX_EMBER_PROGRAM_ID || i.type !== `phoenixEmber:${name}`) return null;
  if (addr(i, 0) !== wallet || !signs(i, wallet) || addr(i, 1) !== PHOENIX_EMBER_STATE || addr(i, 3) !== PHOENIX_USD_MINT) return null;
  return { index: i.index, phoenixUsdAccount: addr(i, 5), amount: amountOf(i) };
}

/** A top-level, fully read Phoenix deposit or withdrawal signed by `wallet`, with the PhUSD account it uses. */
function phoenixCollateral(i: DecodedInstruction, wallet: string) {
  if (i.parentIndex !== undefined || !i.parsed || i.programId !== PHOENIX_PROGRAM_ID) return null;
  const kind = i.type === "phoenix:deposit_funds" ? "deposit" : i.type === "phoenix:withdraw_funds" || i.type === "phoenix:withdraw_funds_with_fee" ? "withdraw" : null;
  if (!kind || i.info.owner !== wallet || !signs(i, wallet)) return null;
  return { index: i.index, kind, tokenAccount: i.info.tokenAccount ?? null, amount: amountOf(i) };
}

/** Instructions in execution order: each top-level instruction followed by the calls it made, as recorded. */
function executionOrder(decoded: DecodedTransaction): DecodedInstruction[] {
  const inner = new Map<number, DecodedInstruction[]>();
  for (const i of decoded.innerInstructions) if (i.parentIndex !== undefined) inner.set(i.parentIndex, [...(inner.get(i.parentIndex) ?? []), i]);
  return [...decoded.instructions].sort((a, b) => a.index - b.index).flatMap((i) => [i, ...(inner.get(i.index) ?? [])]);
}

const tokenOp = (i: DecodedInstruction) => (TOKEN_PROGRAMS.has(i.programId) ? i.type.slice(i.type.indexOf(":") + 1) : null);

/**
 * Replays every token-program instruction that touches `account`, in execution order, and returns the delegation left
 * on it when the transaction ends: null when none is left (consumed, revoked or the account closed), "unknown" when an
 * instruction on it cannot be read or does not add up. Needs the recorded inner calls (simulation or execution): from
 * the top-level instructions alone an approval is never consumed.
 */
export function delegationLeft(decoded: DecodedTransaction, account: string): { delegate: string; amount: bigint } | null | "unknown" {
  let left: { delegate: string; amount: bigint } | null = null;
  for (const i of executionOrder(decoded)) {
    const op = tokenOp(i);
    if (op === null) continue;
    const touches = Object.values(i.info).includes(account) || i.accounts.some((a) => a.address === account);
    if (!touches) continue;
    if (!i.parsed) return "unknown";
    const amount = i.info.amount !== null && i.info.amount !== undefined && /^\d+$/.test(i.info.amount) ? BigInt(i.info.amount) : null;
    if (op === "approve" || op === "approveChecked") {
      if (i.info.account !== account || !i.info.delegate || amount === null) return "unknown";
      left = amount === 0n ? null : { delegate: i.info.delegate, amount };
    } else if (op === "revoke" || op === "closeAccount") {
      if (i.info.account === account) left = null;
    } else if (op === "transfer" || op === "transferChecked" || op === "burn" || op === "burnChecked") {
      const from = op.startsWith("burn") ? i.info.account : i.info.source;
      const by = op.startsWith("burn") ? i.info.owner : i.info.authority;
      if (from !== account || !left || by !== left.delegate) continue; // credits, and debits by the owner, leave it as is
      if (amount === null || amount > left.amount) return "unknown";
      left = amount === left.amount ? null : { delegate: left.delegate, amount: left.amount - amount };
    } else if (!["initializeAccount", "initializeAccount2", "initializeAccount3", "initializeImmutableOwner", "mintTo", "mintToChecked"].includes(op)) {
      return "unknown";
    }
  }
  return left;
}

export interface ConsumedApproval {
  emberWithdraw: number;
  amountRaw: string;
}

/**
 * An approval of the wallet's PhUSD account to Ember's state account for exactly the amount a top-level Ember withdraw
 * signed by the wallet takes from that account, made before that withdraw (or by Ember inside it), with no delegation
 * left on the account when the transaction ends.
 */
export function phoenixConsumedApproval(decoded: DecodedTransaction, wallet: string, ap: TokenApproval): ConsumedApproval | null {
  const account = phoenixUsdAccountOf(wallet);
  if (!account || ap.unlimited || ap.owner !== wallet || ap.account !== account || ap.delegate !== PHOENIX_EMBER_STATE) return null;
  const withdraw = decoded.instructions
    .map((i) => emberCall(i, wallet, "withdraw"))
    .find((e) => e !== null && e.phoenixUsdAccount === account && e.amount !== null && e.amount.toString() === ap.amountRaw && (ap.cpi ? ap.instruction === e.index : ap.instruction < e.index));
  if (!withdraw) return null;
  if (decoded.innerInstructionsSource === "NONE" || delegationLeft(decoded, account) !== null) return null;
  return { emberWithdraw: withdraw.index, amountRaw: ap.amountRaw };
}

export interface TemporaryClose {
  opened: number;
  moves: number[];
  amountRaw: string;
}

/**
 * A top-level close of the wallet's PhUSD account whose rent goes to the transaction's fee payer, where that fee payer
 * opened the account earlier in the same transaction and Phoenix and Ember moved the same amount into and out of it
 * before the close (so it closes empty; a non-native account with a balance cannot be closed).
 */
export function phoenixTemporaryClose(decoded: DecodedTransaction, wallet: string, c: AccountClose): TemporaryClose | null {
  const account = phoenixUsdAccountOf(wallet);
  const payer = decoded.feePayer;
  if (!account || c.cpi || c.authority !== wallet || c.account !== account || c.destination !== payer || payer === wallet) return null;
  const before = decoded.instructions.filter((i) => i.parentIndex === undefined && i.index < c.instruction);
  const opened = before.find(
    (i) => (i.type === "ata:create" || i.type === "ata:createIdempotent") && addr(i, 0) === payer && addr(i, 1) === account && addr(i, 2) === wallet && addr(i, 3) === PHOENIX_USD_MINT && addr(i, 5) === TOKEN_PROGRAM_ID,
  );
  if (!opened) return null;
  let into = 0n;
  let out = 0n;
  const moves: number[] = [];
  for (const i of before) {
    const p = phoenixCollateral(i, wallet);
    const ed = emberCall(i, wallet, "deposit");
    const ew = emberCall(i, wallet, "withdraw");
    const step = p && p.tokenAccount === account ? { amount: p.amount, credit: p.kind === "withdraw" } : ed && ed.phoenixUsdAccount === account ? { amount: ed.amount, credit: true } : ew && ew.phoenixUsdAccount === account ? { amount: ew.amount, credit: false } : null;
    if (!step) continue;
    if (step.amount === null) return null;
    if (step.credit) into += step.amount;
    else out += step.amount;
    moves.push(i.index);
  }
  if (moves.length < 2 || into === 0n || into !== out) return null;
  return { opened: opened.index, moves, amountRaw: into.toString() };
}
