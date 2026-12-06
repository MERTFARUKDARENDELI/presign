import { DFLOW_PROGRAM_ID } from "@/lib/trade/dflow";
import type { DFlowSwap } from "@/lib/trade/types";
import type { DecodedTransaction, TokenTransfer } from "@/lib/transaction/types";

/**
 * A World prediction-market trade through DFlow's order router spends the wallet's input token inside the router call
 * (tests/fixtures/dflow-world-executed-2026-12-05.json): CASH for a buy, the shares for a sale, in the exact amount
 * the call's WorldPredictionMarketSwap action states. DFlow's router keeps trust "unknown" (it is not a verified build,
 * lib/solana/constants.ts), so the general rule reads that outflow as unexplained (TX_UNEXPECTED_TOKEN_OUTFLOW, HIGH)
 * even when the decoded request and the observed effect agree to the unit.
 *
 * This recognizes that one case and nothing around it. The token leaving is then rated like a visible transfer
 * (DFLOW_WORLD_ORDER_INPUT, MEDIUM: the amount and where the trade pays out are the signer's to check), the router stays
 * unverified (TRADE_VENUE_UNVERIFIED still stops automated signers) and every other rule still applies. Anything short
 * of the exact pattern returns null and the HIGH stands: another program or an inner call, a call Presign did not
 * read itself, a wallet that does not sign it, a route with any other swap leg, more than one swap, a second token
 * leaving, a transfer from an account that is not the wallet's of this token, a transfer made by any other
 * instruction, or a total that differs from the stated amount by a single unit.
 */

/** Actions a route may carry besides its one World leg: bookkeeping that neither swaps nor moves the wallet's tokens. */
const BOOKKEEPING_ACTIONS: ReadonlySet<string> = new Set(["RecordId", "IncludeAccount", "InitAtaIdempotent"]);
const WORLD_ACTION = "WorldPredictionMarketSwap";

export interface WorldOrderInput {
  swap: DFlowSwap;
  /** The wallet's transfers of the token, all made inside the router call. */
  transfers: TokenTransfer[];
  amountRaw: bigint;
}

export function dflowWorldOrderInput(args: {
  decoded: DecodedTransaction;
  wallet: string;
  mint: string;
  /** What the wallet loses of `mint` over the whole transaction (positive). */
  outflowRaw: bigint;
  /** Every transfer with the wallet's authority made by a program call that may move `mint` (mint matches or is not given). */
  cpiTransfers: TokenTransfer[];
  /** Whether `account` is a token account of `mint` that the wallet owns, per the observed effects. */
  walletAccountOf: (account: string, mint: string) => boolean;
  /** How many tokens leave the wallet over the whole transaction. */
  tokensLeaving: number;
}): WorldOrderInput | null {
  const { decoded, wallet, mint, outflowRaw, cpiTransfers, walletAccountOf, tokensLeaving } = args;
  if (tokensLeaving !== 1 || outflowRaw <= 0n) return null;

  const swaps = (decoded.trades ?? []).filter((t): t is DFlowSwap => t.kind === "dflow-swap");
  if (swaps.length !== 1) return null;
  const swap = swaps[0];
  if (swap.cpi || swap.owner !== wallet || swap.prediction?.market !== "world") return null;
  if (swap.actions.filter((a) => a === WORLD_ACTION).length !== 1 || !swap.actions.every((a) => a === WORLD_ACTION || BOOKKEEPING_ACTIONS.has(a))) return null;
  if (!/^\d+$/.test(swap.prediction.amountInRaw)) return null;
  const amountRaw = BigInt(swap.prediction.amountInRaw);

  const ix = decoded.instructions.find((i) => i.index === swap.instruction);
  if (!ix || ix.programId !== DFLOW_PROGRAM_ID || ix.parentIndex !== undefined || !ix.parsed || ix.info._decodedBy === "on-chain Anchor IDL") return null;
  if (!ix.accounts.some((a) => a.address === wallet && a.signer)) return null;

  if (cpiTransfers.length === 0) return null;
  if (!cpiTransfers.every((t) => t.cpi && t.instruction === swap.instruction && t.authority === wallet && walletAccountOf(t.source, mint) && /^\d+$/.test(t.amountRaw))) return null;
  const moved = cpiTransfers.reduce((sum, t) => sum + BigInt(t.amountRaw), 0n);
  if (moved !== amountRaw || outflowRaw !== amountRaw) return null;
  return { swap, transfers: cpiTransfers, amountRaw };
}
