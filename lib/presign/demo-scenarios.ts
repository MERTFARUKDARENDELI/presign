/** Scenarios of the controlled demo dApp (shared by the page and the server builder). */
export const DEMO_SCENARIOS = ["safe-transaction", "medium-transaction", "high-transaction", "critical-transaction", "mismatch-transaction", "invalid-transaction", "safe-message", "suspicious-message"] as const;

export type DemoScenario = (typeof DEMO_SCENARIOS)[number];

/**
 * Whether the demo lets a real wallet sign this sample. On mainnet only the safe samples go to the wallet: the risky
 * ones stop at the review, so a real wallet never rehearses "sign anyway" on a CRITICAL request (audit 2026-10-18,
 * DEMO-MAINNET-001). On devnet the whole flow can be tried; only the safe memo can ever be submitted.
 */
export function demoWalletSignatureAllowed(scenario: DemoScenario, cluster: "mainnet-beta" | "devnet"): boolean {
  return cluster === "devnet" || scenario === "safe-transaction" || scenario === "safe-message";
}

export const DEMO_MAINNET_STOP = "On mainnet the demo stops here for risky samples: your real wallet is not asked to sign them, so \"sign anyway\" never becomes a habit. Switch Presign and your wallet to devnet to try the full flow.";

export const DEMO_SCENARIO_INFO: Record<DemoScenario, { label: string; expectation: string }> = {
  "safe-transaction": { label: "Safe transaction", expectation: "A memo: no significant issue expected." },
  "medium-transaction": { label: "Medium: memo with a lure link", expectation: "Warns; you can continue." },
  "high-transaction": { label: "High: token spending approval", expectation: "Recommends not signing; you can override once, explicitly." },
  "critical-transaction": { label: "Critical: unlimited approval + ownership transfer", expectation: "Strongly recommends not signing; override still possible." },
  "mismatch-transaction": { label: "Says one thing, does another", expectation: "The app declares a tiny swap; the simulation shows more SOL leaving." },
  "invalid-transaction": { label: "Malformed request", expectation: "Cannot be verified: no sign option." },
  "safe-message": { label: "Safe sign-in message", expectation: "Standard sign-in with nonce and expiry." },
  "suspicious-message": { label: "Suspicious message", expectation: "Names another site and mentions your seed phrase." },
};
