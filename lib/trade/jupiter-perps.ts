import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { JUPITER_PERPS_PROGRAM_ID } from "@/lib/solana/constants";
import { formatRawAmount } from "@/lib/token/amount";
import type { PerpAction, PerpOrder } from "./types";

/**
 * Jupiter Perpetuals (PERPH…): leveraged long / short positions against the JLP pool.
 *
 * Instruction names, account lists and argument layouts come from the program's on-chain Anchor IDL (`perpetuals`,
 * read 2026-12-03); its discriminators are sha256("global:<snake_case name>")[..8]. Every instruction seen in
 * recent mainnet transactions is in that IDL. The orders Jupiter's API builds are `instant*` instructions co-signed
 * by two Jupiter keepers; the wallet signs as `owner`.
 *
 * USD values and prices use 6 decimals (checked against the API's own quotes). The custody table was read from the
 * pool account on chain on 2026-12-03.
 */

export const JLP_POOL = "5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq";
const USD_DECIMALS = 6;
const U64_MAX = 18_446_744_073_709_551_615n;

interface Custody {
  asset: string;
  mint: string;
  decimals: number;
  stable: boolean;
}

/** The JLP pool's custodies: SOL, ETH, BTC are traded; USDC, USDT, JupUSD back shorts. */
export const JLP_CUSTODIES: Record<string, Custody> = {
  "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz": { asset: "SOL", mint: "So11111111111111111111111111111111111111112", decimals: 9, stable: false },
  AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn: { asset: "ETH", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", decimals: 8, stable: false },
  "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm": { asset: "BTC", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8, stable: false },
  G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa: { asset: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, stable: true },
  "4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk": { asset: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, stable: true },
  DdwY1ELc9rRK7xNL3hTXabSFBmVrTPpfsUZSv2Y3LL1U: { asset: "JupUSD", mint: "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD", decimals: 6, stable: true },
};
/** The pool's assets by mint (SOL, ETH, BTC, USDC, USDT, JupUSD). */
export const JLP_ASSETS_BY_MINT: Record<string, Custody> = Object.fromEntries(Object.values(JLP_CUSTODIES).map((c) => [c.mint, c]));
const BY_MINT = JLP_ASSETS_BY_MINT;

interface IxSpec {
  name: string;
  accounts: string[];
  hasArgs: boolean;
}

/** Keyed by the hex of the 8-byte Anchor discriminator. Generated from the on-chain IDL. */
export const JUPITER_PERPS_IX: Record<string, IxSpec> = {
  "dc3bcfec6cfa2f64": { name: "init", accounts: ["upgradeAuthority", "admin", "transferAuthority", "perpetuals", "perpetualsProgram", "perpetualsProgramData", "systemProgram", "tokenProgram"], hasArgs: true },
  "73e6d4d3af3127a9": { name: "addPool", accounts: ["admin", "transferAuthority", "perpetuals", "pool", "lpTokenMint", "systemProgram", "tokenProgram", "rent"], hasArgs: true },
  "f7fe7e111a06d775": { name: "addCustody", accounts: ["admin", "transferAuthority", "perpetuals", "pool", "custody", "custodyTokenAccount", "custodyTokenMint", "systemProgram", "tokenProgram", "rent"], hasArgs: true },
  "8561828fd7e524b0": { name: "setCustodyConfig", accounts: ["admin", "perpetuals", "custody"], hasArgs: true },
  "d857417d716eb978": { name: "setPoolConfig", accounts: ["admin", "perpetuals", "pool"], hasArgs: true },
  "504815bf1d792d6f": { name: "setPerpetualsConfig", accounts: ["admin", "perpetuals"], hasArgs: true },
  "2af2426ae40a6f9c": { name: "transferAdmin", accounts: ["admin", "newAdmin", "perpetuals"], hasArgs: true },
  "fc808f91e1dd9fcf": { name: "withdrawFees2", accounts: ["keeper", "transferAuthority", "perpetuals", "pool", "custody", "custodyTokenAccount", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "receivingTokenAccount", "tokenProgram"], hasArgs: true },
  "dd50b02599bca044": { name: "createTokenMetadata", accounts: ["admin", "perpetuals", "pool", "transferAuthority", "metadata", "lpTokenMint", "tokenMetadataProgram", "systemProgram", "rent"], hasArgs: true },
  "e8f2c5fdf08f8134": { name: "createTokenLedger", accounts: ["tokenLedger", "payer", "systemProgram"], hasArgs: false },
  "7b3a6d8b8507e1c8": { name: "reallocCustody", accounts: ["keeper", "custody", "systemProgram", "rent"], hasArgs: false },
  "728025a747e328b2": { name: "reallocPool", accounts: ["keeper", "pool", "systemProgram", "rent"], hasArgs: false },
  "62d17a1bde895e86": { name: "createAndDelegateStakeAccount", accounts: ["keeper", "perpetuals", "pool", "custody", "custodyTokenAccount", "transferAuthority", "stakeAccount", "stakeInfo", "validatorVoteAccount", "stakeConfig", "wsolMint", "tempWsolAccount", "rent", "clock", "stakeHistory", "stakeProgram", "systemProgram", "tokenProgram"], hasArgs: true },
  "5a5f6b2acd7c32e1": { name: "unstake", accounts: ["operator", "perpetuals", "pool", "custody", "transferAuthority", "stakeAccount", "stakeInfo", "clock", "stakeProgram"], hasArgs: false },
  "9908168a69b05742": { name: "withdrawStake", accounts: ["keeper", "perpetuals", "pool", "custody", "custodyTokenAccount", "transferAuthority", "stakeAccount", "stakeInfo", "clock", "stakeHistory", "stakeProgram", "systemProgram", "tokenProgram"], hasArgs: false },
  "b2cbfa698576ff45": { name: "redeemStake", accounts: ["keeper", "perpetuals", "pool", "custody", "stakeAccount", "stakeInfo"], hasArgs: false },
  "a6895ccc91e018da": { name: "operatorSetCustodyConfig", accounts: ["operator", "custody"], hasArgs: true },
  "4cc95012c75cf669": { name: "operatorSetPoolConfig", accounts: ["operator", "pool"], hasArgs: true },
  "30335c7a51137029": { name: "testInit", accounts: ["upgradeAuthority", "admin", "transferAuthority", "perpetuals", "systemProgram", "tokenProgram"], hasArgs: true },
  "f2e7b1fb7e919f68": { name: "setTestTime", accounts: ["admin", "perpetuals"], hasArgs: true },
  "e455b9704e4f4d02": { name: "setTokenLedger", accounts: ["tokenLedger", "tokenAccount", "tokenProgram"], hasArgs: false },
  "414b3f4ceb5b5b88": { name: "swap2", accounts: ["owner", "fundingAccount", "receivingAccount", "transferAuthority", "perpetuals", "pool", "receivingCustody", "receivingCustodyDovesPriceAccount", "receivingCustodyPythnetPriceAccount", "receivingCustodyTokenAccount", "dispensingCustody", "dispensingCustodyDovesPriceAccount", "dispensingCustodyPythnetPriceAccount", "dispensingCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "8b8deec529d3ac13": { name: "swapWithTokenLedger", accounts: ["owner", "fundingAccount", "receivingAccount", "transferAuthority", "perpetuals", "pool", "receivingCustody", "receivingCustodyDovesPriceAccount", "receivingCustodyTokenAccount", "dispensingCustody", "dispensingCustodyDovesPriceAccount", "dispensingCustodyTokenAccount", "tokenLedger", "tokenProgram", "instruction", "eventAuthority", "program"], hasArgs: true },
  "c52656a5c71726ea": { name: "instantIncreasePositionPreSwap", accounts: ["owner", "fundingAccount", "receivingAccount", "transferAuthority", "perpetuals", "pool", "receivingCustody", "receivingCustodyDovesPriceAccount", "receivingCustodyTokenAccount", "dispensingCustody", "dispensingCustodyDovesPriceAccount", "dispensingCustodyTokenAccount", "tokenProgram", "instruction", "eventAuthority", "program"], hasArgs: true },
  "e4a24e1c46db7473": { name: "addLiquidity2", accounts: ["owner", "fundingAccount", "lpTokenAccount", "transferAuthority", "perpetuals", "pool", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "custodyTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "e6d7527ff165e392": { name: "removeLiquidity2", accounts: ["owner", "receivingAccount", "lpTokenAccount", "transferAuthority", "perpetuals", "pool", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "custodyTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "b855c71869ab9c38": { name: "createIncreasePositionMarketRequest", accounts: ["owner", "fundingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "collateralCustody", "inputMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "6940c952fa0e6d4d": { name: "createDecreasePositionRequest2", accounts: ["owner", "receivingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "desiredMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "4ac6c356c163014f": { name: "createDecreasePositionMarketRequest", accounts: ["owner", "receivingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "collateralCustody", "desiredMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "90c8f9ff6cd9f974": { name: "updateDecreasePositionRequest2", accounts: ["owner", "perpetuals", "pool", "position", "positionRequest", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount"], hasArgs: true },
  "7944a21cd82fc842": { name: "closePositionRequest2", accounts: ["keeper", "owner", "ownerAta", "pool", "positionRequest", "positionRequestAta", "position", "mint", "tokenProgram", "systemProgram", "associatedTokenProgram", "eventAuthority", "program"], hasArgs: false },
  "7a822112d32ca13a": { name: "closePositionRequest3", accounts: ["keeper", "owner", "ownerAta", "pool", "positionRequest", "positionRequestAta", "position", "custody", "mint", "tokenProgram", "systemProgram", "associatedTokenProgram", "eventAuthority", "program"], hasArgs: false },
  "439335172b391043": { name: "increasePosition4", accounts: ["keeper", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "1a88e1d916155314": { name: "increasePositionPreSwap", accounts: ["keeper", "keeperAta", "positionRequest", "positionRequestAta", "position", "collateralCustody", "collateralCustodyTokenAccount", "instruction", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "72376a8cc7dd2070": { name: "increasePositionWithInternalSwap", accounts: ["keeper", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "receivingCustody", "receivingCustodyDovesPriceAccount", "receivingCustodyPythnetPriceAccount", "receivingCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "b9a172af609403aa": { name: "decreasePosition4", accounts: ["keeper", "owner", "transferAuthority", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "8311996e77646126": { name: "decreasePositionWithInternalSwap", accounts: ["keeper", "owner", "transferAuthority", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "dispensingCustody", "dispensingCustodyDovesPriceAccount", "dispensingCustodyPythnetPriceAccount", "dispensingCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "6c12cbd1e36741a5": { name: "decreasePositionWithTpsl", accounts: ["keeper", "owner", "transferAuthority", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "026fc8e723417beb": { name: "decreasePositionWithTpslAndInternalSwap", accounts: ["keeper", "owner", "transferAuthority", "perpetuals", "pool", "positionRequest", "positionRequestAta", "position", "custody", "custodyDovesPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyTokenAccount", "dispensingCustody", "dispensingCustodyDovesPriceAccount", "dispensingCustodyTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "40b05833a8bc9caf": { name: "liquidateFullPosition4", accounts: ["signer", "perpetuals", "pool", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "eventAuthority", "program"], hasArgs: true },
  "a200d737e10fb900": { name: "refreshAssetsUnderManagement", accounts: ["keeper", "perpetuals", "pool", "lpTokenMint"], hasArgs: true },
  "5902d218a7e30dd6": { name: "setMaxGlobalSizes", accounts: ["keeper", "custody", "pool"], hasArgs: true },
  "7562427f1e3249b9": { name: "instantCreateTpsl", accounts: ["keeper", "apiKeeper", "owner", "receivingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "desiredMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "c225c37b287f7e9c": { name: "instantCreateLimitOrder", accounts: ["keeper", "apiKeeper", "owner", "fundingAccount", "perpetuals", "pool", "position", "positionRequest", "positionRequestAta", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "inputMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "a47e44b6dfa640b7": { name: "instantIncreasePosition", accounts: ["keeper", "apiKeeper", "owner", "fundingAccount", "perpetuals", "pool", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "tokenLedger", "referral", "tokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "2e17f02c1e8a5e8c": { name: "instantDecreasePosition", accounts: ["keeper", "apiKeeper", "owner", "receivingAccount", "transferAuthority", "perpetuals", "pool", "position", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyPythnetPriceAccount", "collateralCustodyTokenAccount", "desiredMint", "referral", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "a2bfc83e8b3eb011": { name: "instantDecreasePosition2", accounts: ["keeper", "apiKeeper", "owner", "receivingAccount", "transferAuthority", "perpetuals", "pool", "position", "custody", "custodyDovesPriceAccount", "collateralCustody", "collateralCustodyDovesPriceAccount", "collateralCustodyTokenAccount", "desiredMint", "referral", "positionRequest", "positionRequestAta", "tokenProgram", "associatedTokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "88f5e53a798d0ccf": { name: "instantUpdateLimitOrder", accounts: ["keeper", "apiKeeper", "owner", "perpetuals", "pool", "position", "positionRequest", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount"], hasArgs: true },
  "90e47225a5f26f65": { name: "instantUpdateTpsl", accounts: ["keeper", "apiKeeper", "owner", "perpetuals", "pool", "position", "positionRequest", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "eventAuthority", "program"], hasArgs: true },
  "6d9d37a908510476": { name: "getAddLiquidityAmountAndFee2", accounts: ["perpetuals", "pool", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "lpTokenMint"], hasArgs: true },
  "b73b486edff3968e": { name: "getRemoveLiquidityAmountAndFee2", accounts: ["perpetuals", "pool", "custody", "custodyDovesPriceAccount", "custodyPythnetPriceAccount", "lpTokenMint"], hasArgs: true },
  "c1d20df971951d54": { name: "getAssetsUnderManagement2", accounts: ["perpetuals", "pool"], hasArgs: true },
  "99b741417121f92d": { name: "borrowFromCustody", accounts: ["owner", "perpetuals", "pool", "custody", "transferAuthority", "borrowPosition", "custodyTokenAccount", "userTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "d3dbb7def84a051a": { name: "repayToCustody", accounts: ["owner", "perpetuals", "pool", "custody", "borrowPosition", "custodyTokenAccount", "userTokenAccount", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "1102c3be4c10ee4a": { name: "depositCollateralForBorrows", accounts: ["owner", "perpetuals", "pool", "custody", "transferAuthority", "borrowPosition", "collateralTokenAccount", "userTokenAccount", "lpTokenMint", "tokenProgram", "systemProgram", "eventAuthority", "program"], hasArgs: true },
  "75a03c52ede92eb6": { name: "withdrawCollateralForBorrows", accounts: ["owner", "perpetuals", "pool", "custody", "transferAuthority", "borrowPosition", "collateralTokenAccount", "userTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "ebc91185ea4854d2": { name: "liquidateBorrowPosition", accounts: ["signer", "perpetuals", "pool", "custody", "transferAuthority", "borrowPosition", "collateralTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "faa60d4a61cc82d1": { name: "partialLiquidateBorrowPosition", accounts: ["signer", "perpetuals", "pool", "custody", "transferAuthority", "borrowPosition", "collateralTokenAccount", "lpTokenMint", "tokenProgram", "eventAuthority", "program"], hasArgs: true },
  "cce291cde825038c": { name: "closeBorrowPosition", accounts: ["owner", "borrowPosition", "systemProgram", "eventAuthority", "program"], hasArgs: true },
};

type Field = "u64" | "i64" | "bool" | "side" | "requestType" | "opt-u64" | "opt-bool";
type Value = bigint | boolean | string | null;

/** Argument layouts this module decodes; everything else with arguments is named but reported as undecoded. */
const LAYOUTS: Record<string, Array<[string, Field]>> = {
  instantIncreasePosition: [["sizeUsdDelta", "u64"], ["collateralTokenDelta", "opt-u64"], ["side", "side"], ["priceSlippage", "u64"], ["requestTime", "i64"]],
  createIncreasePositionMarketRequest: [["sizeUsdDelta", "u64"], ["collateralTokenDelta", "u64"], ["side", "side"], ["priceSlippage", "u64"], ["jupiterMinimumOut", "opt-u64"], ["counter", "u64"]],
  instantCreateLimitOrder: [["sizeUsdDelta", "u64"], ["collateralTokenDelta", "u64"], ["side", "side"], ["triggerPrice", "u64"], ["triggerAboveThreshold", "bool"], ["counter", "u64"], ["requestTime", "i64"]],
  instantDecreasePosition: [["collateralUsdDelta", "u64"], ["sizeUsdDelta", "u64"], ["priceSlippage", "u64"], ["entirePosition", "opt-bool"], ["requestTime", "i64"]],
  instantDecreasePosition2: [["collateralUsdDelta", "u64"], ["sizeUsdDelta", "u64"], ["priceSlippage", "u64"], ["entirePosition", "opt-bool"], ["requestTime", "i64"], ["counter", "u64"]],
  createDecreasePositionMarketRequest: [["collateralUsdDelta", "u64"], ["sizeUsdDelta", "u64"], ["priceSlippage", "u64"], ["jupiterMinimumOut", "opt-u64"], ["entirePosition", "opt-bool"], ["counter", "u64"]],
  createDecreasePositionRequest2: [["collateralUsdDelta", "u64"], ["sizeUsdDelta", "u64"], ["requestType", "requestType"], ["priceSlippage", "opt-u64"], ["jupiterMinimumOut", "opt-u64"], ["triggerPrice", "opt-u64"], ["triggerAboveThreshold", "opt-bool"], ["entirePosition", "opt-bool"], ["counter", "u64"]],
  instantCreateTpsl: [["collateralUsdDelta", "u64"], ["sizeUsdDelta", "u64"], ["triggerPrice", "u64"], ["triggerAboveThreshold", "bool"], ["entirePosition", "bool"], ["counter", "u64"], ["requestTime", "i64"]],
  instantUpdateLimitOrder: [["sizeUsdDelta", "u64"], ["triggerPrice", "u64"], ["requestTime", "i64"]],
  instantUpdateTpsl: [["sizeUsdDelta", "u64"], ["triggerPrice", "u64"], ["requestTime", "i64"]],
  updateDecreasePositionRequest2: [["sizeUsdDelta", "u64"], ["triggerPrice", "u64"]],
  instantIncreasePositionPreSwap: [["amountIn", "u64"], ["minAmountOut", "u64"]],
};

const ACTIONS: Record<string, PerpAction> = {
  instantIncreasePosition: "INCREASE",
  createIncreasePositionMarketRequest: "INCREASE",
  instantCreateLimitOrder: "LIMIT_ORDER",
  instantDecreasePosition: "DECREASE",
  instantDecreasePosition2: "DECREASE",
  createDecreasePositionMarketRequest: "DECREASE",
  createDecreasePositionRequest2: "DECREASE",
  instantCreateTpsl: "TAKE_PROFIT_STOP_LOSS",
  instantUpdateLimitOrder: "UPDATE_LIMIT_ORDER",
  instantUpdateTpsl: "UPDATE_TPSL",
  updateDecreasePositionRequest2: "UPDATE_DECREASE_REQUEST",
};

function readArgs(data: Uint8Array, layout: Array<[string, Field]>): Record<string, Value> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const need = (n: number) => {
    if (o + n > data.length) throw new RangeError("instruction data too short");
  };
  const u8 = () => {
    need(1);
    return data[o++];
  };
  const bool = () => {
    const v = u8();
    if (v > 1) throw new RangeError("invalid bool");
    return v === 1;
  };
  const u64 = () => {
    need(8);
    const v = view.getBigUint64(o, true);
    o += 8;
    return v;
  };
  const i64 = () => {
    need(8);
    const v = view.getBigInt64(o, true);
    o += 8;
    return v;
  };
  const option = <T>(read: () => T): T | null => {
    const tag = u8();
    if (tag > 1) throw new RangeError("invalid option");
    return tag === 1 ? read() : null;
  };
  const out: Record<string, Value> = {};
  for (const [name, field] of layout) {
    if (field === "u64") out[name] = u64();
    else if (field === "i64") out[name] = i64();
    else if (field === "bool") out[name] = bool();
    else if (field === "opt-u64") out[name] = option(u64);
    else if (field === "opt-bool") out[name] = option(bool);
    else if (field === "side") {
      const v = u8();
      if (v > 2) throw new RangeError("invalid side");
      out[name] = v === 1 ? "LONG" : v === 2 ? "SHORT" : null;
    } else {
      const v = u8();
      if (v > 1) throw new RangeError("invalid request type");
      out[name] = v === 0 ? "MARKET" : "TRIGGER";
    }
  }
  return out;
}

const usd = (micro: bigint) => `$${formatRawAmount(micro, USD_DECIMALS)}`;
const big = (v: Value): bigint | null => (typeof v === "bigint" ? v : null);

/**
 * Side and collateral custody of a position, recovered from its address. The program derives the address from
 * owner, pool, custody, collateral custody and the side byte, so exactly one combination reproduces it. When the
 * instruction does not name the collateral custody (e.g. instantUpdateLimitOrder), each of the pool's custodies is
 * tried in turn.
 */
function positionFromAddress(owner: string, custody: string, collateralCustody: string | null, position: string): { side: "LONG" | "SHORT"; collateralCustody: string } | null {
  const program = new PublicKey(JUPITER_PERPS_PROGRAM_ID);
  const candidates = collateralCustody ? [collateralCustody] : Object.keys(JLP_CUSTODIES);
  for (const collateral of candidates) {
    for (const [byte, side] of [[1, "LONG"], [2, "SHORT"]] as const) {
      const seeds = [Buffer.from("position"), new PublicKey(owner).toBuffer(), new PublicKey(JLP_POOL).toBuffer(), new PublicKey(custody).toBuffer(), new PublicKey(collateral).toBuffer(), Buffer.from([byte])];
      if (PublicKey.findProgramAddressSync(seeds, program)[0].toBase58() === position) return { side, collateralCustody: collateral };
    }
  }
  return null;
}

/**
 * A floor on leverage: size ÷ an upper bound on the input's dollar value, floored to one decimal.
 * Stablecoins count at $1. The traded asset itself, put into a LONG, counts at the order's own worst price (an
 * increase fills at or below it; a long limit order with triggerAboveThreshold false fills at or below its trigger).
 * Fees only shrink collateral, so the real leverage is at least this. Anything else gives no bound.
 */
type Valued = Pick<PerpOrder, "action" | "side" | "market" | "input" | "priceLimitMicroUsd" | "priceLimitUnbounded" | "triggerPriceMicroUsd" | "triggerAboveThreshold">;

/**
 * An upper bound on the dollar value of what an increase or limit order puts in, micro-USD. `exact` when the input
 * is a stablecoin counted at $1; otherwise the traded asset put into a LONG, at the order's own worst price. null when
 * the bytes give no bound (another asset, a short paid in the traded asset, no price limit).
 */
export function inputUsdBound(order: Valued): { usdMicro: bigint; exact: boolean; basis: string } | null {
  if (!order.input?.mint || (order.action !== "INCREASE" && order.action !== "LIMIT_ORDER")) return null;
  const mint = BY_MINT[order.input.mint];
  if (!mint) return null;
  const amount = BigInt(order.input.amountRaw);
  if (mint.stable) return { usdMicro: (amount * 10n ** BigInt(USD_DECIMALS)) / 10n ** BigInt(mint.decimals), exact: true, basis: `${mint.asset} input counted at $1` };
  if (order.side !== "LONG" || order.market !== mint.asset) return null;
  const price =
    order.action === "INCREASE" && order.priceLimitMicroUsd !== null && order.priceLimitUnbounded === false
      ? BigInt(order.priceLimitMicroUsd)
      : order.action === "LIMIT_ORDER" && order.triggerAboveThreshold === false && order.triggerPriceMicroUsd !== null
        ? BigInt(order.triggerPriceMicroUsd)
        : null;
  if (price === null) return null;
  return { usdMicro: (amount * price) / 10n ** BigInt(mint.decimals), exact: false, basis: `${mint.asset} input valued at the order's worst price ${usd(price)}` };
}

export function leverageFloor(order: Valued & Pick<PerpOrder, "sizeUsdMicro">): { atLeast: string; basis: string } | null {
  if (order.sizeUsdMicro === null) return null;
  const bound = inputUsdBound(order);
  if (!bound || bound.usdMicro <= 0n) return null;
  const tenths = (BigInt(order.sizeUsdMicro) * 10n) / bound.usdMicro;
  return { atLeast: `${tenths / 10n}.${tenths % 10n}`, basis: bound.basis };
}

/** First 8 bytes of every Anchor event CPI: Anchor's EVENT_IX_TAG 0x1d9acb512ea545e4 (sha256("anchor:event")[..8]) in little-endian. */
export const ANCHOR_EVENT_TAG = "e445a52e51cb9a1d";
let eventAuthority: string | null = null;
/** The Perps program's event authority, PDA of ["__event_authority"] (Anchor's emit_cpi! convention). */
export function perpsEventAuthority(): string {
  eventAuthority ??= PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], new PublicKey(JUPITER_PERPS_PROGRAM_ID))[0].toBase58();
  return eventAuthority;
}

export interface PerpsDecode {
  /** e.g. "jupiterPerps:instantIncreasePosition". */
  type: string;
  parsed: boolean;
  accountNames: string[];
  info: Record<string, string | null>;
  order: Omit<PerpOrder, "instruction" | "cpi" | "inputInstruction"> | null;
}

/**
 * Decodes one Jupiter Perpetuals instruction. Returns null for an unknown discriminator (the caller lists it as
 * undecoded). Arguments that fail to parse leave the instruction named but `parsed: false`, never partly guessed.
 */
export function decodeJupiterPerps(data: Uint8Array, accounts: Array<string | null>): PerpsDecode | null {
  if (data.length < 8) return null;
  const tag = Buffer.from(data.subarray(0, 8)).toString("hex");
  // Anchor's emit_cpi!: the program logs an event by calling itself with its event-authority PDA as the only account
  // and signer. Only the program can sign for that PDA, so this is a log line, never an order.
  if (tag === ANCHOR_EVENT_TAG) {
    if (data.length < 16 || accounts.length !== 1 || accounts[0] !== perpsEventAuthority()) return null;
    return { type: "jupiterPerps:event", parsed: true, accountNames: ["eventAuthority"], info: { event: Buffer.from(data.subarray(8, 16)).toString("hex") }, order: null };
  }
  const spec = JUPITER_PERPS_IX[tag];
  if (!spec) return null;
  const type = `jupiterPerps:${spec.name}`;
  const layout = LAYOUTS[spec.name];
  if (!layout) return { type, parsed: !spec.hasArgs, accountNames: spec.accounts, info: {}, order: null };

  let args: Record<string, Value>;
  try {
    args = readArgs(data, layout);
  } catch {
    return { type, parsed: false, accountNames: spec.accounts, info: {}, order: null };
  }
  const at = (role: string) => {
    const i = spec.accounts.indexOf(role);
    return i >= 0 ? (accounts[i] ?? null) : null;
  };

  if (spec.name === "instantIncreasePositionPreSwap") {
    const paid = JLP_CUSTODIES[at("receivingCustody") ?? ""];
    const got = JLP_CUSTODIES[at("dispensingCustody") ?? ""];
    const info = {
      amountIn: String(args.amountIn),
      inputMint: paid?.mint ?? null,
      minAmountOut: String(args.minAmountOut),
      collateralMint: got?.mint ?? null,
    };
    return { type, parsed: true, accountNames: spec.accounts, info, order: null };
  }

  const action = ACTIONS[spec.name];
  const owner = at("owner");
  const custodyKey = at("custody");
  let collateralKey = at("collateralCustody");
  const position = at("position");
  const custody = custodyKey ? JLP_CUSTODIES[custodyKey] : undefined;

  let side: PerpOrder["side"] = null;
  let sideSource: PerpOrder["sideSource"] = null;
  if (typeof args.side === "string") {
    side = args.side as "LONG" | "SHORT";
    sideSource = "instruction";
  } else if (owner && custodyKey && position) {
    const found = positionFromAddress(owner, custodyKey, collateralKey, position);
    if (found) {
      side = found.side;
      sideSource = "position-account";
      collateralKey = found.collateralCustody;
    }
  }
  const collateral = collateralKey ? JLP_CUSTODIES[collateralKey] : undefined;

  const priceLimit = big(args.priceSlippage ?? null);
  const buying = (action === "INCREASE" && side === "LONG") || (action === "DECREASE" && side === "SHORT");
  const selling = (action === "INCREASE" && side === "SHORT") || (action === "DECREASE" && side === "LONG");
  const priceLimitUnbounded = priceLimit === null ? null : buying ? priceLimit === U64_MAX : selling ? priceLimit === 0n : null;

  let input: PerpOrder["input"] = null;
  const tokenDelta = big(args.collateralTokenDelta ?? null);
  if (tokenDelta !== null) {
    // instantIncreasePosition takes the collateral token itself; request and limit orders name their input mint.
    const mint = spec.name === "instantIncreasePosition" ? (collateral?.mint ?? null) : at("inputMint");
    input = { mint, amountRaw: tokenDelta.toString(), source: "collateralTokenDelta" };
  }

  const receivingAccount = at("receivingAccount");
  const desiredMint = at("desiredMint");
  const tokenProgram = at("tokenProgram");
  let receivingAccountIsOwnerAta: boolean | null = null;
  if (receivingAccount && desiredMint && owner && tokenProgram) {
    try {
      receivingAccountIsOwnerAta = getAssociatedTokenAddressSync(new PublicKey(desiredMint), new PublicKey(owner), true, new PublicKey(tokenProgram)).toBase58() === receivingAccount;
    } catch {
      receivingAccountIsOwnerAta = null;
    }
  }

  const size = big(args.sizeUsdDelta ?? null);
  const trigger = big(args.triggerPrice ?? null);
  const entire = args.entirePosition;
  const order: PerpsDecode["order"] = {
    kind: "perp-order",
    venue: "jupiter-perps",
    instructionName: spec.name,
    action,
    owner,
    market: custody && !custody.stable ? custody.asset : null,
    marketCustody: custodyKey,
    side,
    sideSource,
    collateralAsset: collateral?.asset ?? null,
    sizeUsdMicro: size === null ? null : size.toString(),
    collateralUsdDeltaMicro: big(args.collateralUsdDelta ?? null)?.toString() ?? null,
    entirePosition: typeof entire === "boolean" ? entire : null,
    input,
    priceLimitMicroUsd: priceLimit === null ? null : priceLimit.toString(),
    priceLimitUnbounded,
    priceReference: null,
    triggerPriceMicroUsd: trigger === null ? null : trigger.toString(),
    triggerAboveThreshold: typeof args.triggerAboveThreshold === "boolean" ? args.triggerAboveThreshold : null,
    receivingAccount,
    desiredMint,
    receivingAccountIsOwnerAta,
    leverageAtLeast: null,
    leverageBasis: null,
  };
  const floor = leverageFloor(order);
  if (floor) {
    order.leverageAtLeast = floor.atLeast;
    order.leverageBasis = floor.basis;
  }
  return { type, parsed: true, accountNames: spec.accounts, info: perpInfo(order), order };
}

/** Human-readable fields for the instruction list (the order record keeps the raw values). */
export function perpInfo(o: Omit<PerpOrder, "instruction" | "cpi" | "inputInstruction">): Record<string, string | null> {
  const inputMint = o.input?.mint ? BY_MINT[o.input.mint] : undefined;
  return {
    action: o.action,
    market: o.market,
    side: o.side,
    collateral: o.collateralAsset,
    size: o.sizeUsdMicro === null ? null : usd(BigInt(o.sizeUsdMicro)),
    entirePosition: o.entirePosition === null ? null : String(o.entirePosition),
    input: o.input ? (inputMint ? `${formatRawAmount(BigInt(o.input.amountRaw), inputMint.decimals)} ${inputMint.asset}` : `${o.input.amountRaw} raw of ${o.input.mint ?? "an unresolved mint"}`) : null,
    priceLimit: o.priceLimitMicroUsd === null ? null : o.priceLimitUnbounded ? "none (accepts any price)" : usd(BigInt(o.priceLimitMicroUsd)),
    triggerPrice: o.triggerPriceMicroUsd === null ? null : usd(BigInt(o.triggerPriceMicroUsd)),
    leverageAtLeast: o.leverageAtLeast === null ? null : `${o.leverageAtLeast}x`,
    receivingAccountIsOwnerAta: o.receivingAccountIsOwnerAta === null ? null : String(o.receivingAccountIsOwnerAta),
  };
}

/**
 * An `instantIncreasePosition` with no collateral amount takes what the `instantIncreasePositionPreSwap` before it
 * swapped in (Jupiter's API builds the pair when the input is not the collateral token). Links the two so the order
 * knows its input, then values it again. Only top-level instructions of one transaction are linked.
 */
type LinkableInstruction = { index: number; programId?: string; type: string; parsed: boolean; info: Record<string, string | null>; accounts: Array<{ name: string; address: string | null }> };

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

/**
 * The pre-swap that funds an instantIncreasePosition, or null. The program takes the increase's collateral as the
 * change in `fundingAccount` since setTokenLedger recorded it, so the pre-swap's amount is the input only when the
 * whole chain is exactly setTokenLedger → pre-swap → increase: the same token account and ledger throughout, the
 * same owner, the pre-swap paying into the increase's collateral custody, and nothing else in between that could
 * add to that account (compute-budget instructions aside). Anything else leaves the input unknown.
 */
function fundingPreSwap(o: PerpOrder, instructions: LinkableInstruction[], used: Set<number>): LinkableInstruction | null {
  const acct = (i: LinkableInstruction | undefined, name: string) => i?.accounts.find((a) => a.name === name)?.address ?? null;
  const increase = instructions.find((i) => i.index === o.instruction && i.type === "jupiterPerps:instantIncreasePosition");
  const funding = acct(increase, "fundingAccount");
  const ledger = acct(increase, "tokenLedger");
  const collateralCustody = acct(increase, "collateralCustody");
  if (!increase || !funding || !ledger || !collateralCustody || !o.owner) return null;
  const before = instructions.filter((i) => i.index < o.instruction && i.programId !== COMPUTE_BUDGET).sort((a, b) => b.index - a.index);
  const [swap, set] = before;
  if (!swap || !set || used.has(swap.index)) return null;
  if (swap.type !== "jupiterPerps:instantIncreasePositionPreSwap" || !swap.parsed || !swap.info.amountIn) return null;
  if (acct(swap, "owner") !== o.owner || acct(swap, "receivingAccount") !== funding || acct(swap, "dispensingCustody") !== collateralCustody) return null;
  if (set.type !== "jupiterPerps:setTokenLedger" || acct(set, "tokenLedger") !== ledger || acct(set, "tokenAccount") !== funding) return null;
  return swap;
}

export function linkPreSwaps(orders: Array<PerpOrder | { kind: string }>, instructions: LinkableInstruction[]): void {
  const used = new Set<number>();
  for (const order of orders) {
    if (order.kind !== "perp-order") continue;
    const o = order as PerpOrder;
    if (o.cpi || o.instructionName !== "instantIncreasePosition" || o.input !== null) continue;
    const swap = fundingPreSwap(o, instructions, used);
    if (!swap?.info.amountIn) continue;
    used.add(swap.index);
    o.input = { mint: swap.info.inputMint ?? null, amountRaw: swap.info.amountIn, source: "preSwapAmountIn" };
    o.inputInstruction = swap.index;
    const floor = leverageFloor(o);
    o.leverageAtLeast = floor?.atLeast ?? null;
    o.leverageBasis = floor?.basis ?? null;
    const target = instructions.find((i) => i.index === o.instruction && i.type === "jupiterPerps:instantIncreasePosition");
    if (target) Object.assign(target.info, perpInfo(o));
  }
}
