#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell: keeps value-moving and production-changing commands
// behind the user.
//   deny: Solana / Anchor / spl-token state changes aimed at mainnet
//   ask:  the same on devnet, testnet, localnet or an unstated cluster; `vercel --prod`, promote,
//         rollback and env changes; pushes or merges that reach main (main deploys production)
// Read-only commands (balance, account, confirm, program show, …) pass untouched.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The subcommand is found anywhere after the program name within one command of a chain, so
// flags before it (`solana -um program deploy`, `anchor --provider.cluster devnet deploy`) do not hide it.
const SOLANA_WRITE = /\bsolana(?![\w-])[^|;&\n]*?\s(transfer|program\s+(deploy|close|set-upgrade-authority|set-buffer-authority|write-buffer|extend|upgrade|migrate)|create-(stake|vote|nonce|address-lookup-table)[\w-]*|delegate-stake|deactivate-stake|withdraw-stake|split-stake|merge-stake|stake-authorize|stake-set-lockup|withdraw-from-nonce-account|authorize-nonce-account|new-nonce|vote-[\w-]+|close-vote-account|withdraw-from-vote-account|address-lookup-table\s+(create|extend|freeze|deactivate|close))(?![\w-])/;
const ANCHOR_WRITE = /\banchor(?![\w-])[^|;&\n]*?\s(deploy|upgrade|migrate|idl\s+(init|upgrade|set-authority|erase-authority|close|write-buffer|set-buffer))(?![\w-])/;
const SPL_READONLY = new Set(["accounts", "account-info", "address", "balance", "display", "supply", "help"]);
const CLUSTER_WORDS = new Set(["mainnet-beta", "mainnet", "devnet", "testnet", "localhost", "m", "d", "t", "l"]);

/** First lowercase word after `spl-token` that is not a flag or a cluster name: the subcommand. */
function splSubcommand(cmd) {
  const m = cmd.match(/\bspl-token(?![\w-])([^|;&\n]*)/);
  if (!m) return null;
  for (const tok of m[1].trim().split(/\s+/)) {
    if (!tok || tok.startsWith("-") || CLUSTER_WORDS.has(tok)) continue;
    if (/^[a-z][a-z0-9-]*$/.test(tok)) return tok;
  }
  return null;
}
// Squads, Presign Guard demos and other scripts that sign with a local keypair.
const SCRIPT_WRITE = /\bnpm\s+run\s+demo:guard\b|scripts[\\/]devnet[\\/]/;

const MAINNET = /mainnet|(^|\s)-u\s*m(\s|$)|--url\s+m(\s|$)|--url\s*=\s*m(\s|$)|--provider\.cluster\s+mainnet|api\.mainnet-beta/i;
const NON_MAINNET = /devnet|testnet|localnet|localhost|127\.0\.0\.1|(^|\s)-u\s*[dtl](\s|$)|--url\s+[dtl](\s|$)/i;

function currentBranch(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch {
    return null;
  }
}

function chainDecision(cmd) {
  let action = null;
  const s = cmd.match(SOLANA_WRITE);
  if (s) action = `solana ${s[1]}`;
  const a = cmd.match(ANCHOR_WRITE);
  if (!action && a) action = `anchor ${a[1]}`;
  const sub = splSubcommand(cmd);
  if (!action && sub && !SPL_READONLY.has(sub)) action = `spl-token ${sub}`;
  if (!action && SCRIPT_WRITE.test(cmd)) action = "a script that signs transactions with a local keypair";
  if (!action) return null;
  if (MAINNET.test(cmd)) {
    return { decision: "deny", reason: `${action} on mainnet is not run from a Claude session. Presign Guard is unaudited and devnet-only; mainnet transactions are signed by the user, outside Claude.` };
  }
  const where = NON_MAINNET.test(cmd) ? "a non-mainnet cluster" : "the CLI's default cluster, which is not stated in the command and could be mainnet";
  return { decision: "ask", reason: `${action} changes on-chain state on ${where}. Confirm the cluster and the keypair before allowing it.` };
}

function deployDecision(cmd, cwd) {
  if (/\bvercel\b[^|;&]*(--prod\b|--production\b|\bpromote\b|\brollback\b|\benv\s+(add|rm|remove|pull)\b|\bdomains?\s+(add|rm|remove)\b|\balias\b)/.test(cmd)) {
    return { decision: "ask", reason: "This changes a Vercel production deployment, its domains or its environment. Production serves presign-app.vercel.app (mainnet)." };
  }
  if (/\bgh\s+pr\s+merge\b/.test(cmd)) {
    return { decision: "ask", reason: "Merging a pull request into main deploys both Vercel production projects (main has no branch protection)." };
  }
  const push = cmd.match(/\bgit\s+(?:-\S+\s+)*push\b([^|;&]*)/);
  if (push) {
    const args = push[1];
    if (/(^|\s)(-f|--force|--force-with-lease)\b/.test(args)) return { decision: "ask", reason: "A force push rewrites published history." };
    const explicitMain = /(^|[\s:+])(refs\/heads\/)?(main|master)(\s|$)/.test(args);
    const refspecGiven = args.trim().split(/\s+/).filter((x) => x && !x.startsWith("-")).length >= 2;
    const branch = currentBranch(cwd);
    if (explicitMain || (!refspecGiven && (branch === "main" || branch === "master"))) {
      return { decision: "ask", reason: "This push reaches main, which deploys both Vercel production projects at once (presign-app = mainnet). Run CI first and confirm." };
    }
  }
  return null;
}

export function decide(input) {
  const tool = input?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return null;
  const cmd = String(input?.tool_input?.command ?? "");
  const verdict = chainDecision(cmd) ?? deployDecision(cmd, input?.cwd ?? process.cwd());
  if (!verdict) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: verdict.decision,
      permissionDecisionReason: `Presign command guard: ${verdict.reason}`,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const raw = readFileSync(0, "utf8");
  const out = decide(raw.trim() ? JSON.parse(raw) : {});
  if (out) process.stdout.write(JSON.stringify(out));
}
