import {
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from "@solana/spl-token";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { gateFor, needsHumanReview } from "@/lib/agent/gate";
import { RULE_CATALOG } from "@/lib/security/catalog";
import { delegationLeft, PHOENIX_EMBER_STATE, phoenixUsdAccountOf } from "@/lib/security/rules/phoenix-flows";
import { evaluateTransactionRisk } from "@/lib/security/rules/transaction";
import { PHOENIX_USD_MINT } from "@/lib/trade/phoenix";
import { decodeTransaction } from "@/lib/transaction/decoder";
import { applyInnerInstructions } from "@/lib/transaction/inner";
import { effectsFromMeta } from "@/lib/transaction/simulate";
import type { DecodedInstruction, DecodedTransaction } from "@/lib/transaction/types";
import fixture from "../fixtures/phoenix-perps-2026-12-04.json";
import { ATTACKER, buildTx, key, WALLET } from "../helpers/fixtures";

// Phoenix Perps' honest deposit and withdrawal (lib/security/rules/phoenix-flows.ts): a temporary Phoenix USD account
// closed to the fee payer that opened it, and an approval to Ember used up in the same transaction. The real mainnet
// transactions must not be HIGH; every variant that breaks one condition must keep the HIGH transaction rule.

type Meta = Parameters<typeof effectsFromMeta>[1];
type Inner = Parameters<typeof applyInnerInstructions>[1];

interface Executed {
  decoded: DecodedTransaction;
  wallet: string;
  owners: Record<string, string>;
}

function executed(kind: string, { inner = true } = {}): Executed {
  const f = fixture.transactions.find((t) => t.kind === kind);
  if (!f) throw new Error(`no fixture ${kind}`);
  const decoded = decodeTransaction(VersionedTransaction.deserialize(Buffer.from(f.transaction, "base64")), { loadedAddresses: f.meta.loadedAddresses });
  if (inner) applyInnerInstructions(decoded, f.meta.innerInstructions as unknown as Inner, "EXECUTED");
  const { tokenAccountOwners } = effectsFromMeta(decoded.accounts.map((a) => a.address ?? ""), f.meta as unknown as Meta, f.slot);
  const signers = decoded.accounts.filter((a) => a.signer).map((a) => a.address as string);
  return { decoded, wallet: signers[signers.length > 1 ? 1 : 0], owners: tokenAccountOwners };
}

const rate = (c: Executed) => evaluateTransactionRisk({ decoded: c.decoded, effects: null, wallet: c.wallet, effectsStatus: "COMPLETE", tokenAccountOwners: c.owners });
const codes = (c: Executed) => rate(c).signals.map((s) => `${s.code}:${s.severity}`);
const gate = (c: Executed) => {
  const r = rate(c);
  return gateFor(r.level, r.status, r.signals);
};

/** A copy of a fixture's decode with one condition broken. */
function variant(kind: string, mutate: (d: DecodedTransaction, c: Executed) => void): Executed {
  const c = executed(kind);
  const d = structuredClone(c.decoded);
  mutate(d, c);
  return { ...c, decoded: d };
}
const top = (d: DecodedTransaction, type: string) => d.instructions.find((i) => i.type === type) as DecodedInstruction;

const HONEST = ["deposit", "withdraw", "withdraw-with-fee"];
/** Deposits followed by an order through Flight: the same temporary account; Flight's collateral move is rated by the Phoenix rules. */
const WITH_FLIGHT = ["deposit-flight-market-order", "deposit-flight-conditional", "onboard-deposit-order"];
const NARROWED = ["TX_TOKEN_APPROVAL:HIGH", "TX_CLOSE_RENT_TO_OTHER:HIGH", "TX_UNLIMITED_APPROVAL:CRITICAL"];

describe("Phoenix's honest deposits and withdrawals", () => {
  it.each(HONEST)("%s: not HIGH, and still not cleared for automated signers", (kind) => {
    const c = executed(kind);
    const r = rate(c);
    expect(r.level, kind).toBe("LOW");
    for (const code of NARROWED) expect(codes(c), kind).not.toContain(code);
    expect(gate(c), kind).toBe("require_human_review");
  });

  it.each(WITH_FLIGHT)("%s: the temporary account's close is LOW, not TX_CLOSE_RENT_TO_OTHER", (kind) => {
    const c = executed(kind);
    for (const code of NARROWED) expect(codes(c), kind).not.toContain(code);
    expect(codes(c), kind).toContain("TX_CLOSE_RENT_TO_FEE_PAYER:LOW");
    expect(gate(c), kind).not.toBe("no_known_risk");
  });

  it("the deposit's close is reported as LOW with the fee payer, the opening and both moves as evidence", () => {
    const c = executed("deposit");
    const r = rate(c);
    const s = r.signals.find((x) => x.code === "TX_CLOSE_RENT_TO_FEE_PAYER")!;
    expect(s.severity).toBe("LOW");
    const e = r.evidence.find((x) => x.id === s.evidenceIds[0])!;
    expect(e.observed).toContain(c.decoded.feePayer);
    expect(e.observed).toContain(phoenixUsdAccountOf(c.wallet)!);
    expect(e.observed).toMatch(/opened by it at #2; 9580000 moved in and out at #3, #4/);
    expect(needsHumanReview("TX_CLOSE_RENT_TO_FEE_PAYER")).toBe(true);
  });

  it("both withdrawals' approvals are reported as LOW, used up by Ember", () => {
    for (const kind of ["withdraw", "withdraw-with-fee"]) {
      const c = executed(kind);
      const r = rate(c);
      const s = r.signals.find((x) => x.code === "TX_TOKEN_APPROVAL_CONSUMED")!;
      expect(s.severity, kind).toBe("LOW");
      const e = r.evidence.find((x) => x.id === s.evidenceIds[0])!;
      expect(e.source, kind).toBe("ONCHAIN_RPC");
      expect(e.observed, kind).toContain(PHOENIX_EMBER_STATE);
      expect(delegationLeft(c.decoded, phoenixUsdAccountOf(c.wallet)!), kind).toBeNull();
    }
    expect(codes(executed("withdraw"))).toContain("TX_CLOSE_RENT_TO_FEE_PAYER:LOW");
    expect(needsHumanReview("TX_TOKEN_APPROVAL_CONSUMED")).toBe(true);
  });

  it("the catalog lists both LOW codes next to the HIGH rules they narrow", () => {
    for (const code of ["TX_TOKEN_APPROVAL_CONSUMED", "TX_CLOSE_RENT_TO_FEE_PAYER"]) expect(RULE_CATALOG.find((r) => r.code === code)?.severity, code).toBe("LOW");
    expect(RULE_CATALOG.find((r) => r.code === "TX_TOKEN_APPROVAL")?.severity).toBe("HIGH");
    expect(RULE_CATALOG.find((r) => r.code === "TX_CLOSE_RENT_TO_OTHER")?.severity).toBe("HIGH");
  });
});

describe("approvals that stay HIGH", () => {
  const approve = (d: DecodedTransaction) => top(d, "token:approve");
  const setTopApproval = (d: DecodedTransaction, f: (a: DecodedTransaction["approvals"][number], i: DecodedInstruction) => void) => {
    const i = approve(d);
    f(d.approvals.find((a) => !a.cpi && a.instruction === i.index)!, i);
  };

  it("adversarial: an approval larger than the amount Ember's withdraw takes", () => {
    for (const kind of ["withdraw", "withdraw-with-fee"]) {
      const c = variant(kind, (d) =>
        setTopApproval(d, (a, i) => {
          a.amountRaw = (BigInt(a.amountRaw) + 1n).toString();
          i.info.amount = a.amountRaw;
        }),
      );
      expect(codes(c), kind).toContain("TX_TOKEN_APPROVAL:HIGH");
      expect(gate(c), kind).toBe("block");
    }
  });

  it("adversarial: an approval to another delegate", () => {
    const c = variant("withdraw-with-fee", (d) =>
      setTopApproval(d, (a, i) => {
        a.delegate = ATTACKER.toBase58();
        i.info.delegate = a.delegate;
      }),
    );
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("adversarial: Ember does not use the delegation (no burn recorded), so it is left on the account", () => {
    const c = variant("withdraw-with-fee", (d) => {
      d.innerInstructions = d.innerInstructions.filter((i) => i.type !== "token:burn");
    });
    expect(delegationLeft(c.decoded, phoenixUsdAccountOf(c.wallet)!)).toMatchObject({ delegate: PHOENIX_EMBER_STATE });
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("near miss: without the recorded calls the use cannot be seen, so the approval stays HIGH", () => {
    const c = executed("withdraw-with-fee", { inner: false });
    expect(c.decoded.innerInstructionsSource).toBe("NONE");
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("near miss: an Ember withdraw of everything (amount not given), an approval after the withdraw, or a top-level Ember call that is not read", () => {
    const all = variant("withdraw-with-fee", (d) => {
      top(d, "phoenixEmber:withdraw").info.amountRaw = null;
    });
    expect(codes(all)).toContain("TX_TOKEN_APPROVAL:HIGH");
    const after = variant("withdraw-with-fee", (d) => setTopApproval(d, (a) => (a.instruction = 7)));
    expect(codes(after)).toContain("TX_TOKEN_APPROVAL:HIGH");
    const unread = variant("withdraw-with-fee", (d) => {
      top(d, "phoenixEmber:withdraw").parsed = false;
    });
    expect(codes(unread)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("adversarial: Ember's state account replaced in the Ember call itself", () => {
    const c = variant("withdraw-with-fee", (d) => {
      top(d, "phoenixEmber:withdraw").accounts[1].address = ATTACKER.toBase58();
    });
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("an unlimited approval to Ember stays CRITICAL", () => {
    const c = variant("withdraw-with-fee", (d) =>
      setTopApproval(d, (a, i) => {
        a.amountRaw = (2n ** 64n - 1n).toString();
        a.unlimited = true;
        i.info.amount = a.amountRaw;
      }),
    );
    expect(codes(c)).toContain("TX_UNLIMITED_APPROVAL:CRITICAL");
  });

  it("adversarial: an approval of the wallet's PhUSD account to Ember with no Ember withdraw at all", () => {
    const W = WALLET.toBase58();
    const ata = new PublicKey(phoenixUsdAccountOf(W)!);
    const d = decodeTransaction(VersionedTransaction.deserialize(buildTx([createApproveInstruction(ata, new PublicKey(PHOENIX_EMBER_STATE), WALLET, 1_000_000n)]).bytes));
    const r = evaluateTransactionRisk({ decoded: d, effects: null, wallet: W, effectsStatus: "COMPLETE" });
    expect(r.signals.map((s) => `${s.code}:${s.severity}`)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("near miss: the same approval to Ember, of another account of the wallet", () => {
    const c = variant("withdraw-with-fee", (d, x) =>
      setTopApproval(d, (a, i) => {
        a.account = getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(x.wallet), true).toBase58();
        i.info.account = a.account;
        i.accounts[0].address = a.account; // the approve instruction itself names the other account

      }),
    );
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });

  it("near miss: an approval made by a program call counts only inside the Ember withdraw itself", () => {
    const c = variant("withdraw-with-fee", (d) => {
      const withdraw = top(d, "phoenixEmber:withdraw");
      setTopApproval(d, (a) => {
        a.cpi = true;
        a.instruction = withdraw.index + 1; // a call made by another top-level instruction
      });
    });
    expect(codes(c)).toContain("TX_TOKEN_APPROVAL:HIGH");
  });
});

describe("closes that stay HIGH", () => {
  const close = (d: DecodedTransaction) => d.closes[0];

  it("near miss: the same close made by a program call instead of a top-level instruction", () => {
    const c = variant("deposit", (d) => {
      close(d).cpi = true;
    });
    expect(codes(c)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });

  it("near miss: an Ember deposit whose amount is not given (the account may not close empty)", () => {
    const c = variant("deposit", (d) => {
      top(d, "phoenixEmber:deposit").info.amountRaw = null;
    });
    // Two checks stop this today: an unread amount ends the match, and without it the moves in and out no longer add up.
    expect(codes(c)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });

  it("adversarial: rent to an address that is neither the fee payer nor the wallet", () => {
    for (const kind of ["deposit", "withdraw"]) {
      const c = variant(kind, (d) => {
        close(d).destination = ATTACKER.toBase58();
      });
      expect(codes(c), kind).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
      expect(gate(c), kind).toBe("block");
    }
  });

  it("adversarial: the account is not emptied before the close (Phoenix takes less than Ember put in)", () => {
    const c = variant("deposit", (d) => {
      const dep = top(d, "phoenix:deposit_funds");
      dep.info.amountRaw = (BigInt(dep.info.amountRaw!) - 1n).toString();
    });
    expect(codes(c)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });

  it("adversarial: the fee payer did not open the account in this transaction (the wallet's own rent would go to it)", () => {
    const notOpened = variant("deposit", (d) => {
      d.instructions = d.instructions.filter((i) => i.type !== "ata:createIdempotent");
    });
    expect(codes(notOpened)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
    const openedByWallet = variant("deposit", (d, c) => {
      top(d, "ata:createIdempotent").accounts[0].address = c.wallet;
    });
    expect(codes(openedByWallet)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });

  it("adversarial: a close of another account of the wallet (its wrapped-SOL account carries its balance) to the fee payer", () => {
    const c = variant("deposit", (d, x) => {
      close(d).account = getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(x.wallet), true).toBase58();
    });
    expect(codes(c)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });

  it("near miss: the same open-and-close with no Phoenix deposit or withdrawal in between", () => {
    const payer = key(40);
    const W = WALLET.toBase58();
    const ata = new PublicKey(phoenixUsdAccountOf(W)!);
    const d = decodeTransaction(
      VersionedTransaction.deserialize(
        buildTx([createAssociatedTokenAccountIdempotentInstruction(payer, ata, WALLET, new PublicKey(PHOENIX_USD_MINT)), createCloseAccountInstruction(ata, payer, WALLET)], payer).bytes,
      ),
    );
    expect(d.feePayer).toBe(payer.toBase58());
    const r = evaluateTransactionRisk({ decoded: d, effects: null, wallet: W, effectsStatus: "COMPLETE" });
    expect(r.signals.map((s) => `${s.code}:${s.severity}`)).toContain("TX_CLOSE_RENT_TO_OTHER:HIGH");
  });
});
