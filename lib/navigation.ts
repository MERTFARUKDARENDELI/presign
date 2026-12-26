/**
 * Presign's information architecture: every page and feature, grouped by the problem a person comes
 * to solve rather than by module. The header menu, the homepage and the footer all read this one
 * list, so a feature is never reachable from one place and missing from another.
 * tests/unit/navigation.test.ts checks that every link points to a real page (and, for a #hash, to
 * a real section of it), and that every page is listed.
 */

/** What someone needs before they can use a feature. Shown as text next to the link. */
export type WalletNeed = "none" | "optional" | "required";

export interface NavItem {
  href: string;
  label: string;
  description: string;
  wallet?: WalletNeed;
  /** Availability that must not be missed (devnet only, preview…), shown as text. */
  note?: string;
}

export interface NavGroup {
  id: "sign" | "multisig" | "tokens" | "history" | "build";
  title: string;
  summary: string;
  items: NavItem[];
}

export const WALLET_NEED_LABEL: Record<WalletNeed, string> = {
  none: "No wallet needed",
  optional: "Wallet optional",
  required: "Needs your wallet",
};

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "sign",
    title: "Check before you sign",
    summary: "See what a transaction or message does before your wallet signs it.",
    items: [
      { href: "/transaction", label: "Check a transaction", description: "Paste a signature or an unsigned transaction. Presign decodes it, simulates it and lists each risk with its evidence.", wallet: "none" },
      { href: "/private", label: "Private check", description: "The same check in your own browser, through your own RPC provider. The transaction is not sent to Presign.", wallet: "none", note: "First version" },
      { href: "/trade-guard", label: "Perps and prediction orders", description: "Trade Guard reads leverage, price limits and payouts from a perps or prediction-market order. Requests built from mainnet data, before and after, and a box for your own.", wallet: "none" },
      { href: "/demo/sign", label: "Pre-sign review with your wallet", description: "A demo dApp sends safe, risky, critical and unverifiable requests through the review your wallet would get.", wallet: "required" },
      { href: "/docs#extension", label: "Browser extension", description: "Shows Presign's review of a signing request on another site before the wallet opens.", note: "Developer preview" },
    ],
  },
  {
    id: "multisig",
    title: "Approve a multisig proposal",
    summary: "Know who controls what after a Squads proposal executes.",
    items: [
      { href: "/verify", label: "Verify a Squads proposal", description: "Paste a Squads link or address. Every instruction is decoded and simulated as the vault would run it.", wallet: "none" },
      { href: "/docs#presign-guard", label: "Presign Guard", description: "An on-chain delay and single-guardian veto for critical authorities. Paste a guard address in Verify to veto or execute.", note: "Devnet, unaudited" },
      { href: "/docs#policy", label: "Team policy", description: "Your own rules, such as allowed authority holders and a minimum time lock, checked on every proposal." },
      { href: "/case/drift", label: "The Drift exploit, replayed", description: "The exact transactions Drift's Security Council pre-signed, analyzed live.", wallet: "none" },
    ],
  },
  {
    id: "tokens",
    title: "Clean up a wallet",
    summary: "Find risky tokens and open approvals, and close what you no longer need.",
    items: [
      { href: "/dashboard", label: "Scan a wallet", description: "Scam and junk tokens, open delegations, Token-2022 risks and NFTs, for any address.", wallet: "optional" },
      { href: "/dashboard", label: "Burn & reclaim rent", description: "Close empty accounts, burn junk and revoke delegates. Presign builds and simulates each transaction; your wallet signs it.", wallet: "required" },
    ],
  },
  {
    id: "history",
    title: "Look back at past signatures",
    summary: "Check what a wallet has already signed.",
    items: [
      { href: "/dashboard", label: "Recent transactions", description: "A scanned wallet's latest signatures, with flagged memos and failures, each one click from a full analysis.", wallet: "optional" },
      { href: "/transaction", label: "Analyze a past signature", description: "Paste a transaction signature to see what it did and where assets went.", wallet: "none" },
    ],
  },
  {
    id: "build",
    title: "Build on Presign",
    summary: "The same engine for wallets, backends, AI agents and multisig teams.",
    items: [
      { href: "/docs#api", label: "HTTP API", description: "JSON in, JSON out: transactions, proposals, tokens and the pre-sign flow." },
      { href: "/docs#gate", label: "Gate for automated signers", description: "A fixed mapping from verdict to block, require_human_review or no_known_risk. No model involved." },
      { href: "/docs#mcp", label: "MCP server for AI agents", description: "Presign's checks as tools an agent calls before it signs." },
      { href: "/docs#watchtower", label: "Watchtower alerts", description: "Each new proposal's brief sent to your signers on the next poll." },
      { href: "/rules", label: "Rule catalog", description: "Every deterministic rule, what triggers it and how severe it is." },
    ],
  },
];

/** The guided demo: sample data through the real engine, no wallet. Offered next to the groups. */
export const DEMO_ITEM: NavItem = {
  href: "/demo",
  label: "Guided demo",
  description: "A sample wallet and a suspicious transaction through the real engine. Sample data, nothing on chain.",
  wallet: "none",
};

/** What the hosted Presign does with a visitor's data. Linked from the footer and from where a transaction is pasted. */
export const DATA_ITEM: NavItem = {
  href: "/your-data",
  label: "What happens to your data",
  description: "What Presign reads, who else sees it, how long it stays, and what it cannot keep private.",
};

/** Direct links in the desktop header: the four starting points. Everything else is one menu away. */
export const HEADER_LINKS: Array<{ href: string; label: string }> = [
  { href: "/transaction", label: "Check a transaction" },
  { href: "/verify", label: "Multisig" },
  { href: "/dashboard", label: "Wallet & tokens" },
  { href: "/docs", label: "Developers" },
];

/** Every distinct link in the architecture (page plus optional #section). */
export function allNavHrefs(): string[] {
  return [...new Set([...NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href)), DEMO_ITEM.href, DATA_ITEM.href, ...HEADER_LINKS.map((l) => l.href)])];
}

/** True when `pathname` is the page `href` points to (ignoring its #section) or one of its subpages. */
export function isCurrent(pathname: string | null, href: string): boolean {
  const page = href.split("#")[0];
  if (!pathname) return false;
  return page === "/" ? pathname === "/" : pathname === page || pathname.startsWith(`${page}/`);
}
