import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { installInterceptor, PresignRejection, type HookWindow, type InterceptorDeps } from "@/extension/src/lib/intercept";
import { answerFor, networkOf, presignBaseFor, PRESIGN_ORIGINS, validateReviewRequest, type ReviewRequest } from "@/extension/src/lib/protocol";
import { confirmedApproval } from "../helpers/approval";
import { ATTACKER, BLOCKHASH, buildTx, WALLET } from "../helpers/fixtures";

// Audit 2026-10-18: EXT-003 (no match_origin_as_fallback: blob:/data: frames got no hook), EXT-004 (testnet and
// localnet requests were reviewed by the mainnet instance), EXT-006 (the handshake channel was dropped after one task),
// EXT-007 (no popup label for "verifying"), PHANTOM-COMPAT-001 (a wallet that adds a priority fee).

describe("EXT-004 — requests for networks Presign does not review are refused, not sent to mainnet", () => {
  it("mainnet and devnet, by Wallet Standard name or CAIP-2 id; no chain → the user's choice", () => {
    expect(presignBaseFor("solana:mainnet", "production")).toBe(PRESIGN_ORIGINS.mainnet);
    expect(presignBaseFor("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "production")).toBe(PRESIGN_ORIGINS.mainnet);
    expect(presignBaseFor("solana:devnet", "production")).toBe(PRESIGN_ORIGINS.devnet);
    expect(presignBaseFor("solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "production")).toBe(PRESIGN_ORIGINS.devnet);
    expect(presignBaseFor(null, "production", false, "devnet")).toBe(PRESIGN_ORIGINS.devnet);
  });

  it.each(["solana:testnet", "solana:localnet", "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z", "solana:somethingelse"])("%s → no Presign instance; the site's call is refused with the reason", (chain) => {
    expect(networkOf(chain)).toBeNull();
    expect(presignBaseFor(chain, "production")).toBeNull();
    const a = answerFor({ ok: false, error: "unsupported network: mainnet and devnet only" }, false);
    expect(a).toMatchObject({ kind: "deny", reason: expect.stringContaining("unsupported network") });
  });

  it("a CAIP-2 chain id survives validation (it used to become 'no chain', i.e. the user's default)", () => {
    const r = validateReviewRequest({ type: "TRANSACTION", payload: Buffer.from(buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 1 })]).bytes).toString("base64"), walletAddress: WALLET.toBase58(), chain: "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z", method: "signTransaction", index: 1, total: 1 });
    expect(r?.chain).toBe("solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z");
  });

  it("the background logs and refuses an unsupported network before opening any review window", () => {
    const src = readFileSync("extension/src/background.ts", "utf8");
    const at = src.indexOf("if (base === null)");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(src.indexOf("chrome.windows.create"));
  });
});

describe("EXT-003 / EXT-006 / EXT-007 — manifest, handshake window, popup labels", () => {
  it("both content scripts also run in frames a matching page created (blob:, data:, filesystem:)", () => {
    const m = JSON.parse(readFileSync("extension/manifest.json", "utf8")) as { content_scripts: Array<{ match_origin_as_fallback?: boolean; matches: string[]; all_frames: boolean }>; minimum_chrome_version: string };
    expect(m.content_scripts).toHaveLength(2);
    for (const cs of m.content_scripts) {
      expect(cs.match_origin_as_fallback).toBe(true);
      expect(cs.all_frames).toBe(true);
      // Chrome requires a path of "/*" for match_origin_as_fallback.
      for (const p of cs.matches) expect(p.endsWith("/*")).toBe(true);
    }
    expect(Number(m.minimum_chrome_version)).toBeGreaterThanOrEqual(99);
  });

  it("the hook keeps its channel until the content script answers (bounded), and the content script listens as long", () => {
    const inject = readFileSync("extension/src/inject.ts", "utf8");
    expect(inject).toMatch(/const HANDSHAKE_MS = 3_000;[\s\S]{0,200}\}, HANDSHAKE_MS\);/);
    expect(inject).not.toMatch(/dropChannel\(\);\n\s*\}, 0\);/);
    expect(readFileSync("extension/src/content.ts", "utf8")).toContain('removeEventListener("presign:hook-ready", tryHandshake), 3_000)');
  });

  it("every review state has a popup label", () => {
    const popup = readFileSync("extension/src/popup.ts", "utf8");
    const states = readFileSync("extension/src/lib/protocol.ts", "utf8").match(/export type ReviewState = ([^;]+);/)![1].match(/"([a-z]+)"/g)!.map((s) => s.slice(1, -1));
    for (const s of [...states, "passed", "unprotected"]) expect(popup, s).toMatch(new RegExp(`\\b${s}: "`));
  });
});

describe("PHANTOM-COMPAT-001 — a wallet that adds a priority fee before signing", () => {
  it("the signature never reaches the site, the reason names the priority fee, and nothing is re-approved automatically", async () => {
    const owner = Keypair.fromSeed(new Uint8Array(32).fill(1));
    expect(owner.publicKey.equals(WALLET)).toBe(true);
    const deps = { review: vi.fn(async (r: ReviewRequest) => confirmedApproval(r)), report: vi.fn(), host: () => "dapp.example" } as unknown as InterceptorDeps & { review: ReturnType<typeof vi.fn>; report: ReturnType<typeof vi.fn> };
    const hook = installInterceptor(new EventTarget() as HookWindow, deps);
    const provider = {
      publicKey: { toBase58: () => WALLET.toBase58() },
      // Like a wallet that prices compute itself: prepends ComputeBudget instructions, then signs what it built.
      signTransaction: async (tx: Transaction | VersionedTransaction) => {
        const legacy = tx as Transaction;
        const priced = new Transaction({ feePayer: WALLET, recentBlockhash: BLOCKHASH }).add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...legacy.instructions);
        priced.sign(owner);
        return priced;
      },
    };
    expect(hook.patchProvider(provider, "PriorityFeeWallet")).toBe(true);
    const tx = buildTx([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: ATTACKER, lamports: 5 })]).tx;
    const err = (await provider.signTransaction(tx).catch((e: unknown) => e)) as PresignRejection;
    expect(err).toBeInstanceOf(PresignRejection);
    expect(err.message).toMatch(/priority fee/);
    expect(err.message).toMatch(/signature was not given to the site/);
    expect(deps.review).toHaveBeenCalledTimes(1); // one review; the wallet's new bytes are not reviewed and approved behind the user's back
    expect(deps.report).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: "BLOCKED" }));
  });
});
