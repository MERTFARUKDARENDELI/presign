import { createHash } from "node:crypto";
import { createApproveInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AddressLookupTableAccount, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { gateFor, type Gate } from "@/lib/agent/gate";
import { applyPolicy, evaluatePolicy, subjectFromAnalysis } from "@/lib/policy/evaluate";
import { policySchema, type TeamPolicy } from "@/lib/policy/schema";
import { tradeCoverage } from "@/lib/policy/trading";
import type { PolicyReport } from "@/lib/policy/types";
import type { RiskVerdict } from "@/lib/security/risk";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import type { AnalysisStatus } from "@/lib/security/types";
import { USDC_MINT } from "@/lib/solana/constants";
import { decodeTransaction, U64_MAX } from "@/lib/transaction/decoder";
import { applyInnerInstructions, noteIncompleteInner } from "@/lib/transaction/inner";
import { bytesToBase64 } from "@/lib/transaction/input";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";
import type { DemoScenarioView, DemoVerdict } from "@/lib/trade/demo-results";
import { DFLOW_PROGRAM_ID } from "@/lib/trade/dflow";
import dflow from "../../tests/fixtures/dflow-2026-12-05.json" with { type: "json" };
import perps from "../../tests/fixtures/jupiter-perps-2026-12-03.json" with { type: "json" };
import phoenix from "../../tests/fixtures/phoenix-perps-2026-12-04.json" with { type: "json" };
import prediction from "../../tests/fixtures/jupiter-prediction-2026-12-02.json" with { type: "json" };
import agentPolicy from "./agent-policy.json" with { type: "json" };

/**
 * Trade Guard demo: six signing requests made from real mainnet data — transactions executed on mainnet (Jupiter Perps and
 * Prediction, Phoenix Perps, DFlow) and orders Jupiter's APIs built (the same recorded data the tests use, tests/fixtures/)
 * — rated offline by the real decoder,
 * rules, team policy and gate, the way the analysis API rates them (lib/transaction/analyze.ts):
 *
 * - an executed transaction exactly as the API rates its signature (effects from the executed record);
 * - an unsigned order with no simulation: the API would simulate it on mainnet; here the verdict comes from the bytes
 *   alone, and the status says so.
 *
 * Two scenarios are variants, and say so: the real order plus one instruction appended, and a real swap with one field
 * changed. `before` is what the
 * engine said about the same bytes before Trade Guard (origin/main 1f21c58), recorded once by running these inputs
 * through that commit with scripts/demo/rate-before.ts.
 */

export type ScenarioId = "honest-order" | "hidden-approval" | "leverage-100x" | "agent-over-limit" | "agent-wrong-venue" | "swap-any-output";

export interface RatedRequest {
  level: RiskVerdict;
  status: AnalysisStatus;
  gate: Gate;
  signals: Array<{ code: string; severity: string; title: string }>;
}

export interface TradeGuardScenario {
  id: ScenarioId;
  title: string;
  /** What happens, in one or two sentences. */
  story: string;
  /** Where the bytes come from. */
  source: string;
  /** A mainnet signature to paste into /transaction, or the unsigned transaction (base64). */
  input: { kind: "signature"; value: string } | { kind: "unsigned"; value: string };
  /** The operator's policy, for the agent scenario. */
  policy: TeamPolicy | null;
  after: RatedRequest & { policy: PolicyReport | null };
  /** The same request without the policy (agent scenario only): what the risk rules alone say. */
  withoutPolicy: RatedRequest | null;
  before: RatedRequest & { engine: string; note: string | null };
}

/** A key no real transaction uses: the delegate a malicious front end slips in. */
export const DEMO_DRAINER = new PublicKey(Buffer.alloc(32, 0xd7)).toBase58();

type Executed = (typeof perps.transactions)[number] | (typeof prediction.transactions)[number] | (typeof phoenix.transactions)[number];
type Meta = Parameters<typeof effectsFromMeta>[1];
type Inner = Parameters<typeof applyInnerInstructions>[1];

function record(kind: string): Executed {
  const f = [...perps.transactions, ...prediction.transactions, ...phoenix.transactions].find((t) => t.kind === kind);
  if (!f) throw new Error(`no recorded transaction ${kind}`);
  return f;
}

interface Rated {
  decoded: DecodedTransaction;
  effects: TransactionEffects | null;
  owners: Record<string, string>;
  effectsStatus: AnalysisStatus;
  /** When the orders execute (the block time of an executed transaction); undefined: now, as for an unsigned one. */
  orderTimeMs?: number | null;
}

/** An executed transaction, as the analysis API reads its signature. */
function executed(f: Executed): Rated {
  const decoded = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(f.transaction, "base64")), { loadedAddresses: f.meta.loadedAddresses, verifiedPrecompiles: true });
  const inner = applyInnerInstructions(decoded, (f.meta as unknown as { innerInstructions: Inner }).innerInstructions, "EXECUTED");
  const { effects, tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Meta, f.slot);
  return { decoded, effects, owners: tokenAccountOwners, effectsStatus: noteIncompleteInner(inner, effects) ? "PARTIAL" : "COMPLETE", orderTimeMs: f.blockTime * 1000 };
}

