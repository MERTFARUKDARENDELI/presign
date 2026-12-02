import bs58 from "bs58";
import { BPF_LOADER_UPGRADEABLE_ID, programInfo, STAKE_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@/lib/solana/constants";
import { decodeInnerRaw, U64_MAX } from "./decoder";
import type { DecodedInstruction, DecodedTransaction, TransactionEffects } from "./types";

/**
 * Inner (CPI) instructions come in three shapes:
 *  - compiled   { programIdIndex, accounts: number[], data: base58 }   (getTransaction, json/base64)
 *  - raw        { programId, accounts: string[], data: base58 }        (simulate, unknown programs)
 *  - parsed     { program, programId, parsed: { type, info } }         (simulate, known programs)
 * All are normalized into DecodedInstruction entries with `parentIndex`, and
 * their effects (transfers, approvals, authority changes, closes) are added
 * to the decoded transaction flagged `cpi: true`. Unrecognized shapes are
 * counted as malformed, never guessed.
 */

type Raw = Record<string, unknown>;

const AUTHORITY_TYPES: Record<string, string> = {
  mintTokens: "MintTokens",
  freezeAccount: "FreezeAccount",
  accountOwner: "AccountOwner",
  closeAccount: "CloseAccount",
};

function str(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return null;
}

function amountOf(info: Raw): string | null {
  const direct = str(info.amount);
  if (direct && /^\d+$/.test(direct)) return direct;
  const ta = info.tokenAmount as Raw | undefined;
  const nested = ta ? str(ta.amount) : null;
  return nested && /^\d+$/.test(nested) ? nested : null;
}

function parsedToInstruction(entry: Raw, parentIndex: number, out: DecodedTransaction): DecodedInstruction | null {
  const programId = str(entry.programId);
  const parsed = entry.parsed as Raw | undefined;
  if (!programId || !parsed || typeof parsed.type !== "string") return null;
  const info = (typeof parsed.info === "object" && parsed.info !== null ? parsed.info : {}) as Raw;
  const type = parsed.type;
  const p = programInfo(programId);
  const flat: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(info)) {
    if (k === "tokenAmount") flat.amount = amountOf(info);
    else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") flat[k] = String(v);
  }

  const isToken = str(entry.program)?.startsWith("spl-token") === true;
  const tokenProgram = programId === TOKEN_2022_PROGRAM_ID ? "token-2022" : "spl-token";
  const cpi = { instruction: parentIndex, cpi: true } as const;
  // The jsonParsed shape names instructions and fields differently from the raw decoder; `typeName` and the
  // fields set below follow the raw decoder's (lib/transaction/decoder.ts), so one set of rules reads both.
  let typeName = `${isToken ? (tokenProgram === "token-2022" ? "token-2022" : "token") : (str(entry.program) ?? p.name)}:${type}`;

  if (programId === SYSTEM_PROGRAM_ID) {
    const lamports = str(info.lamports);
    if ((type === "transfer" || type === "transferWithSeed") && str(info.source) && str(info.destination) && lamports) {
      out.solTransfers.push({ ...cpi, from: str(info.source)!, to: str(info.destination)!, lamports });
    }
    if ((type === "createAccount" || type === "createAccountWithSeed") && str(info.source) && str(info.newAccount) && lamports) {
      out.solTransfers.push({ ...cpi, from: str(info.source)!, to: str(info.newAccount)!, lamports });
    }
    if ((type === "assign" || type === "assignWithSeed") && str(info.account) && str(info.owner)) {
      out.authorityChanges.push({ ...cpi, kind: "system-assign", account: str(info.account)!, authorityType: "ProgramOwner", currentAuthority: SYSTEM_PROGRAM_ID, newAuthority: str(info.owner) });
    }
    if (type === "authorizeNonce" && str(info.nonceAccount)) {
      flat.nonce = str(info.nonceAccount);
      flat.newAuthority = str(info.newAuthorized);
      out.authorityChanges.push({ ...cpi, kind: "system-assign", account: str(info.nonceAccount)!, authorityType: "NonceAuthority", currentAuthority: str(info.nonceAuthority), newAuthority: str(info.newAuthorized) });
    }
    if (type === "withdrawFromNonce" && str(info.nonceAccount) && str(info.destination) && lamports) {
      typeName = "system:withdrawNonce";
      flat.nonce = str(info.nonceAccount);
      flat.to = str(info.destination);
      out.solTransfers.push({ ...cpi, from: str(info.nonceAccount)!, to: str(info.destination)!, lamports });
    }
    if (type === "advanceNonce") flat.nonce = str(info.nonceAccount);
  } else if (programId === BPF_LOADER_UPGRADEABLE_ID) {
    // jsonParsed "bpf-upgradeable-loader": upgrade, setAuthority(Checked), close, … — same names and fields as the raw decoder.
    typeName = `bpfLoader:${type}`;
    if (type === "setAuthority" || type === "setAuthorityChecked") {
      flat.currentAuthority = str(info.authority);
      flat.newAuthority = str(info.newAuthority);
      out.authorityChanges.push({ ...cpi, kind: "program-upgrade-authority", account: str(info.account) ?? "unresolved", authorityType: "UpgradeAuthority", currentAuthority: str(info.authority), newAuthority: str(info.newAuthority) });
    } else if (type === "upgrade") {
      flat.program = str(info.programAccount);
      flat.programData = str(info.programDataAccount);
      flat.buffer = str(info.bufferAccount);
    } else if (type === "close") {
      flat.program = str(info.programAccount);
    }
  } else if (programId === STAKE_PROGRAM_ID) {
    // jsonParsed "stake": the raw decoder's field names (to, authority, newAuthority) for the stake rules.
    typeName = `stake:${type}`;
    if (type === "withdraw") {
      flat.to = str(info.destination);
      flat.authority = str(info.withdrawAuthority);
    } else if (type === "authorizeWithSeed" || type === "authorizeCheckedWithSeed") {
      flat.authority = str(info.authorityBase);
      flat.newAuthority = str(info.newAuthorized);
    }
  } else if (isToken) {
    const authority = str(info.authority) ?? str(info.multisigAuthority) ?? str(info.owner);
    const amount = amountOf(info);
    // transferCheckedWithFee exists only on Token-2022; the program id decides, never the name alone.
    const isTransfer = type === "transfer" || type === "transferChecked" || (type === "transferCheckedWithFee" && tokenProgram === "token-2022");
    if (isTransfer && str(info.source) && str(info.destination) && authority && amount) {
      const decimals = (info.tokenAmount as Raw | undefined)?.decimals;
      out.tokenTransfers.push({ ...cpi, program: tokenProgram, source: str(info.source)!, destination: str(info.destination)!, authority, amountRaw: amount, mint: str(info.mint), decimals: typeof decimals === "number" ? decimals : null });
    }
    if ((type === "approve" || type === "approveChecked") && str(info.source) && str(info.delegate) && authority && amount) {
      out.approvals.push({ ...cpi, account: str(info.source)!, delegate: str(info.delegate)!, owner: authority, amountRaw: amount, unlimited: BigInt(amount) === U64_MAX });
    }
    if (type === "setAuthority") {
      const account = str(info.account) ?? str(info.mint);
      if (account) {
        out.authorityChanges.push({ ...cpi, kind: "token-authority", account, authorityType: AUTHORITY_TYPES[str(info.authorityType) ?? ""] ?? str(info.authorityType) ?? "Unknown", currentAuthority: authority, newAuthority: str(info.newAuthority) });
      }
    }
    if (type === "closeAccount" && str(info.account) && str(info.destination) && authority) {
      out.closes.push({ ...cpi, account: str(info.account)!, destination: str(info.destination)!, authority });
    }
  }

  const accounts = Object.entries(info)
    .filter(([, v]) => typeof v === "string" && v.length >= 32 && v.length <= 44)
    .map(([name, v]) => ({ name, address: v as string, signer: false, writable: false }));

  return {
    index: out.innerInstructions.length,
    programId,
    programName: p.name,
    programTrust: p.trust,
    type: typeName,
    parsed: true,
    accounts,
    info: flat,
    dataLength: 0,
    parentIndex,
    stackHeight: typeof entry.stackHeight === "number" ? entry.stackHeight : null,
  };
}

