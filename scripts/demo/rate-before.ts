/**
 * Rates the Trade Guard demo requests (scripts/demo/trade-guard-scenarios.ts) with the engine of whatever checkout runs it, with
 * no team policy, and prints JSON. It recorded `BEFORE` in scripts/demo/trade-guard-scenarios.ts on origin/main 1f21c58, the commit
 * before Trade Guard:
 *
 *   git worktree add --detach .claude/worktrees/before 1f21c58   (or extract `git archive 1f21c58` into a folder)
 *   copy tests/fixtures/jupiter-perps-2026-12-03.json, tests/fixtures/jupiter-prediction-2026-12-02.json,
 *     tests/fixtures/phoenix-perps-2026-12-04.json, tests/fixtures/dflow-2026-12-05.json and this file
 *     into the same paths there, then, from that folder:
 *   node --no-warnings --experimental-transform-types --import ./scripts/devnet/register.mjs scripts/demo/rate-before.ts
 *
 * Self-contained on purpose: it imports only modules both commits have, and repeats the two variants of
 * scripts/demo/trade-guard-scenarios.ts (hidden approval, DFlow slippage). `variantSha256` and `slippageVariantSha256` let
 * you check both built the same bytes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createApproveInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AddressLookupTableAccount, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { gateFor } from "@/lib/agent/gate";
import { policySchema } from "@/lib/policy/schema";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import type { AnalysisStatus } from "@/lib/security/types";
import { decodeTransaction, U64_MAX } from "@/lib/transaction/decoder";
import { applyInnerInstructions, noteIncompleteInner } from "@/lib/transaction/inner";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import type { DecodedTransaction, TransactionEffects } from "@/lib/transaction/types";

type Loaded = { writable: string[]; readonly: string[] };
interface Recorded { kind: string; signature: string; slot: number; transaction: string; meta: { loadedAddresses: Loaded } }

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DRAINER = new PublicKey(Buffer.alloc(32, 0xd7));
const perps = JSON.parse(readFileSync("tests/fixtures/jupiter-perps-2026-12-03.json", "utf8"));
const prediction = JSON.parse(readFileSync("tests/fixtures/jupiter-prediction-2026-12-02.json", "utf8"));
const recorded = (kind: string): Recorded => [...perps.transactions, ...prediction.transactions].find((t: Recorded) => t.kind === kind);

function withHiddenApproval(base64: string, loadedAddresses: Loaded): { bytes: Uint8Array; loadedAddresses: Loaded } {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  let w = 0;
  let r = 0;
  const tables = tx.message.addressTableLookups.map((l, t) => {
    const size = Math.max(...l.writableIndexes, ...l.readonlyIndexes) + 1;
    const addresses = Array.from({ length: size }, (_, i) => new PublicKey(Uint8Array.from([0xd0, t, i & 0xff, i >> 8, ...new Uint8Array(28)])));
    for (const i of l.writableIndexes) addresses[i] = new PublicKey(loadedAddresses.writable[w++]);
    for (const i of l.readonlyIndexes) addresses[i] = new PublicKey(loadedAddresses.readonly[r++]);
    return new AddressLookupTableAccount({ key: l.accountKey, state: { deactivationSlot: U64_MAX, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });
  });
  const message = TransactionMessage.decompile(tx.message, { accountKeysFromLookups: { writable: loadedAddresses.writable.map((a) => new PublicKey(a)), readonly: loadedAddresses.readonly.map((a) => new PublicKey(a)) } });
  message.instructions.push(createApproveInstruction(getAssociatedTokenAddressSync(new PublicKey(USDC), message.payerKey), DRAINER, message.payerKey, U64_MAX));
  const compiled = message.compileToV0Message(tables);
  const loaded: Loaded = { writable: [], readonly: [] };
  for (const l of compiled.addressTableLookups) {
    const table = tables.find((t) => t.key.equals(l.accountKey))!;
    loaded.writable.push(...l.writableIndexes.map((i) => table.state.addresses[i].toBase58()));
    loaded.readonly.push(...l.readonlyIndexes.map((i) => table.state.addresses[i].toBase58()));
  }
  return { bytes: new VersionedTransaction(compiled).serialize(), loadedAddresses: loaded };
}

function rate(decoded: DecodedTransaction, effects: TransactionEffects | null, owners: Record<string, string>, effectsStatus: AnalysisStatus) {
  const risk = evaluateTransactionRisk({ decoded, effects, wallet: decoded.feePayer, tokenAccountOwners: owners, effectsStatus });
  return { level: risk.level, status: risk.status, gate: gateFor(risk.level, risk.status, risk.signals), signals: risk.signals.map((s) => ({ code: s.code, severity: s.severity, title: s.title })) };
}

function executed(f: Recorded) {
  const decoded = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(f.transaction, "base64")), { loadedAddresses: f.meta.loadedAddresses });
  const inner = applyInnerInstructions(decoded, (f.meta as unknown as { innerInstructions: Parameters<typeof applyInnerInstructions>[1] }).innerInstructions, "EXECUTED");
  const { effects, tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Parameters<typeof effectsFromMeta>[1], f.slot);
  return rate(decoded, effects, tokenAccountOwners, noteIncompleteInner(inner, effects) ? "PARTIAL" : "COMPLETE");
}

const unsimulated = (bytes: Uint8Array, loadedAddresses: Loaded) => rate(decodeTransaction(VersionedTransaction.deserialize(bytes), { loadedAddresses }), null, {}, "INSUFFICIENT_DATA");

const phoenix = JSON.parse(readFileSync("tests/fixtures/phoenix-perps-2026-12-04.json", "utf8"));
const dflow = JSON.parse(readFileSync("tests/fixtures/dflow-2026-12-05.json", "utf8"));

/** DFlow's swap_with_destination with its slippage field (the u16 before the platform fee, the last field) replaced. */
function withDFlowSlippage(base64: string, slippageBps: number): Uint8Array {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const tag = createHash("sha256").update("global:swap_with_destination").digest().subarray(0, 8);
  const keys = tx.message.staticAccountKeys;
  const swaps = tx.message.compiledInstructions.filter((ix) => keys[ix.programIdIndex]?.toBase58() === "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH" && Buffer.from(ix.data.subarray(0, 8)).equals(tag));
  if (tx.version !== 0 || swaps.length !== 1) throw new Error("expected a v0 transaction with one swap_with_destination");
  const data = Buffer.from(swaps[0].data);
  data.writeUInt16LE(slippageBps, data.length - 4);
  swaps[0].data = data;
  return new VersionedTransaction(tx.message).serialize();
}