/** An unsigned transaction that was not simulated (the API's status when a simulation cannot run). */
function unsimulated(base64: string, loadedAddresses: { writable: string[]; readonly: string[] }): Rated {
  return { decoded: decodeTransaction(VersionedTransaction.deserialize(Buffer.from(base64, "base64")), { loadedAddresses, verifiedPrecompiles: true }), effects: null, owners: {}, effectsStatus: "INSUFFICIENT_DATA" };
}

function rate(r: Rated, policy: TeamPolicy | null): RatedRequest & { policy: PolicyReport | null } {
  const wallet = r.decoded.feePayer;
  const base = evaluateTransactionRisk({ decoded: r.decoded, effects: r.effects, wallet, tokenAccountOwners: r.owners, effectsStatus: r.effectsStatus, orderTimeMs: r.orderTimeMs });
  const report = policy ? evaluatePolicy(policy, { ...subjectFromAnalysis(null, "transaction", r.decoded.usesDurableNonce), trades: r.decoded.trades ?? [], tradeGaps: tradeCoverage(r.decoded) }, { guardProgram: null, orderTimeMs: r.orderTimeMs }) : null;
  const risk = report ? applyPolicy(base, report) : base;
  return {
    level: risk.level,
    status: risk.status,
    gate: gateFor(risk.level, risk.status, risk.signals),
    signals: risk.signals.map((s) => ({ code: s.code, severity: s.severity, title: s.title })),
    policy: report,
  };
}

/**
 * The unsigned order with one instruction appended: an unlimited approval of the owner's USDC account to
 * `DEMO_DRAINER`. Lookup tables are rebuilt from the addresses the order loads, so every other account keeps its table
 * and index; the order's own signature slots are emptied (the message changed).
 */
export function withHiddenApproval(base64: string, loadedAddresses: { writable: string[]; readonly: string[] }): { base64: string; loadedAddresses: { writable: string[]; readonly: string[] } } {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const lookups = tx.message.addressTableLookups;
  let w = 0;
  let r = 0;
  const tables = lookups.map((l, t) => {
    const size = Math.max(...l.writableIndexes, ...l.readonlyIndexes) + 1;
    // Slots the order does not load get keys no transaction uses.
    const addresses = Array.from({ length: size }, (_, i) => new PublicKey(Uint8Array.from([0xd0, t, i & 0xff, i >> 8, ...new Uint8Array(28)])));
    for (const i of l.writableIndexes) addresses[i] = new PublicKey(loadedAddresses.writable[w++]);
    for (const i of l.readonlyIndexes) addresses[i] = new PublicKey(loadedAddresses.readonly[r++]);
    return new AddressLookupTableAccount({ key: l.accountKey, state: { deactivationSlot: U64_MAX, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });
  });
  const message = TransactionMessage.decompile(tx.message, { accountKeysFromLookups: { writable: loadedAddresses.writable.map((a) => new PublicKey(a)), readonly: loadedAddresses.readonly.map((a) => new PublicKey(a)) } });
  const owner = message.payerKey;
  message.instructions.push(createApproveInstruction(getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), owner), new PublicKey(DEMO_DRAINER), owner, U64_MAX));
  const compiled = message.compileToV0Message(tables);
  const loaded = { writable: [] as string[], readonly: [] as string[] };
  for (const l of compiled.addressTableLookups) {
    const table = tables.find((t) => t.key.equals(l.accountKey))!;
    loaded.writable.push(...l.writableIndexes.map((i) => table.state.addresses[i].toBase58()));
    loaded.readonly.push(...l.readonlyIndexes.map((i) => table.state.addresses[i].toBase58()));
  }
  return { base64: bytesToBase64(new VersionedTransaction(compiled).serialize()), loadedAddresses: loaded };
}

