#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell: keeps value-moving and production-changing commands
// behind the user.
//   deny: Solana / Anchor / spl-token state changes aimed at mainnet
//   ask:  the same on devnet, testnet, localnet or an unstated cluster; `vercel --prod`, promote,
//         rollback and env changes; pushes or merges that reach main (main deploys production)
// Read-only commands (balance, account, confirm, program show, …) pass untouched.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The subcommand is found anywhere after the program name within one command of a chain, so
// flags before it (`solana -um program deploy`, `anchor --provider.cluster devnet deploy`) do not hide it.
const SOLANA_WRITE = /\bsolana(?![\w-])[^|;&\n]*?\s(transfer|program\s+(deploy|close|set-upgrade-authority|set-buffer-authority|write-buffer|extend|upgrade|migrate)|create-(stake|vote|nonce|address-lookup-table)[\w-]*|delegate-stake|deactivate-stake|withdraw-stake|split-stake|merge-stake|stake-authorize|stake-set-lockup|withdraw-from-nonce-account|authorize-nonce-account|new-nonce|vote-[\w-]+|close-vote-account|withdraw-from-vote-account|address-lookup-table\s+(create|extend|freeze|deactivate|close))(?![\w-])/;
const ANCHOR_WRITE = /\banchor(?![\w-])[^|;&\n]*?\s(deploy|upgrade|migrate|idl\s+(init|upgrade|set-authority|erase-authority|close|write-buffer|set-buffer))(?![\w-])/;
// `anchor test` deploys every workspace program to the configured cluster unless that cluster is a
// local validator Anchor starts itself; `anchor run` runs arbitrary [scripts] from Anchor.toml.
const ANCHOR_TEST = /\banchor(?![\w-])[^|;&\n]*?\stest(?![\w-])/;
const ANCHOR_RUN = /\banchor(?![\w-])[^|;&\n]*?\srun\s+(\S+)/;

