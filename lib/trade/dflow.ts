import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { formatRawAmount } from "@/lib/token/amount";
// The import attribute lets plain Node load this module too (npm run demo:trade-guard, scripts/demo/rate-before.ts).
import pinned from "./dflow-idl.json" with { type: "json" };
import { ANCHOR_EVENT_TAG } from "./jupiter-perps";
import type { DFlowSwap } from "./types";

/**
 * DFlow's order router (DF1ow…, Anchor program `swap_orchestrator`): the program behind DFlow's Trading API, and the one
 * World's prediction-market bets go through (WorldPredictionMarketSwap). Kalshi orders (OpenPredictionsOrder) are
 * listed in the same IDL.
 *
 * Layouts come from the program's on-chain Anchor IDL, read 2026-12-05 and pinned in dflow-idl.json (every
 * instruction, and every type the swap parameters reach; `source.idlSha256` is the hash of the whole IDL as read). A
 * swap's parameters start with a list of actions, each its own Borsh enum variant, and the amounts that bound the
 * swap (quoted output, slippage, platform fee) come after that list: so every action must be read, or none of the
 * swap is. Anything this walker cannot read exactly (a variant the pinned IDL does not list, a list longer than the
 * bounds below, a short buffer) leaves the instruction named but `parsed: false`, never partly guessed.
 */

export const DFLOW_PROGRAM_ID = "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH";
/** World's own prediction-market program, which DFlow's World trades call. Presign does not decode it. */
export const WORLD_PREDICTION_PROGRAM_ID = "prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM";

let eventAuthority: string | null = null;
/** DFlow's event authority, PDA of ["__event_authority"] (Anchor's emit_cpi! convention). */
export function dflowEventAuthority(): string {
  eventAuthority ??= PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], new PublicKey(DFLOW_PROGRAM_ID))[0].toBase58();
  return eventAuthority;
}

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/**
 * Tokens whose decimals Presign states for DFlow amounts. CASH is the token World's bets paid in, in every World bet
 * in tests/fixtures/dflow-2026-12-05.json (6 decimals there). Any other mint is shown in raw units.
 */
