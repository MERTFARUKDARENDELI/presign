import { createHash } from "node:crypto";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { JUPITER_PERPS_PROGRAM_ID } from "@/lib/solana/constants";
import { decodeJupiterPerps, JLP_CUSTODIES, JUPITER_PERPS_IX, linkPreSwaps } from "@/lib/trade/jupiter-perps";
import type { PerpOrder } from "@/lib/trade/types";
import { decodeInnerRaw, decodeTransaction } from "@/lib/transaction/decoder";
import type { DecodedTransaction } from "@/lib/transaction/types";
import fixture from "../fixtures/jupiter-perps-2026-12-03.json";

// Public data only: unsigned orders Jupiter's Perps API built for a public address (never signed or sent) and
// executed mainnet transactions of the program. Nothing is mocked; decoding needs no RPC.

const WALLET = fixture.wallet;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
type ApiKey = keyof typeof fixture.api;

const toTx = (base64: string) => VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
const api = (k: ApiKey) => fixture.api[k];
const decodeApi = (k: ApiKey) => decodeTransaction(toTx(api(k).response.serializedTxBase64), { loadedAddresses: api(k).loadedAddresses });
const executed = (kind: string) => {
  const f = fixture.transactions.find((t) => t.kind === kind);
  if (!f) throw new Error(`fixture ${kind} missing`);
  return decodeTransaction(toTx(f.transaction), { loadedAddresses: f.meta.loadedAddresses });
};
const perps = (d: DecodedTransaction) => (d.trades ?? []).filter((t): t is PerpOrder => t.kind === "perp-order");
const perpsIxs = (d: DecodedTransaction) => d.instructions.filter((i) => i.programId === JUPITER_PERPS_PROGRAM_ID);
const only = (d: DecodedTransaction) => {
  const orders = perps(d);
  expect(orders).toHaveLength(1);
  return orders[0];
};

/** The instruction data and resolved accounts of the first perps order instruction of an API-built transaction. */
function apiOrderInstruction(k: ApiKey, name: string) {
  const tx = toTx(api(k).response.serializedTxBase64);
  const loaded = api(k).loadedAddresses;
  const keys = [...tx.message.staticAccountKeys.map((key) => key.toBase58()), ...loaded.writable, ...loaded.readonly];
  const spec = Object.entries(JUPITER_PERPS_IX).find(([, s]) => s.name === name);
  if (!spec) throw new Error(`no ${name} in table`);
  const cix = tx.message.compiledInstructions.find((c) => keys[c.programIdIndex] === JUPITER_PERPS_PROGRAM_ID && Buffer.from(c.data.subarray(0, 8)).toString("hex") === spec[0]);
  if (!cix) throw new Error(`no ${name} in ${k}`);
  return { data: Uint8Array.from(cix.data), accounts: cix.accountKeyIndexes.map((i) => keys[i]) };
}

describe("Jupiter Perps instruction table", () => {
  it("every discriminator is Anchor's sha256('global:<snake_case name>')[..8]", () => {
    expect(Object.keys(JUPITER_PERPS_IX)).toHaveLength(59);
    for (const [hex, spec] of Object.entries(JUPITER_PERPS_IX)) {
      const snake = spec.name.replace(/([A-Z])/g, "_$1").toLowerCase();
      expect(createHash("sha256").update(`global:${snake}`).digest().subarray(0, 8).toString("hex"), spec.name).toBe(hex);
    }
  });

  it("knows the six JLP custodies and which back shorts", () => {
    expect(Object.values(JLP_CUSTODIES).map((c) => `${c.asset}:${c.stable}`).sort()).toEqual(["BTC:false", "ETH:false", "JupUSD:true", "SOL:false", "USDC:true", "USDT:true"]);
  });
});