/** [provider] cluster of an Anchor.toml, or null when the file is absent or has none. */
function clusterIn(dir) {
  try {
    const toml = readFileSync(resolve(dir, "Anchor.toml"), "utf8");
    const provider = toml.split(/^\[/m).find((s) => s.startsWith("provider]")) ?? "";
    return provider.match(/^\s*cluster\s*=\s*["']([^"']+)["']/m)?.[1] ?? "unknown (Anchor.toml has no provider cluster)";
  } catch {
    return null;
  }
}

/**
 * The cluster of the Anchor.toml the command would use. Like Anchor, it searches the directory the
 * command runs in (cwd, or a `cd <dir>` in the command) and then its parents; the repo's guard/
 * workspace is checked last. null = no Anchor.toml found, which callers treat as "not known local".
 */
function anchorTomlCluster(cmd, cwd) {
  const starts = [];
  const cd = cmd.match(/(?:^|[;&|]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/);
  if (cd) starts.push(resolve(cwd, cd[1].replace(/^["']|["']$/g, "")));
  starts.push(cwd);
  for (const start of starts) {
    for (let dir = start; ; dir = dirname(dir)) {
      const c = clusterIn(dir);
      if (c) return c;
      if (dirname(dir) === dir) break;
    }
  }
  return clusterIn(resolve(cwd, "guard"));
}

/** Anchor action that changes on-chain state, with the cluster it targets. */
function anchorAction(cmd, cwd) {
  const explicit = cmd.match(/--provider\.cluster(?:\s+|=)(\S+)/)?.[1] ?? null;
  const cluster = explicit ?? anchorTomlCluster(cmd, cwd);
  const w = cmd.match(ANCHOR_WRITE);
  if (w) return { action: `anchor ${w[1]}`, cluster };
  // Only a cluster that is plainly a local validator counts as local; unknown is not local.
  const local = cluster !== null && /^(localnet|localhost|http:\/\/(127\.0\.0\.1|localhost))/i.test(cluster);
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
    return { decision: "deny", reason: `${action} on mainnet is not run from a Claude session; mainnet transactions are signed by the user, outside Claude (and Presign Guard is unaudited, devnet-only).` };
  }
  const where = NON_MAINNET.test(cmd)
    ? "a non-mainnet cluster"
    : configured
      ? `${configured} (the cluster in Anchor.toml)`
      : "the CLI's default cluster, which is not stated in the command and could be mainnet";
  return { decision: "ask", reason: `${action} changes on-chain state on ${where}. Confirm the cluster and the keypair before allowing it.` };
}

/**
 * Splits one shell command into words the way POSIX sh does for quoting: '…' is literal, "…"
 * keeps \ escapes for " \ $ `, a backslash outside quotes escapes the next character, and
 * adjacent pieces join (ma"in" → main). A word is marked dynamic when the shell would still
 * change it: $ or ` outside single quotes, or an unquoted glob/brace character (* ? [ {) or a
 * leading ~ — `ma{in,}` expands to main.
 */
function shellWords(s) {
  const words = [];
  let cur = "";
  let dynamic = false;
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      cur += end === -1 ? s.slice(i + 1) : s.slice(i + 1, end);
      i = end === -1 ? s.length : end;
      inWord = true;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === "\\" && /["\\$`]/.test(s[j + 1] ?? "")) cur += s[++j];
        else {
          if (s[j] === "$" || s[j] === "`") dynamic = true;
          cur += s[j];
        }
      }
      i = j;
      inWord = true;
    } else if (c === "\\") {
      cur += s[++i] ?? "";
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push({ value: cur, dynamic });
      cur = "";
      dynamic = false;
      inWord = false;
    } else {
      if (c === "$" || c === "`" || c === "*" || c === "?" || c === "[" || c === "{" || (c === "~" && !inWord)) dynamic = true;
      cur += c;
      inWord = true;
    }
  }
  if (inWord) words.push({ value: cur, dynamic });
  return words;
}

// Built-in git commands (and git-lfs). Anything else is an alias or an external `git-<name>`
// program on PATH, which can do anything, a push included.
const GIT_BUILTINS = new Set("add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck gc get-tar-commit-id grep gui hash-object help index-pack init instaweb interpret-trailers lfs log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-index merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-refs patch-id prune prune-packed pull push range-diff read-tree rebase reflog refs remote repack replace request-pull rerere reset restore rev-list rev-parse revert rm send-email shortlog show show-branch show-index show-ref sparse-checkout stash status stripspace submodule switch symbolic-ref tag unpack-objects update-index update-ref update-server-info var verify-commit verify-pack verify-tag version whatchanged worktree write-tree".split(" "));

/** Git alias body from `-c alias.<name>=…` in the command, else from git config. Names are case-insensitive. */
function gitAlias(name, cwd, inline) {
  name = name.toLowerCase();
  if (inline.has(name)) return inline.get(name);
  try {
    return execFileSync("git", ["config", "--get", `alias.${name}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Follows a git alias chain (alias → alias → …, at most 5 deep). Returns { push: args } when it
 * ends in push, { shell: true } for a `!` shell alias (it can run anything), or null.
 */
function resolveAlias(name, cwd, inline) {
  let body = gitAlias(name, cwd, inline);
  if (!body) return null; // not an alias
  for (let depth = 0; depth < 5; depth++) {
    if (body.trimStart().startsWith("!")) return { shell: true };
    const words = shellWords(body);
    const next = words[0]?.value;
    if (next === "push") return { push: words.slice(1) };
    // Options inside an alias (`-c x=y push`) or anything that is not a plain command name: fail closed.
    if (!next || !/^[\w.-]+$/.test(next) || words.some((w) => w.dynamic)) return { unresolved: true };
    if (GIT_BUILTINS.has(next)) {
      if (words.some((w) => w.value === "push") || runsCommands(next, words.slice(1).map((w) => w.value))) return { unresolved: true };
      return { builtin: next };
    }
    const nextBody = gitAlias(next, cwd, inline);
    if (!nextBody) return { unresolved: true }; // an external git-<name> program
    body = [nextBody, ...words.slice(1).map((w) => w.value)].join(" ");
  }
  return { unresolved: true };
}

/** Built-in git commands that run arbitrary commands (and so may push), in the forms that do. */
function runsCommands(sub, args) {
  if (sub === "submodule") return args.includes("foreach");
  if (sub === "rebase") return args.some((a) => a === "-x" || a === "--exec" || a.startsWith("--exec="));
  if (sub === "bisect") return args.includes("run");
  if (sub === "difftool" || sub === "mergetool") return args.some((a) => a === "-x" || a.startsWith("--extcmd") || a === "-t" || a.startsWith("--tool"));
  return sub === "filter-branch" || sub === "for-each-repo";
}

/** Config keys that change where or what a push sends, or pull in other config. */
const PUSH_CONFIG_KEY = /^(remote\..+\.(push|pushurl|mirror)|push\..+|branch\..+\.(merge|pushremote|remote)|remote\.pushdefault|include(if)?\..+|core\.hookspath)$/i;

// Global git options that take their value as the next word.
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);

/**
 * `git [global options] push [args]` in any command of a chain: global options (-C dir, -c k=v),
 * the push arguments as shell words, and whether a git alias expanded to push.
 */
function parseGitPush(cmd, cwd) {
  for (const part of cmd.split(/\|\||&&|[|;&\n]/)) {
    const words = shellWords(part);
    const g = words.findIndex((w) => /(^|[\\/])git(\.exe)?$/i.test(w.value));
    if (g === -1) continue;
    let i = g + 1;
    let dir = null;
    const inline = new Map(); // -c alias.<name>=<body>
    while (i < words.length && words[i].value.startsWith("-")) {
      const w = words[i].value;
      if (w === "-C") dir = words[++i]?.value ?? null;
      else if (w === "-c") {
        const kv = words[++i]?.value ?? "";
        const m = kv.match(/^alias\.([^=]+)=(.*)$/is);
        if (m) inline.set(m[1].toLowerCase(), m[2]);
        if (PUSH_CONFIG_KEY.test(kv.split("=")[0])) return { dir, args: [], viaAlias: true, alias: `-c ${kv.split("=")[0]}`, pushConfig: true };
      } else if (w === "--config-env" || /^--config-env=/i.test(w)) {
        // The alias body comes from an environment variable the hook cannot read: treat as a shell alias.
        const spec = w === "--config-env" ? (words[++i]?.value ?? "") : w.slice("--config-env=".length);
        const m = spec.match(/^alias\.([^=]+)=/i);
        if (m) inline.set(m[1].toLowerCase(), "!");
        if (PUSH_CONFIG_KEY.test(spec.split("=")[0])) return { dir, args: [], viaAlias: true, alias: `--config-env ${spec.split("=")[0]}`, pushConfig: true };
      } else if (GIT_VALUE_OPTIONS.has(w)) i++;
      i++;
    }
    const sub = words[i];
    if (!sub) continue;
    if (sub.value === "push") return { dir, args: words.slice(i + 1), viaAlias: false };
    // Not a plain command name in the subcommand position: fail closed.
    if (!/^[\w.-]+$/.test(sub.value) || sub.dynamic) return { dir, args: [], viaAlias: true, alias: sub.value, unknown: true };
    if (runsCommands(sub.value, words.slice(i + 1).map((w) => w.value))) return { dir, args: [], viaAlias: true, alias: sub.value, runs: true };
    const r = resolveAlias(sub.value, dir ? resolve(cwd, dir) : cwd, inline);
    if (r?.push || r?.shell || r?.unresolved) return { dir, args: [...(r.push ?? []), ...words.slice(i + 1)], viaAlias: true, alias: sub.value, shellAlias: Boolean(r.shell) };
    if (!r && !GIT_BUILTINS.has(sub.value)) return { dir, args: [], viaAlias: true, alias: sub.value, unknown: true };
  }
  return null;
}

const PROTECTED = /^(\+)?((refs\/heads\/)?(main|master)|[^:]*:(refs\/heads\/)?(main|master))$/;

function deployDecision(cmd, cwd) {
  if (/\bvercel\b[^|;&]*(--prod\b|--production\b|\bpromote\b|\brollback\b|\benv\s+(add|rm|remove|pull)\b|\bdomains?\s+(add|rm|remove)\b|\balias\b)/.test(cmd)) {
    return { decision: "ask", reason: "This changes a Vercel production deployment, its domains or its environment (for Presign: presign-app.vercel.app, mainnet)." };
  }
  if (/\bgh\s+pr\s+merge\b/.test(cmd)) {
    return { decision: "ask", reason: "Merging a pull request into main usually ships it to production (for Presign, both Vercel production projects deploy, and main has no branch protection)." };
  }
  // Config injected through the environment can define aliases and push settings the hook cannot see.
  if (/\bGIT_CONFIG(_[A-Z0-9_]+)?\s*=|\$env:GIT_CONFIG/i.test(cmd)) {
    return { decision: "ask", reason: "The command sets GIT_CONFIG* variables, which can redefine git commands and aliases (a push included). Confirm what it does." };
  }
  if (/\bgit(\.exe)?\b/i.test(cmd) && /(^|[\s;&|])(HOME|XDG_CONFIG_HOME|GIT_DIR|GIT_EXEC_PATH)=|\$env:(HOME|XDG_CONFIG_HOME|GIT_DIR|GIT_EXEC_PATH)\s*=/i.test(cmd)) {
    return { decision: "ask", reason: "The command points git at another config, repository or exec path, which can change what a git command does. Confirm what it does." };
  }
  const push = parseGitPush(cmd, cwd);
  if (push) {
    const reachesMain = "This push reaches main, which usually deploys production (for Presign, both Vercel production projects at once; presign-app = mainnet). Run CI first and confirm.";
    if (push.viaAlias) {
      const reason = push.pushConfig
        ? `git ${push.alias} changes push or include configuration for this command, which can redirect a later push. Confirm what it does.`
        : push.runs
          ? `git ${push.alias} runs other commands, which can include a push. Confirm what it runs.`
          : push.unknown
        ? `git ${push.alias} is neither a built-in git command nor a known alias; it may run an external git-${push.alias} program, which can push. Confirm what it does.`
        : push.shellAlias
          ? `git ${push.alias} is a shell (!) alias, which can run anything, including a push. Confirm what it does.`
          : `git ${push.alias} is an alias that pushes; its target cannot be checked reliably. Confirm where it pushes.`;
      return { decision: "ask", reason };
    }
    if (push.args.some((w) => w.dynamic)) return { decision: "ask", reason: "The push arguments contain $ or backticks, so the branch it pushes is only known when it runs. Confirm it does not reach main." };
    const argv = push.args.map((w) => w.value);
    const flags = argv.filter((a) => a.startsWith("-"));
    const positional = argv.filter((a, i) => !a.startsWith("-") && !/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(argv[i - 1] ?? ""));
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
      permissionDecisionReason: `Command guard: ${verdict.reason}`,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const raw = readFileSync(0, "utf8");
  const out = decide(raw.trim() ? JSON.parse(raw) : {});
  if (out) process.stdout.write(JSON.stringify(out));
}