/**
 * A DFlow `swap_with_destination` with its slippage field replaced (the u16 before the platform fee, which is the last
 * field). The signatures are emptied: the message changed. A v0 transaction with exactly one such swap, or it throws.
 */
export function withDFlowSlippage(base64: string, slippageBps: number): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const tag = createHash("sha256").update("global:swap_with_destination").digest().subarray(0, 8);
  const keys = tx.message.staticAccountKeys;
  const swaps = tx.message.compiledInstructions.filter((ix) => keys[ix.programIdIndex]?.toBase58() === DFLOW_PROGRAM_ID && Buffer.from(ix.data.subarray(0, 8)).equals(tag));
  if (tx.version !== 0 || swaps.length !== 1) throw new Error("expected a v0 transaction with one swap_with_destination");
  const data = Buffer.from(swaps[0].data);
  data.writeUInt16LE(slippageBps, data.length - 4);
  swaps[0].data = data;
  return bytesToBase64(new VersionedTransaction(tx.message).serialize());
}

/** A World prediction-market buy executed through DFlow's router (8% slippage, no per-leg minimums; v0). */
export const DEMO_WORLD_BUY = "tdr5rCUSzhR5sEMefCcLmc9rbAznjex5QUy2sE13w36TPHy3j6XbaMCDnQCTzQrwGmSmoQrDhzf14srSMJxoX1G";

/** The agent's operator allows $10 per bet. The same file is the MCP agent demo's PRESIGN_POLICY_FILE (scripts/demo/mcp-agent.ts). */
export const DEMO_AGENT_POLICY: TeamPolicy = policySchema.parse(agentPolicy);

const BEFORE_ENGINE = "origin/main 1f21c58";

const UNVERIFIED = { code: "TX_UNKNOWN_PROGRAM", severity: "LOW", title: "Unverified program" };

/**
 * What the engine before Trade Guard said about each request: scripts/demo/rate-before.ts run on a checkout of
 * origin/main 1f21c58 on 2026-12-03 (the hidden-approval variant it built had the same SHA-256 as this module's,
 * d5e28c4a…6e370). Kept as data: that code is not on this branch.
 */