/**
 * Deepest runtime stack height: 9 with SIMD-0268 (eight nested calls, gate 6TkHkRmP7JZy1fdM6fg5uXn76wChQBWGokHBJzrLB3mj),
 * 5 before it. Presign accepts the new limit on every cluster: a height up to 9 is placed in the tree, never cut off,
 * so a call at depth 5 to 8 is decoded and judged like any other (an analyzer that stops at depth 4 would miss it).
 */
export const MAX_STACK_HEIGHT = 9;

export interface InnerApplyResult {
  applied: number;
  /** Records that could not be decoded (their effects are unknown). */
  malformed: number;
  /** Records that could not be placed in the call tree (a level may be missing). */
  unplaced: number;
}

function decodeRecord(item: Raw, parentIndex: number, stackHeight: number | null, keys: (string | null)[], decoded: DecodedTransaction): DecodedInstruction | null {
  try {
    if (item && typeof item === "object" && "parsed" in item) return parsedToInstruction(item, parentIndex, decoded);
    if (item && typeof item.programIdIndex === "number" && Array.isArray(item.accounts) && typeof item.data === "string") {
      const programId = keys[item.programIdIndex];
      const accounts = (item.accounts as number[]).map((i) => keys[i]);
      if (programId && accounts.every((a): a is string => typeof a === "string")) return decodeInnerRaw(programId, accounts, bs58.decode(item.data), parentIndex, stackHeight, decoded);
    } else if (item && typeof item.programId === "string" && Array.isArray(item.accounts) && typeof item.data === "string") {
      const accounts = item.accounts as unknown[];
      if (accounts.every((a): a is string => typeof a === "string")) return decodeInnerRaw(item.programId, accounts, bs58.decode(item.data), parentIndex, stackHeight, decoded);
    }
  } catch {
    // Undecodable data or an invalid key: counted as malformed below, never guessed.
  }
  return null;
}

