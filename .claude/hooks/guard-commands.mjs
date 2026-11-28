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
// `anchor test` deploys every workspace program to the configured cluster unless that cluster is a
// local validator Anchor starts itself; `anchor run` runs arbitrary [scripts] from Anchor.toml.
const ANCHOR_TEST = /\banchor(?![\w-])[^|;&\n]*?\stest(?![\w-])/;
const ANCHOR_RUN = /\banchor(?![\w-])[^|;&\n]*?\srun\s+(\S+)/;

/** The [provider] cluster of the Anchor.toml the command would use (cwd, a `cd <dir>` in it, or guard/). */
function anchorTomlCluster(cmd, cwd) {
  const dirs = [];
  const cd = cmd.match(/(?:^|[;&|]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/);
  if (cd) dirs.push(resolve(cwd, cd[1].replace(/^["']|["']$/g, "")));
  dirs.push(cwd, resolve(cwd, "guard"));
  for (const dir of dirs) {
    try {
      const toml = readFileSync(resolve(dir, "Anchor.toml"), "utf8");
      const provider = toml.split(/^\[/m).find((s) => s.startsWith("provider]")) ?? "";
      const m = provider.match(/^\s*cluster\s*=\s*["']([^"']+)["']/m);
      if (m) return m[1];
    } catch {
      /* no Anchor.toml here */
    }
  }
  return null;
}

/** Anchor action that changes on-chain state, with the cluster it targets. */
function anchorAction(cmd, cwd) {
  const explicit = cmd.match(/--provider\.cluster(?:\s+|=)(\S+)/)?.[1] ?? null;
  const cluster = explicit ?? anchorTomlCluster(cmd, cwd);
  const w = cmd.match(ANCHOR_WRITE);
  if (w) return { action: `anchor ${w[1]}`, cluster };
  const local = cluster === null || /^(localnet|localhost|http:\/\/(127\.0\.0\.1|localhost))/i.test(cluster);
  if (ANCHOR_TEST.test(cmd) && (!local || /--skip-local-validator\b/.test(cmd))) {
    return { action: "anchor test (it deploys the workspace programs before testing)", cluster };
  }
  const r = cmd.match(ANCHOR_RUN);
  if (r) return { action: `anchor run ${r[1]} (a script from Anchor.toml)`, cluster };
  return null;
}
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

function chainDecision(cmd, cwd) {
  let action = null;
  let configured = null; // cluster from Anchor.toml when the command does not state one
  const s = cmd.match(SOLANA_WRITE);
  if (s) action = `solana ${s[1]}`;
  if (!action) {
    const a = anchorAction(cmd, cwd);
    if (a) {
      action = a.action;
      configured = a.cluster;
    }
  }
  const sub = splSubcommand(cmd);
  if (!action && sub && !SPL_READONLY.has(sub)) action = `spl-token ${sub}`;
  if (!action && SCRIPT_WRITE.test(cmd)) action = "a script that signs transactions with a local keypair";
  if (!action) return null;
  if (MAINNET.test(cmd) || (configured && /mainnet/i.test(configured))) {
    return { decision: "deny", reason: `${action} on mainnet is not run from a Claude session. Presign Guard is unaudited and devnet-only; mainnet transactions are signed by the user, outside Claude.` };
  }
  const where = NON_MAINNET.test(cmd)
    ? "a non-mainnet cluster"
    : configured
      ? `${configured} (the cluster in Anchor.toml)`
      : "the CLI's default cluster, which is not stated in the command and could be mainnet";
  return { decision: "ask", reason: `${action} changes on-chain state on ${where}. Confirm the cluster and the keypair before allowing it.` };
}

/** `git [global options] push [args]`: global options (-C dir, -c k=v, --git-dir=…) and the push arguments, quotes removed. */
function parseGitPush(cmd) {
  for (const part of cmd.split(/\|\||&&|[|;&\n]/)) {
    const tokens = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""));
    const g = tokens.findIndex((t) => /(^|[\\/])git(\.exe)?$/i.test(t));
    if (g === -1) continue;
    let i = g + 1;
    let dir = null;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      if (tokens[i] === "-C") dir = tokens[++i] ?? null;
      else if (tokens[i] === "-c") i++;
      i++;
    }
    if (tokens[i] === "push") return { dir, args: tokens.slice(i + 1) };
  }
  return null;
}

const PROTECTED = /^(\+)?((refs\/heads\/)?(main|master)|[^:]*:(refs\/heads\/)?(main|master))$/;

function deployDecision(cmd, cwd) {
  if (/\bvercel\b[^|;&]*(--prod\b|--production\b|\bpromote\b|\brollback\b|\benv\s+(add|rm|remove|pull)\b|\bdomains?\s+(add|rm|remove)\b|\balias\b)/.test(cmd)) {
    return { decision: "ask", reason: "This changes a Vercel production deployment, its domains or its environment. Production serves presign-app.vercel.app (mainnet)." };
  }
  if (/\bgh\s+pr\s+merge\b/.test(cmd)) {
    return { decision: "ask", reason: "Merging a pull request into main deploys both Vercel production projects (main has no branch protection)." };
  }
  const push = parseGitPush(cmd);
  if (push) {
    const flags = push.args.filter((a) => a.startsWith("-"));
    const positional = push.args.filter((a, i) => !a.startsWith("-") && !/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(push.args[i - 1] ?? ""));
    const reachesMain = "This push reaches main, which deploys both Vercel production projects at once (presign-app = mainnet). Run CI first and confirm.";
    if (flags.some((f) => /^(-f|--force|--force-with-lease|--force-if-includes)(=|$)/.test(f) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f))) return { decision: "ask", reason: "A force push rewrites published history." };
    if (flags.some((f) => /^(--all|--mirror|--branches)$/.test(f))) return { decision: "ask", reason: `It pushes every branch, including main. ${reachesMain}` };
    const refspecs = positional.slice(1);
    if (refspecs.some((r) => PROTECTED.test(r))) return { decision: "ask", reason: reachesMain };
    // No refspec, or HEAD / @: the push publishes the current branch of the directory git runs in.
    if (refspecs.length === 0 || refspecs.some((r) => r === "HEAD" || r === "@")) {
      const branch = currentBranch(push.dir ? resolve(cwd, push.dir) : cwd);
      if (branch === "main" || branch === "master" || branch === null) {
        return { decision: "ask", reason: branch === null ? "The branch this push would publish could not be determined; it may be main. Confirm." : reachesMain };
      }
    }
  }
  return null;
}

export function decide(input) {
  const tool = input?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return null;
  const cmd = String(input?.tool_input?.command ?? "");
  const cwd = input?.cwd ?? process.cwd();
  const verdict = chainDecision(cmd, cwd) ?? deployDecision(cmd, cwd);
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