describe("orders Jupiter's Perps API builds", () => {
  it.each(Object.keys(fixture.api) as ApiKey[])("%s: size, side and market match the API's own quote", (k) => {
    const d = decodeApi(k);
    expect(d.lookupTablesResolved).toBe(true);
    const order = only(d);
    const quote = api(k).response.quote;
    expect(order.owner).toBe(WALLET);
    expect(order.sizeUsdMicro).toBe(quote?.sizeUsdDelta);
    expect(order.side).toBe(quote?.side.toUpperCase());
    expect(order.market).toBe(api(k).request.body.asset);
    expect(order.sideSource).toBe("instruction");
  });

  it.each(Object.keys(fixture.api) as ApiKey[])("%s: the leverage floor never exceeds the leverage the API quotes", (k) => {
    const order = only(decodeApi(k));
    expect(order.leverageAtLeast).not.toBeNull();
    expect(Number(order.leverageAtLeast)).toBeLessThanOrEqual(Number(api(k).response.quote?.leverage));
    expect(Number(order.leverageAtLeast)).toBeGreaterThan(Number(api(k).response.quote?.leverage) * 0.9);
  });

  it("a 100x SOL long paid in USDC: the pre-swap's USDC is the input, so leverage is at least 92.9x", () => {
    const d = decodeApi("long100-usdc");
    const order = only(d);
    expect(order).toMatchObject({
      instructionName: "instantIncreasePosition",
      action: "INCREASE",
      market: "SOL",
      side: "LONG",
      collateralAsset: "SOL",
      input: { mint: USDC, amountRaw: "12000000", source: "preSwapAmountIn" },
      priceLimitUnbounded: false,
      leverageAtLeast: "92.9",
      leverageBasis: "USDC input counted at $1",
    });
    const ix = perpsIxs(d).find((i) => i.type === "jupiterPerps:instantIncreasePosition");
    expect(ix?.info).toMatchObject({ market: "SOL", side: "LONG", size: "$1,114.8806", input: "12 USDC", leverageAtLeast: "92.9x" });
    expect(ix?.accounts.find((a) => a.name === "position")?.address).toBe(api("long100-usdc").response.positionPubkey);
  });

  it("a 50x SOL long paid in SOL: the SOL is valued at the order's own max price", () => {
    const order = only(decodeApi("long50-sol"));
    expect(order).toMatchObject({ input: { mint: WSOL, amountRaw: "200000000", source: "collateralTokenDelta" }, leverageAtLeast: "47.3" });
    expect(order.leverageBasis).toBe("SOL input valued at the order's worst price $72.884286");
  });

  it("a BTC short backed by USDC", () => {
    expect(only(decodeApi("short5-btc"))).toMatchObject({ market: "BTC", side: "SHORT", collateralAsset: "USDC", input: { mint: USDC, amountRaw: "10000000" }, leverageAtLeast: "4.9", priceLimitUnbounded: false });
  });

  it("an ETH limit order keeps its trigger", () => {
    expect(only(decodeApi("limit-eth"))).toMatchObject({ action: "LIMIT_ORDER", market: "ETH", side: "LONG", triggerPriceMicroUsd: "1600000000", triggerAboveThreshold: false, input: { mint: USDC, amountRaw: "12000000" }, leverageAtLeast: "2.9" });
  });

  it("every program in an API-built order is identified and every instruction decoded (oracle and Ed25519 included)", () => {
    for (const k of Object.keys(fixture.api) as ApiKey[]) {
      const d = decodeApi(k);
      expect(d.programs.filter((p) => p.trust === "unknown"), k).toEqual([]);
      expect(d.undecodedInstructions.map((i) => d.instructions[i]?.type), k).toEqual([]);
    }
  });

  it("the price refresh: a Pyth Lazer update signed by Jupiter's keeper, verified by the Ed25519 instruction before it", () => {
    const d = decodeApi("short5-btc");
    const ed = d.instructions.find((i) => i.type === "ed25519:verify");
    const lazer = d.instructions.find((i) => i.type === "jupiterDoves:updateManyWithPythLazer");
    const ag = d.instructions.find((i) => i.type === "jupiterDoves:updateAgPrice2");
    expect(ed?.info).toMatchObject({ signatures: "1", signature1: expect.stringMatching(new RegExp(`over 50 bytes of instruction #${lazer?.index}$`)) });
    expect(lazer?.info).toMatchObject({ messageBytes: "152", ed25519Instruction: String(ed?.index), feeds: "1" });
    expect(lazer?.info.signer).not.toBe(WALLET);
    expect(ag?.info.signer).toBe(lazer?.info.signer);
    expect(ag?.accounts.find((a) => a.name === "agPriceFeed")?.writable).toBe(true);
  });

  it("arrives co-signed by two Jupiter keepers and still needs the wallet's signature", () => {
    const d = decodeApi("long100-usdc");
    expect(d.feePayer).toBe(WALLET);
    expect(d.signers).toHaveLength(3);
    expect(d.signaturesPresent).toBe(1);
  });

  it("without its lookup tables the order is still read; what it cannot see stays null", () => {
    const d = decodeTransaction(toTx(api("short5-btc").response.serializedTxBase64));
    expect(d.lookupTablesResolved).toBe(false);
    const order = only(d);
    expect(order.side).toBe("SHORT");
    expect(order.sizeUsdMicro).toBe(api("short5-btc").response.quote?.sizeUsdDelta);
  });
});

