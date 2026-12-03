import "server-only";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { gateFor } from "@/lib/agent/gate";
import { enrichWithAnchorIdl } from "@/lib/anchor/source";
import { buildSignerBrief } from "@/lib/multisig/brief";
import { AppError, isAppError } from "@/lib/api/errors";
import { analyzeMultisig } from "@/lib/multisig/analyze";
import { logger } from "@/lib/api/logger";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import type { AnalysisStatus } from "@/lib/security/types";
import { getCluster } from "@/lib/solana/config";
import { guardProgramId } from "@/lib/guard/constants";
import { applyPolicy, evaluatePolicy, subjectFromAnalysis } from "@/lib/policy/evaluate";
import { tradeCoverage } from "@/lib/policy/trading";
import type { TeamPolicy } from "@/lib/policy/schema";
import { messageHashOfTx } from "@/lib/wallet/signing";
import { mergeRisk } from "@/lib/presign/context-rules";
import { addDovesPrices } from "@/lib/trade/doves-price";
import { receivedTokenSignals } from "@/lib/presign/received-tokens";
import { recipientHistorySignals } from "@/lib/presign/recipient-history";
import { decodeTransaction } from "./decoder";
import { applyInnerInstructions, noteIncompleteInner } from "./inner";
import { parseTransactionInput } from "./input";
import { effectsFromMeta, fetchExecutedTransaction, resolveLookupTables, simulateTransaction } from "./simulate";
import type { DecodedTransaction, TransactionAnalysis, TransactionEffects } from "./types";

function fillTransferMints(decoded: DecodedTransaction, mints: Record<string, { mint: string; decimals: number }>) {
  for (const t of decoded.tokenTransfers) {
    if (t.mint === null && mints[t.source]) {
      t.mint = mints[t.source].mint;
      t.decimals = mints[t.source].decimals;
    }
  }
}

/**
 * Full pipeline: input → decode → simulate (or load executed result) →
 * deterministic risk. Simulation failure to RUN yields INSUFFICIENT_DATA,
 * never SAFE.
 */
export async function analyzeTransaction(rawInput: string, walletAddress?: string, policy: TeamPolicy | null = null): Promise<TransactionAnalysis> {
  const parsed = parseTransactionInput(rawInput);
  if (parsed.kind === "invalid") throw new AppError("INVALID_TRANSACTION", parsed.reason);

  let tx: VersionedTransaction;
  let decoded: DecodedTransaction;
  let effects: TransactionEffects | null = null;
  let effectsStatus: AnalysisStatus = "COMPLETE";
  let owners: Record<string, string> = {};
  let signature: string | null = null;
  let messageHash: string | null = null;
  // When the orders execute, for judging their price limits against signed oracle prices: the block time of an
  // executed transaction (null when the node does not have it); left undefined, the rules use now.
  let orderTimeMs: number | null | undefined;

  if (parsed.kind === "signature") {
    signature = parsed.signature;
    const executed = await fetchExecutedTransaction(parsed.signature);
    tx = VersionedTransaction.deserialize(executed.bytes);
    orderTimeMs = executed.blockTime === null ? null : executed.blockTime * 1000;
    decoded = decodeTransaction(tx, { loadedAddresses: executed.meta.loadedAddresses, verifiedPrecompiles: true });
    const inner = applyInnerInstructions(decoded, executed.meta.innerInstructions, "EXECUTED");
    const keys = decoded.accounts.map((a) => a.address ?? "");
    const fromMeta = effectsFromMeta(keys, executed.meta, executed.slot);
    effects = fromMeta.effects;
    owners = fromMeta.tokenAccountOwners;
    if (noteIncompleteInner(inner, effects)) effectsStatus = "PARTIAL";
  } else {
    tx = parsed.transaction;
    messageHash = await messageHashOfTx(parsed.bytes);
    const lookups = await resolveLookupTables(tx);
    decoded = decodeTransaction(tx, { ...(lookups ? { loadedAddresses: lookups } : {}), verifiedPrecompiles: true });
    try {
      const sim = await simulateTransaction(tx, decoded, walletAddress ? [walletAddress] : [], parsed.bytes);
      effects = sim.effects;
      owners = sim.tokenAccountOwners;
      effectsStatus = sim.effectsStatus;
      if (noteIncompleteInner(applyInnerInstructions(decoded, sim.innerInstructions, "SIMULATION"), effects)) effectsStatus = "PARTIAL";
      fillTransferMints(decoded, sim.tokenAccountMints);
    } catch (error) {
      if (!isAppError(error) || error.code !== "SIMULATION_FAILED") throw error;
      effectsStatus = "INSUFFICIENT_DATA";
    }
    // A market order with no price signed by Pyth in the transaction is judged against Jupiter's own oracle price,
    // read now. Not for a durable-nonce transaction: it can execute at any later time, at another price.
    if (!decoded.usesDurableNonce) await addDovesPrices(decoded, (b) => new PublicKey(b).toBase58());
  }

  // Name undecoded calls from their programs' on-chain IDLs, then load what any multisig action authorizes.
  const anchorIdl = await enrichWithAnchorIdl(decoded);
  const perspectiveWallet = walletAddress ?? decoded.feePayer;
  const multisig = await analyzeMultisig(tx, decoded, perspectiveWallet, { history: parsed.kind !== "signature" });

  // One order time for the rules, the policy and the order summary: the block time when executed, now for a
  // transaction about to be signed, unknown (null) with a durable nonce.
  const orderTime = orderTimeMs !== undefined ? orderTimeMs : decoded.usesDurableNonce ? null : Date.now();
  const subject = { ...subjectFromAnalysis(multisig, "transaction", decoded.usesDurableNonce), trades: decoded.trades ?? [], tradeGaps: tradeCoverage(decoded) };
  const report = policy ? evaluatePolicy(policy, subject, { guardProgram: guardProgramId(), orderTimeMs: orderTime }) : null;
  const rules = evaluateTransactionRisk({ decoded, effects, wallet: perspectiveWallet, tokenAccountOwners: owners, effectsStatus, multisig, orderTimeMs: orderTime });
  // Context checks that need only the transaction — tokens the wallet would receive, recipients whose only contact
  // was dust — run here, so the machine gate of this API, MCP, the AI tools and the pre-sign review agree on the same
  // bytes (audit 2026-10-18, API-001). An executed transaction has nothing left to sign.
  const base = parsed.kind === "signature" ? rules : mergeRisk(rules, await Promise.all([receivedTokenSignals({ effects }, perspectiveWallet), recipientHistorySignals({ decoded, effects }, perspectiveWallet)]));
  const risk = report ? applyPolicy(base, report) : base;

  logger.info("tx.analyzed", { kind: parsed.kind, risk: risk.level, status: risk.status, instructions: decoded.instructions.length, multisig: multisig !== null });

  const brief = buildSignerBrief({ mode: parsed.kind === "signature" ? "executed" : "presign", multisig, usesDurableNonce: decoded.usesDurableNonce, messageHash });
  return {
    inputKind: parsed.kind,
    signature,
    messageHash,
    cluster: getCluster(),
    perspectiveWallet,
    perspectiveSource: walletAddress ? "provided" : "fee-payer",
    decoded,
    effects,
    effectsStatus,
    risk,
    multisig,
    anchorIdl,
    brief,
    gate: gateFor(risk.level, risk.status, risk.signals),
    policy: report,
    orderTimeMs: orderTime,
    demo: false,
  };
}