export const DFLOW_KNOWN_MINTS: Readonly<Record<string, { symbol: string; decimals: number }>> = {
  CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH: { symbol: "CASH", decimals: 6 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", decimals: 6 },
  [WSOL_MINT]: { symbol: "SOL", decimals: 9 },
};

/** Bounds on what one instruction may contain; the swaps in the fixture use at most 8 actions. */
export const DFLOW_LIMITS = { maxActions: 64, maxVec: 64, maxDepth: 8 } as const;

type IdlType = string | { vec: IdlType } | { option: IdlType } | { array: [IdlType, number] } | { defined: { name: string } };
interface IdlField {
  name: string;
  type: IdlType;
}
type IdlFields = Array<IdlField | IdlType>;
type IdlTypeDef = { kind: "struct"; fields?: IdlFields } | { kind: "enum"; variants: Array<{ name: string; fields?: IdlFields }> };
interface IdlInstruction {
  name: string;
  discriminator: number[];
  accounts: string[];
  args: IdlField[];
}

const TYPES = new Map((pinned.types as unknown as Array<{ name: string; type: IdlTypeDef }>).map((t) => [t.name, t.type]));
const INSTRUCTIONS = new Map((pinned.instructions as unknown as IdlInstruction[]).map((ix) => [Buffer.from(ix.discriminator).toString("hex"), ix]));
const SWAPS = new Set(["swap", "swap2", "swap_with_destination", "swap2_with_destination", "swap_with_destination_native", "swap2_with_destination_native"]);

/** A decoded Borsh value: numbers as decimal strings (u64 and wider never become JS numbers), byte arrays as hex. */
export type DFlowValue = string | boolean | null | DFlowValue[] | { [k: string]: DFlowValue };

const SIZES: Record<string, number> = { bool: 1, u8: 1, u16: 2, u32: 4, u64: 8, u128: 16, pubkey: 32 };

class Walker {
  private offset: number;
  constructor(
    private readonly data: Uint8Array,
    start: number,
    private readonly encodePubkey: (bytes: Uint8Array) => string,
  ) {
    this.offset = start;
  }
  get remaining(): number {
    return this.data.length - this.offset;
  }
  private take(n: number): Uint8Array {
    if (this.offset + n > this.data.length) throw new RangeError("instruction data too short");
    const b = this.data.subarray(this.offset, this.offset + n);
    this.offset += n;
    return b;
  }
  private uint(n: number): bigint {
    const b = this.take(n);
    let v = 0n;
    for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
    return v;
  }
  read(t: IdlType, depth: number): DFlowValue {
    if (depth > DFLOW_LIMITS.maxDepth) throw new RangeError("nested too deep");
    if (typeof t === "string") {
      const size = SIZES[t];
      if (size === undefined) throw new RangeError(`type ${t} not supported`);
      if (t === "pubkey") return this.encodePubkey(this.take(32));
      if (t === "bool") {
        const v = this.take(1)[0];
        if (v > 1) throw new RangeError("invalid bool");
        return v === 1;
      }
      return this.uint(size).toString();
    }
    if ("option" in t) {
      const tag = this.take(1)[0];
      if (tag > 1) throw new RangeError("invalid option");
      return tag === 1 ? this.read(t.option, depth + 1) : null;
    }
    if ("vec" in t) {
      const n = Number(this.uint(4));
      if (n > DFLOW_LIMITS.maxVec) throw new RangeError("list longer than the decoder allows");
      return Array.from({ length: n }, () => this.read(t.vec, depth + 1));
    }
    if ("array" in t) {
      const [inner, n] = t.array;
      if (inner === "u8") return Buffer.from(this.take(n)).toString("hex");
      if (n > DFLOW_LIMITS.maxVec) throw new RangeError("array longer than the decoder allows");
      return Array.from({ length: n }, () => this.read(inner, depth + 1));
    }
    const def = TYPES.get(t.defined.name);
    if (!def) throw new RangeError(`type ${t.defined.name} not pinned`);
    if (def.kind === "struct") return this.fields(def.fields ?? [], depth + 1);
    const tag = this.take(1)[0];
    const variant = def.variants[tag];
    if (!variant) throw new RangeError(`unknown ${t.defined.name} variant ${tag}`);
    return variant.fields?.length ? { [variant.name]: this.fields(variant.fields, depth + 1) } : variant.name;
  }
  fields(fs: IdlFields, depth: number): DFlowValue {
    const isNamed = (f: IdlField | IdlType): f is IdlField => typeof f === "object" && "name" in f && "type" in f;
    if (fs.length > 0 && isNamed(fs[0])) return Object.fromEntries(fs.map((f) => [(f as IdlField).name, this.read((f as IdlField).type, depth)]));
    // A tuple variant with one field (every action here) is that field itself.
    const values = (fs as IdlType[]).map((f) => this.read(f, depth));
    return values.length === 1 ? values[0] : values;
  }
}

export interface DFlowDecode {
  /** e.g. "dflow:swap_with_destination". */
  type: string;
  parsed: boolean;
  accountNames: string[];
  info: Record<string, string | null>;
  /** Set for a fully read swap. */
  swap: Omit<DFlowSwap, "instruction" | "cpi"> | null;
}

type Rec = { [k: string]: DFlowValue };
const isRecord = (v: DFlowValue | undefined): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const variantName = (v: DFlowValue): string => (typeof v === "string" ? v : isRecord(v) ? Object.keys(v)[0] : "?");
function num(v: DFlowValue | undefined): string {
  if (typeof v !== "string") throw new RangeError("expected a number");
  return v;
}

/** A raw amount with the token's decimals when Presign knows them, else raw units and the mint. */
export function dflowAmount(mint: string | null, raw: string): string {
  const known = mint ? DFLOW_KNOWN_MINTS[mint] : undefined;
  return known ? `${formatRawAmount(raw, known.decimals)} ${known.symbol}` : `${raw} raw units of ${mint ?? "the output token"}`;
}

/**
 * One line a signer recognizes: "World prediction-market trade through DFlow", "token swap through DFlow". The same
 * action buys and sells World shares (a sale's output is CASH), so the label names neither direction.
 */
export function dflowLabel(t: Pick<DFlowSwap, "prediction">): string {
  if (t.prediction?.market === "world") return "World prediction-market trade through DFlow";
  if (t.prediction?.market === "kalshi") return "Kalshi prediction-market order through DFlow";
  return "token swap through DFlow";
}

/**
 * The widest slippage a DFlow swap allows anywhere: the swap's own, or the one a Kalshi order inside it carries (that
 * order fills against its own quote, so a tight outer slippage does not bound it; commit security review, 2026-12-05).
 */
export function dflowSlippageBps(t: Pick<DFlowSwap, "slippageBps" | "prediction">): { bps: number; kalshi: boolean } {
  const inner = t.prediction?.market === "kalshi" ? t.prediction.slippageBps : -1;
  return inner > t.slippageBps ? { bps: inner, kalshi: true } : { bps: t.slippageBps, kalshi: false };
}

function readSwap(ix: IdlInstruction, params: Rec, accounts: Array<string | null>): Omit<DFlowSwap, "instruction" | "cpi"> {
  const at = (role: string) => {
    const i = ix.accounts.indexOf(role);
    return i >= 0 ? (accounts[i] ?? null) : null;
  };
  const actions = params.actions;
  if (!Array.isArray(actions) || actions.length > DFLOW_LIMITS.maxActions) throw new RangeError("actions");
  const quoted = BigInt(num(params.quoted_out_amount));
  const slippageBps = Number(num(params.slippage_bps));
  const platformFeeBps = Number(num(params.platform_fee_bps));
  // The least output the swap accepts, from its own fields: the quoted output less the slippage it allows.
  const minOut = slippageBps >= 10_000 ? 0n : (quoted * BigInt(10_000 - slippageBps)) / 10_000n;
  const feeTransfersRaw: string[] = [];
  let prediction: DFlowSwap["prediction"] = null;
  for (const a of actions) {
    if (!isRecord(a)) continue;
    const [name, value] = Object.entries(a)[0];
    if (!isRecord(value)) continue;
    if (name.startsWith("TransferFee")) feeTransfersRaw.push(num(value.amount));
    if (name === "WorldPredictionMarketSwap" || name === "OpenPredictionsOrder") {
      // One bet per swap is what DFlow builds; two would make "the bet" ambiguous, so the swap is not read at all.
      if (prediction) throw new RangeError("two prediction actions in one swap");
      prediction =
        name === "WorldPredictionMarketSwap"
          ? { market: "world", amountInRaw: num(value.amount), candidates: (Array.isArray(value.candidate_actions) ? value.candidate_actions : []).map(variantName) }
          : { market: "kalshi", quotedOutRaw: num(value.quoted_out_amount), slippageBps: Number(num(value.slippage_bps)), orderOutcome: Number(num(value.order_outcome)) };
    }
  }
  const destination: DFlowSwap["destination"] = ix.name.endsWith("_native") ? "native" : ix.name.includes("with_destination") ? "token-account" : "user";
  const names = actions.map(variantName);
  return {
    kind: "dflow-swap",
    venue: "dflow",
    instructionName: ix.name,
    owner: at("user_token_authority"),
    destination,
    destinationAccount: destination === "native" ? at("destination_account") : destination === "token-account" ? at("destination_token_account") : null,
    destinationAuthority: destination === "native" ? at("destination_account") : destination === "token-account" ? at("destination_token_authority") : null,
    destinationMint: destination === "native" ? WSOL_MINT : destination === "token-account" ? at("destination_mint") : null,
    quotedOutRaw: quoted.toString(),
    slippageBps,
    minOutRaw: minOut.toString(),
    platformFeeBps,
    positiveSlippageFeeLimitPct: params.positive_slippage_fee_limit_pct === undefined ? null : Number(num(params.positive_slippage_fee_limit_pct)),
    actions: names,
    legMinimums: names.includes("SetMinimumLegPrices") || names.includes("SetMinimumLegOutputs"),
    feeTransfersRaw,
    prediction,
  };
}

/**
 * wrap_sol / unwrap_sol on the signer's own wrapped-SOL account: the account is the associated token account of `from`
 * (wrap) or `owner` (unwrap) for the native mint under the classic Token program. Anything else is not read.
 */
function ownWsolAccount(name: string, accounts: Array<string | null>): boolean {
  const isAtaOf = (owner: string | null | undefined, account: string | null | undefined) => {
    if (!owner || !account) return false;
    try {
      return getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), new PublicKey(owner), true, new PublicKey(TOKEN_PROGRAM_ID)).toBase58() === account;
    } catch {
      return false;
    }
  };
  // wrap_sol: from, wrapped_sol_associated_token_account, native_mint, token_program, …
  if (name === "wrap_sol") return accounts[2] === WSOL_MINT && accounts[3] === TOKEN_PROGRAM_ID && isAtaOf(accounts[0], accounts[1]);
  // unwrap_sol: owner, wrapped_sol_associated_token_account, token_program
  if (name === "unwrap_sol") return accounts[2] === TOKEN_PROGRAM_ID && isAtaOf(accounts[0], accounts[1]);
  return false;
}