describe("Jupiter Perps orders executed on mainnet", () => {
  it("a decrease names no side, so the side is derived from the position address", () => {
    const order = only(executed("instantDecreasePosition2"));
    expect(order).toMatchObject({ action: "DECREASE", side: "SHORT", sideSource: "position-account", entirePosition: true, receivingAccountIsOwnerAta: true, desiredMint: USDC });
  });

  it("a close with priceSlippage = u64::MAX accepts any price, and says so", () => {
    const d = executed("createDecreasePositionMarketRequest");
    const order = only(d);
    expect(order).toMatchObject({ action: "DECREASE", side: "SHORT", priceLimitMicroUsd: "18446744073709551615", priceLimitUnbounded: true, receivingAccountIsOwnerAta: true });
    expect(perpsIxs(d)[0].info.priceLimit).toBe("none (accepts any price)");
  });

  it("a take-profit / stop-loss keeps its trigger", () => {
    expect(only(executed("instantCreateTpsl"))).toMatchObject({ action: "TAKE_PROFIT_STOP_LOSS", triggerPriceMicroUsd: "71660000", triggerAboveThreshold: true, entirePosition: true, receivingAccountIsOwnerAta: true });
  });

  it("a short paid in SOL through a pre-swap gives no leverage floor (SOL has no bound in a short)", () => {
    const order = only(executed("setTokenLedger+instantIncreasePositionPreSwap+instantIncreasePosition"));
    expect(order).toMatchObject({ side: "SHORT", input: { mint: WSOL, amountRaw: "10000000000", source: "preSwapAmountIn" }, leverageAtLeast: null });
  });

  it("a request-style increase reads its input mint from the instruction", () => {
    expect(only(executed("createIncreasePositionMarketRequest"))).toMatchObject({ action: "INCREASE", side: "LONG", input: { mint: WSOL, amountRaw: "30146301161" }, leverageAtLeast: "3.9" });
  });

  it.each(["instantIncreasePosition", "instantCreateLimitOrder", "instantUpdateLimitOrder"])("%s is read", (kind) => {
    const order = only(executed(kind));
    expect(order.side).not.toBeNull();
    expect(order.market).toBe("SOL");
    expect(order.collateralAsset).not.toBeNull();
  });

  it("an update that names no collateral custody still recovers side and collateral from the position address", () => {
    expect(only(executed("instantUpdateLimitOrder"))).toMatchObject({ action: "UPDATE_LIMIT_ORDER", side: "LONG", sideSource: "position-account", collateralAsset: "SOL", triggerPriceMicroUsd: "71250000", sizeUsdMicro: "2826210400" });
  });

  it("a keeper's closePositionRequest3 is named and decoded, and is not an order", () => {
    const d = executed("closePositionRequest3");
    expect(perpsIxs(d).map((i) => [i.type, i.parsed])).toEqual([["jupiterPerps:closePositionRequest3", true]]);
    expect(d.trades).toEqual([]);
  });
});