/** A height the runtime can produce for an inner record: 2 (called by a top-level instruction) to MAX_STACK_HEIGHT. */
function validHeight(h: unknown): h is number {
  return typeof h === "number" && Number.isInteger(h) && h >= 2 && h <= MAX_STACK_HEIGHT;
}

export function applyInnerInstructions(
  decoded: DecodedTransaction,
  raw: unknown,
  source: "SIMULATION" | "EXECUTED",
): InnerApplyResult {
  const tree = decoded.cpiTree ?? { maxDepth: 0, unplaced: 0, heightsReported: false };
  decoded.cpiTree = tree;
  if (!Array.isArray(raw)) return { applied: 0, malformed: 0, unplaced: 0 };
  const keys = decoded.accounts.map((a) => a.address);
  const txFlags = new Map(decoded.accounts.filter((a) => a.address).map((a) => [a.address as string, a]));
  let applied = 0;
  let malformed = 0;
  let unplaced = 0;
  // Old records (and some RPCs) carry no stack heights at all: the calls are still decoded and judged, only their
  // depth is unknown. A height on some records but not others is an inconsistency, and those records are unplaced.
  const heightsReported = raw.some((g) => Array.isArray((g as Raw)?.instructions) && ((g as Raw).instructions as Raw[]).some((i) => typeof i?.stackHeight === "number"));
  if (heightsReported) tree.heightsReported = true;

  for (const group of raw) {
    const g = group as Raw;
    const parentIndex = typeof g?.index === "number" ? g.index : -1;
    if (parentIndex < 0 || !Array.isArray(g.instructions)) {
      malformed++;
      continue;
    }
    // Records come in execution order. Each one is called by the latest record one level up, or by the top-level
    // instruction at height 2; a record can go one level deeper than the previous one, or back up any number of levels.
    // callers[h] is the latest record at height h: its index, or "lost" when it could not be decoded (its level is
    // known, its identity is not). A record whose caller is absent cannot be placed: a level is missing.
    let previous = 1;
    const callers: (number | "lost" | undefined)[] = [];
    for (const item of g.instructions as Raw[]) {
      const reported = typeof item?.stackHeight === "number" ? item.stackHeight : null;
      // Depth known: a valid height that does not skip a level from where the stack can be.
      let levelKnown = false;
      let callerIndex: number | null | undefined;
      if (heightsReported) {
        if (!validHeight(reported)) {
          // Missing among reported heights, out of range or not an integer: no level to put it on.
          unplaced++;
        } else {
          levelKnown = true;
          const caller = reported === 2 ? null : reported > previous + 1 ? undefined : callers[reported - 1];
          if (caller === undefined) unplaced++; // a skipped level: the record that made this call is missing
          else callerIndex = caller === "lost" ? undefined : caller;
          callers.length = reported + 1;
          callers[reported] = undefined;
          previous = reported;
        }
      }

      const decodedIx = decodeRecord(item, parentIndex, reported, keys, decoded);
      if (!decodedIx) {
        malformed++;
        if (levelKnown) callers[reported as number] = "lost";
        continue;
      }
      const index = decoded.innerInstructions.length;
      const accounts = decodedIx.accounts.map((a) => {
        const flags = a.address ? txFlags.get(a.address) : undefined;
        return { ...a, txSigner: flags?.signer === true, txWritable: flags?.writable === true };
      });
      decoded.innerInstructions.push({ ...decodedIx, index, accounts, ...(callerIndex !== undefined ? { callerIndex } : {}) });
      if (levelKnown) {
        callers[reported as number] = index;
        tree.maxDepth = Math.max(tree.maxDepth, (reported as number) - 1);
      }
      applied++;
    }
  }
  tree.unplaced += unplaced;

  const seen = new Set(decoded.programs.map((p) => p.programId));
  for (const ix of decoded.innerInstructions) {
    if (seen.has(ix.programId)) continue;
    seen.add(ix.programId);
    decoded.programs.push({ programId: ix.programId, name: ix.programName, trust: ix.programTrust });
  }
  if (applied > 0) decoded.innerInstructionsSource = source;
  return { applied, malformed, unplaced };
}

/**
 * Inner records `applyInnerInstructions` could not decode are calls whose effects are unknown, and records it could
 * not place in the call tree mean a call may be missing; either way the effects cannot be COMPLETE. Adds a note to
 * `effects` and returns true when there are any.
 */
export function noteIncompleteInner(result: { malformed: number; unplaced?: number }, effects: TransactionEffects): boolean {
  const unplaced = result.unplaced ?? 0;
  if (result.malformed > 0) effects.notes.push(`${result.malformed} inner (CPI) instruction record(s) could not be decoded; what they do is not shown.`);
  if (unplaced > 0) effects.notes.push(`${unplaced} inner (CPI) instruction record(s) could not be placed in the call tree (a skipped or impossible call depth): a call may be missing, so what this transaction does cannot be fully verified.`);
  return result.malformed > 0 || unplaced > 0;
}