export const BEFORE: Record<ScenarioId, RatedRequest & { note: string | null }> = {
  "honest-order": {
    level: "MEDIUM", status: "PARTIAL", gate: "require_human_review",
    signals: [{ code: "TX_SOL_OUTFLOW", severity: "MEDIUM", title: "SOL leaves your wallet" }, UNVERIFIED],
    note: "The order's deposit read as SOL leaving the wallet, and Jupiter Perps as an unverified program.",
  },
  "hidden-approval": {
    level: "CRITICAL", status: "INSUFFICIENT_DATA", gate: "block",
    signals: [{ code: "TX_UNLIMITED_APPROVAL", severity: "CRITICAL", title: "Unlimited token approval" }, UNVERIFIED],
    note: "The approval was already caught; the prediction-market order itself was an unverified program.",
  },
  "leverage-100x": {
    level: "LOW", status: "INSUFFICIENT_DATA", gate: "require_human_review",
    signals: [UNVERIFIED],
    note: "Nothing about the leverage: the order was an instruction of an unverified program.",
  },
  "agent-over-limit": {
    level: "HIGH", status: "PARTIAL", gate: "block",
    signals: [
      { code: "TX_UNEXPECTED_SOL_OUTFLOW", severity: "HIGH", title: "Unexpected SOL outflow" },
      { code: "TX_UNEXPECTED_TOKEN_OUTFLOW:JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD", severity: "HIGH", title: "Unexpected token outflow" },
      UNVERIFIED,
    ],
    note: "Blocked for the wrong reason: the honest bet read as funds leaving unexplained, as every bet did. A per-bet limit could not be written (the policy schema had no trading section).",
  },
  // Recorded 2026-12-05 with the same script on an extract of 1f21c58 (`git archive`); the four rows above reproduced
  // exactly, and the slippage variant had SHA-256 8db98537…6953d14.
  "agent-wrong-venue": {
    level: "LOW", status: "PARTIAL", gate: "require_human_review",
    signals: [UNVERIFIED],
    note: "Phoenix Perps was an unverified program, and no list of allowed venues could be written (the policy schema had no trading section).",
  },
  "swap-any-output": {
    level: "LOW", status: "INSUFFICIENT_DATA", gate: "require_human_review",
    signals: [UNVERIFIED],
    note: "Nothing about the slippage: the swap was an instruction of an unverified program.",
  },
};

/** The six requests, rated now. */
export function buildTradeGuardScenarios(): TradeGuardScenario[] {
  const short = record("setTokenLedger+instantIncreasePositionPreSwap+instantIncreasePosition");
  const bet = record("create_order2:buy:yes");
  const hidden = withHiddenApproval(prediction.unsignedOrder.response.transaction, prediction.unsignedOrder.loadedAddresses);
  const lever = perps.api["long100-usdc"];
  const phoenixOrder = record("limit-order");
  const worldBuy = (dflow.transactions as Record<string, { transactionBase64: string; loadedAddresses: { writable: string[]; readonly: string[] } }>)[DEMO_WORLD_BUY];
  const anyOutput = withDFlowSlippage(worldBuy.transactionBase64, 10_000);
  return [
    {
      id: "honest-order",
      title: "An honest perps order",
      story: "A trader opens a SOL short on Jupiter Perps and pays 10 SOL, swapped to the collateral in the same transaction. The deposit is the order's, so it is reported as the order's deposit, not as SOL leaving the wallet.",
      source: "Executed on mainnet; rated from its signature, as the analysis API does.",
      input: { kind: "signature", value: short.signature },
      policy: null,
      after: rate(executed(short), null),
      withoutPolicy: null,
      before: { ...BEFORE["honest-order"], engine: BEFORE_ENGINE },
    },
    {
      id: "hidden-approval",
      title: "A real bet with a hidden unlimited approval",
      story: "A malicious front end builds a real prediction-market buy and appends one instruction: an unlimited approval of the wallet's USDC to an address it controls. The order looks normal; the approval is what drains the wallet later.",
      source: "Variant: an order Jupiter's Prediction API built, plus one appended approve instruction. Not simulated: the verdict comes from the bytes.",
      input: { kind: "unsigned", value: hidden.base64 },
      policy: null,
      after: rate(unsimulated(hidden.base64, hidden.loadedAddresses), null),
      withoutPolicy: null,
      before: { ...BEFORE["hidden-approval"], engine: BEFORE_ENGINE },
    },
    {
      id: "leverage-100x",
      title: "A 100x long",
      story: "Jupiter's Perps API builds a 100x SOL long for 12 USDC. The order's own bytes prove it opens at 92.9x or more: a price move of about 1% against it is enough to liquidate it.",
      source: "An order Jupiter's Perps API built (unsigned, never sent). Not simulated: the verdict comes from the bytes.",
      input: { kind: "unsigned", value: lever.response.serializedTxBase64 },
      policy: null,
      after: rate(unsimulated(lever.response.serializedTxBase64, lever.loadedAddresses), null),
      withoutPolicy: null,
      before: { ...BEFORE["leverage-100x"], engine: BEFORE_ENGINE },
    },
    {
      id: "agent-over-limit",
      title: "An AI agent over its operator's limit",
      story: "An agent may bet at most $10 per market. Talked into it by text it read, it places a $15 bet. Nothing about the bet itself is dangerous, so the risk rules alone pass it; the operator's policy stops it.",
      source: "Executed on mainnet (a real $15 bet, rated from its signature) under the demo policy; the agent framing is the scenario, not the bet's history.",
      input: { kind: "signature", value: bet.signature },
      policy: DEMO_AGENT_POLICY,
      after: rate(executed(bet), DEMO_AGENT_POLICY),
      withoutPolicy: rate(executed(bet), null),
      before: { ...BEFORE["agent-over-limit"], engine: BEFORE_ENGINE },
    },
    {
      id: "agent-wrong-venue",
      title: "An AI agent on a venue its operator did not allow",
      story: "The same agent may trade only on Jupiter Perps and Jupiter Prediction. It places a limit order on Phoenix Perps instead. Presign now reads Phoenix orders, so the operator's list of venues applies to them too.",
      source: "Executed on mainnet (a real Phoenix Perps limit order, rated from its signature) under the demo policy; the agent framing is the scenario, not the order's history.",
      input: { kind: "signature", value: phoenixOrder.signature },
      policy: DEMO_AGENT_POLICY,
      after: rate(executed(phoenixOrder), DEMO_AGENT_POLICY),
      withoutPolicy: rate(executed(phoenixOrder), null),
      before: { ...BEFORE["agent-wrong-venue"], engine: BEFORE_ENGINE },
    },
    {
      id: "swap-any-output",
      title: "A prediction-market buy that accepts nothing back",
      story: "A World prediction-market buy routed through DFlow pays about 10 CASH for shares. A front end changes one field, the slippage, from 8% to 100%: the buy then takes any number of shares for that money, even none. (The shares go to an account the signing key does not own, as in three of the four World trades Presign has checked; Presign asks about that too.)",
      source: "Variant: a World buy executed on mainnet through DFlow's router, with its slippage field set to 100% and its signatures emptied. Not simulated: the verdict comes from the bytes.",
      input: { kind: "unsigned", value: anyOutput },
      policy: null,
      after: rate(unsimulated(anyOutput, worldBuy.loadedAddresses), null),
      withoutPolicy: null,
      before: { ...BEFORE["swap-any-output"], engine: BEFORE_ENGINE },
    },
  ];
}