/**
 * Decodes one instruction of DFlow's router. Returns null for a discriminator the pinned IDL does not list (the caller
 * lists it as undecoded). `encodePubkey` turns 32 bytes into an address (the decoder passes web3.js's).
 */
export function decodeDFlow(data: Uint8Array, accounts: Array<string | null>, encodePubkey: (bytes: Uint8Array) => string): DFlowDecode | null {
  if (data.length < 8) return null;
  // Anchor's emit_cpi!: the program logs an event (SwapEvent, FeeEvent) by calling itself with its event-authority PDA
  // as the only account and signer. Only the program can sign for that PDA, so this is a log line, never a swap.
  if (Buffer.from(data.subarray(0, 8)).toString("hex") === ANCHOR_EVENT_TAG) {
    if (data.length < 16 || accounts.length !== 1 || accounts[0] !== dflowEventAuthority()) return null;
    return { type: "dflow:event", parsed: true, accountNames: ["event_authority"], info: { event: Buffer.from(data.subarray(8, 16)).toString("hex") }, swap: null };
  }
  const ix = INSTRUCTIONS.get(Buffer.from(data.subarray(0, 8)).toString("hex"));
  if (!ix) return null;
  const type = `dflow:${ix.name}`;
  try {
    const w = new Walker(data, 8, encodePubkey);
    const args = Object.fromEntries(ix.args.map((a) => [a.name, w.read(a.type, 0)]));
    const info: Record<string, string | null> = {};
    // Anchor reads the arguments and ignores bytes after them; say so rather than hide them.
    if (w.remaining > 0) info.trailingBytes = String(w.remaining);
    if (!SWAPS.has(ix.name)) {
      for (const [k, v] of Object.entries(args)) info[k] = typeof v === "string" || v === null ? v : JSON.stringify(v);
      // Only wrapping and unwrapping the signer's own SOL counts as read: the other helpers move lamports, tokens or
      // fees between accounts their arguments do not bound (transfer_sol, transfer_fee, transfer_to_sponsor,
      // withdraw_fees…), so they stay named but `parsed: false` (commit security review, 2026-12-05).
      return { type, parsed: ownWsolAccount(ix.name, accounts), accountNames: ix.accounts, info, swap: null };
    }
    if (!isRecord(args.params)) throw new RangeError("params");
    const swap = readSwap(ix, args.params, accounts);
    info.actions = swap.actions.join(" → ");
    info.quotedOut = dflowAmount(swap.destinationMint, swap.quotedOutRaw);
    info.slippage = `${swap.slippageBps / 100}%`;
    info.minimumOut = dflowAmount(swap.destinationMint, swap.minOutRaw);
    info.platformFeeBps = String(swap.platformFeeBps);
    if (swap.destinationAuthority) info.destinationOwner = swap.destinationAuthority;
    if (swap.prediction?.market === "world") info.worldBetAmountRaw = swap.prediction.amountInRaw;
    if (swap.feeTransfersRaw.length > 0) info.feeTransfersRaw = swap.feeTransfersRaw.join(", ");
    return { type, parsed: true, accountNames: ix.accounts, info, swap };
  } catch {
    return { type, parsed: false, accountNames: ix.accounts, info: {}, swap: null };
  }
}