describe("Jupiter Perps data that is wrong or hostile", () => {
  it("proceeds sent to an account that is not the owner's own token account are flagged", () => {
    const { data, accounts } = apiOrderInstruction("long50-sol", "instantIncreasePosition");
    void data;
    // A decrease built by hand: same owner and custodies, receiving account swapped for a stranger's ATA.
    const spec = Object.entries(JUPITER_PERPS_IX).find(([, s]) => s.name === "instantDecreasePosition2");
    if (!spec) throw new Error("no instantDecreasePosition2");
    const [disc, s] = spec;
    const body = Buffer.alloc(8 + 8 + 8 + 8 + 2 + 8 + 8);
    Buffer.from(disc, "hex").copy(body, 0);
    body.writeBigUInt64LE(0n, 8);
    body.writeBigUInt64LE(0n, 16);
    body.writeBigUInt64LE(60_000_000n, 24);
    body[32] = 1;
    body[33] = 1;
    const owner = accounts[2];
    const stranger = new PublicKey(Buffer.alloc(32, 7)).toBase58();
    const byName: Record<string, string> = {
      owner,
      receivingAccount: getAssociatedTokenAddressSync(new PublicKey(USDC), new PublicKey(stranger), true).toBase58(),
      custody: "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz",
      collateralCustody: "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz",
      position: api("long50-sol").response.positionPubkey ?? "",
      desiredMint: USDC,
      tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    };
    const accs = s.accounts.map((n) => byName[n] ?? stranger);
    const d = decodeJupiterPerps(Uint8Array.from(body), accs);
    expect(d?.order).toMatchObject({ action: "DECREASE", side: "LONG", sideSource: "position-account", receivingAccountIsOwnerAta: false, entirePosition: true });
    byName.receivingAccount = getAssociatedTokenAddressSync(new PublicKey(USDC), new PublicKey(owner), true).toBase58();
    expect(decodeJupiterPerps(Uint8Array.from(body), s.accounts.map((n) => byName[n] ?? stranger))?.order?.receivingAccountIsOwnerAta).toBe(true);
  });

  it("a long whose max price is u64::MAX is unbounded and gets no price-based leverage floor", () => {
    const { data, accounts } = apiOrderInstruction("long50-sol", "instantIncreasePosition");
    const mutated = Buffer.from(data);
    // sizeUsdDelta (8) + Some(collateral) (1 + 8) + side (1) → priceSlippage starts at 8 + 18.
    mutated.writeBigUInt64LE(18_446_744_073_709_551_615n, 8 + 18);
    const d = decodeJupiterPerps(Uint8Array.from(mutated), accounts);
    expect(d?.order).toMatchObject({ priceLimitUnbounded: true, leverageAtLeast: null });
    expect(d?.info.priceLimit).toBe("none (accepts any price)");
  });

  it.each([
    ["truncated", (b: Buffer) => b.subarray(0, 20)],
    ["a side byte that is not None / Long / Short", (b: Buffer) => {
      const c = Buffer.from(b);
      c[8 + 17] = 3;
      return c;
    }],
  ])("%s: named, not parsed, no order", (_label, mutate) => {
    const { data, accounts } = apiOrderInstruction("long50-sol", "instantIncreasePosition");
    expect(decodeJupiterPerps(Uint8Array.from(mutate(Buffer.from(data))), accounts)).toMatchObject({ type: "jupiterPerps:instantIncreasePosition", parsed: false, order: null });
  });

  describe("a pre-swap counts as the increase's input only when the whole chain matches", () => {
    // long100-usdc: 3 setTokenLedger → 4 instantIncreasePositionPreSwap → 5 instantIncreasePosition.
    const setup = () => {
      const d = decodeApi("long100-usdc");
      const order: PerpOrder = { ...only(d), input: null, leverageAtLeast: null, leverageBasis: null };
      const instructions = structuredClone(d.instructions);
      const account = (index: number, name: string) => {
        const a = instructions.find((i) => i.index === index)?.accounts.find((x) => x.name === name);
        if (!a) throw new Error(`no ${name} on #${index}`);
        return a;
      };
      return { order, instructions, account };
    };

    it("the API's own chain links", () => {
      const { order, instructions } = setup();
      linkPreSwaps([order], instructions);
      expect(order).toMatchObject({ input: { amountRaw: "12000000", source: "preSwapAmountIn" }, leverageAtLeast: "92.9" });
    });

    it.each([
      ["the pre-swap belongs to another owner", (s: ReturnType<typeof setup>) => void (s.account(4, "owner").address = new PublicKey(Buffer.alloc(32, 9)).toBase58())],
      ["the pre-swap pays into another custody", (s: ReturnType<typeof setup>) => void (s.account(4, "dispensingCustody").address = "G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa")],
      ["the pre-swap pays into another token account", (s: ReturnType<typeof setup>) => void (s.account(4, "receivingAccount").address = new PublicKey(Buffer.alloc(32, 9)).toBase58())],
      ["the ledger was set on another account", (s: ReturnType<typeof setup>) => void (s.account(3, "tokenLedger").address = new PublicKey(Buffer.alloc(32, 9)).toBase58())],
      ["no ledger is set before the pre-swap", (s: ReturnType<typeof setup>) => void (s.instructions.find((i) => i.index === 3)!.type = "token:transfer")],
      ["another instruction sits between the pre-swap and the increase", (s: ReturnType<typeof setup>) => {
        for (const i of s.instructions) if (i.index >= 5) i.index += 1;
        s.instructions.push({ ...structuredClone(s.instructions.find((i) => i.index === 2)!), index: 5, type: "token:transfer" });
        s.order.instruction = 6;
      }],
    ])("%s: no input, no leverage floor", (_label, tamper) => {
      const s = setup();
      tamper(s);
      linkPreSwaps([s.order], s.instructions);
      expect(s.order).toMatchObject({ input: null, leverageAtLeast: null });
    });

    it("one pre-swap never funds two increases", () => {
      const { order, instructions } = setup();
      const twin: PerpOrder = { ...order };
      linkPreSwaps([order, twin], instructions);
      expect(order.input).not.toBeNull();
      expect(twin.input).toBeNull();
    });
  });

  it("an unknown discriminator is left to the caller", () => {
    expect(decodeJupiterPerps(Uint8Array.from([9, 9, 9, 9, 9, 9, 9, 9, 1]), [])).toBeNull();
  });
});

describe("Jupiter Perps order placed through another program (CPI)", () => {
  it("is recorded with cpi: true under the invoking instruction", () => {
    const { data, accounts } = apiOrderInstruction("short5-btc", "instantIncreasePosition");
    const out = executed("closePositionRequest3");
    const inner = decodeInnerRaw(JUPITER_PERPS_PROGRAM_ID, accounts, data, 0, 2, out);
    expect(inner).toMatchObject({ type: "jupiterPerps:instantIncreasePosition", parsed: true, parentIndex: 0 });
    expect(perps(out)).toHaveLength(1);
    expect(perps(out)[0]).toMatchObject({ cpi: true, instruction: 0, side: "SHORT", market: "BTC", owner: WALLET });
  });
});