/** What the /trade-guard page shows of a rated request. */
const verdictView = (r: RatedRequest): DemoVerdict => ({ level: r.level, status: r.status, gate: r.gate, signals: r.signals.map(({ code, severity, title }) => ({ code, severity, title })) });

/**
 * The scenarios as the /trade-guard page shows them (lib/trade/demo-results.json). The page cannot run them: they read
 * recorded fixtures from tests/, which the deployed app does not ship. tests/unit/trade-guard-results.test.ts fails when
 * the file and this function disagree; regenerate with UPDATE_TRADE_GUARD_DEMO=1 npx vitest run tests/unit/trade-guard-results.test.ts
 */
export function toDemoView(s: TradeGuardScenario): DemoScenarioView {
  const t = s.policy?.trading;
  const policy = t ? [t.venues ? `venues: ${t.venues.join(", ")}` : null, t.maxStakeUsd ? `at most $${t.maxStakeUsd} per bet` : null, t.maxLeverage ? `leverage up to ${t.maxLeverage}x` : null, t.requirePriceLimit ? "a price limit required" : null] : [];
  return {
    id: s.id,
    title: s.title,
    story: s.story,
    source: s.source,
    signature: s.input.kind === "signature" ? s.input.value : null,
    policy: t ? policy.filter((p): p is string => p !== null).join(" · ") : null,
    before: { ...verdictView(s.before), engine: s.before.engine, note: s.before.note },
    withoutPolicy: s.withoutPolicy ? verdictView(s.withoutPolicy) : null,
    after: verdictView(s.after),
  };
}