const worldBuy = dflow.transactions["tdr5rCUSzhR5sEMefCcLmc9rbAznjex5QUy2sE13w36TPHy3j6XbaMCDnQCTzQrwGmSmoQrDhzf14srSMJxoX1G"];
const anyOutput = withDFlowSlippage(worldBuy.transactionBase64, 10_000);
const hidden = withHiddenApproval(prediction.unsignedOrder.response.transaction, prediction.unsignedOrder.loadedAddresses);
const lever = perps.api["long100-usdc"];
const agentPolicy = { version: 1, name: "Trading agent", trading: { venues: ["jupiter-perps", "jupiter-prediction"], maxStakeUsd: "10", maxLeverage: 5, requirePriceLimit: true } };

console.log(
  JSON.stringify(
    {
      "honest-order": executed(recorded("setTokenLedger+instantIncreasePositionPreSwap+instantIncreasePosition")),
      "hidden-approval": unsimulated(hidden.bytes, hidden.loadedAddresses),
      "leverage-100x": unsimulated(Buffer.from(lever.response.serializedTxBase64, "base64"), lever.loadedAddresses),
      "agent-over-limit": executed(recorded("create_order2:buy:yes")),
      "agent-wrong-venue": executed(phoenix.transactions.find((t: Recorded) => t.kind === "limit-order")),
      "swap-any-output": unsimulated(anyOutput, worldBuy.loadedAddresses),
      agentPolicyAccepted: policySchema.safeParse(agentPolicy).success,
      variantSha256: createHash("sha256").update(hidden.bytes).digest("hex"),
      slippageVariantSha256: createHash("sha256").update(anyOutput).digest("hex"),
    },
    null,
    2,
  ),
);
