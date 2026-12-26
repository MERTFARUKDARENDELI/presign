import { ZodError } from "zod";
import { isAppError } from "@/lib/api/errors";
import { toJson } from "@/lib/api/response";
import { withPolicy } from "@/lib/policy/schema";
import { type Cluster, GENESIS_HASH } from "@/lib/solana/cluster";
import { resetRpcCircuits, rpcCall } from "@/lib/solana/client";
import { analyzeTransaction } from "@/lib/transaction/analyze";
import type { TransactionAnalysis } from "@/lib/transaction/types";
import { transactionInputSchema } from "@/lib/validation/schemas";
import { setRpc } from "./rpc-config";

/**
 * Private mode (plan 2.1): the analysis of POST /api/transaction/analyze, run in the browser. It is the same code, not a
 * second engine: scripts/build-private-engine.mjs bundles analyzeTransaction() with everything it calls and swaps only
 * what a browser cannot have (the settings, the log, node:zlib, node:crypto). RugCheck and OtterSec are switched off in
 * that build, so the one host this code talks to is the RPC endpoint passed to connect().
 */

export type ConnectResult = { ok: true; cluster: Cluster } | { ok: false; reason: "NO_ANSWER" | "UNKNOWN_CLUSTER" };
export type AnalyzeResult = { ok: true; analysis: TransactionAnalysis } | { ok: false; message: string };

/** Uses `url` for every later call, after asking it which cluster it serves. Sends nothing about a transaction. */
export async function connect(url: string): Promise<ConnectResult> {
  resetRpcCircuits(); // a corrected address must not pay for the wrong one before it
  setRpc(url, "mainnet-beta");
  let genesis: string;
  try {
    genesis = (await rpcCall<string>("getGenesisHash", [], { retries: 1 })).result;
  } catch {
    return { ok: false, reason: "NO_ANSWER" };
  }
  const cluster = (Object.keys(GENESIS_HASH) as Cluster[]).find((c) => GENESIS_HASH[c] === genesis);
  if (!cluster) return { ok: false, reason: "UNKNOWN_CLUSTER" };
  setRpc(url, cluster);
  return { ok: true, cluster };
}

/** The same checks on the input, and the same answer, as the API. */
export async function analyze(request: { input: string; walletAddress?: string; policy?: unknown }): Promise<AnalyzeResult> {
  try {
    const body = transactionInputSchema.extend(withPolicy).parse(request);
    return { ok: true, analysis: JSON.parse(toJson(await analyzeTransaction(body.input, body.walletAddress, body.policy ?? null))) as TransactionAnalysis };
  } catch (error) {
    if (error instanceof ZodError) return { ok: false, message: error.issues[0]?.message ?? "The input is not valid." };
    return { ok: false, message: isAppError(error) ? error.message : "The analysis failed." };
  }
}
