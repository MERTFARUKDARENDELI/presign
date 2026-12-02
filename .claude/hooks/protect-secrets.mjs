#!/usr/bin/env node
// PreToolUse hook: keeps secrets out of Claude's context.
// Denies reading, editing or printing .env files (except .env.example and similar templates),
// private keys and Solana keypairs, through file tools and through shell commands.
// Input: the hook JSON on stdin. Output: a permission decision on stdout; silent = no objection.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Basename or path patterns of files that hold secrets. */
const SECRET_FILE_RULES = [
  { test: (base) => base === ".env", why: ".env holds API keys" },
  { test: (base) => /^\.env\..+/.test(base) && !/^\.env\.(example|sample|template|defaults)$/i.test(base), why: "env files hold API keys (.env.example is allowed)" },
  { test: (base) => /\.(pem|p12|pfx)$/i.test(base) || /^[^.].*\.key$/i.test(base), why: "private key material" },
  { test: (base) => /^id_(rsa|ed25519|ecdsa|dsa)$/.test(base), why: "SSH private key" },
  { test: (base) => /-keypair\.json$/i.test(base) || /^keypair.*\.json$/i.test(base), why: "Solana keypair (program or wallet secret key)" },
  { test: (_base, full) => /[\\/]\.config[\\/]solana[\\/]/i.test(full), why: "Solana CLI wallet keypair" },
  { test: (base) => /^\.?credentials\.json$/i.test(base), why: "credential store" },
];

function secretReason(path) {
  if (typeof path !== "string" || path.length === 0) return null;
  const full = path.replace(/\\/g, "/");
  const base = full.split("/").filter(Boolean).pop() ?? "";
  for (const rule of SECRET_FILE_RULES) if (rule.test(base, full)) return `${base}: ${rule.why}`;
  return null;
}

/** Shell command patterns that read, copy, commit or print secrets. */
const INTERPRETERS = /^(bash|sh|zsh|dash|ksh|fish|node|deno|bun|tsx|python3?|py|ruby|perl|php|pwsh|powershell|cmd|psql|sqlite3|mysql|eval|source|\.|xargs|env|sudo)$/i;

/**
 * A heredoc with a quoted delimiter (<<'EOF') is literal text: nothing in it runs unless the command
 * that reads it is an interpreter. Bodies fed to anything else (git commit -F -, cat > file, tee)
 * are data and are left out; bodies fed to bash, node, python, … are code and are kept.
 */
function stripDataHeredocs(cmd) {
  return cmd.replace(/(^|\n)([^\n]*?)<<-?[ \t]*(['"])([A-Za-z_][\w-]*)\3[^\n]*\n[\s\S]*?\n[ \t]*\4[ \t]*(?=\n|$)/g, (whole, lead, before) => {
    const segment = before.split(/\|\||&&|[|;&(]/).pop().trim();
    const first = segment.split(/\s+/)[0] ?? "";
    return INTERPRETERS.test(first.replace(/^.*[\\/]/, "")) ? whole : `${lead}${before}<<HEREDOC`;
  });
}

function commandReason(command, tool = "Bash") {
  if (typeof command !== "string") return null;
  // Running a program with an env file passes the secrets to it without showing them: allowed.
  const cmd = stripDataHeredocs(command.replace(/--env-file(-if-exists)?(=|\s+)("[^"]*"|'[^']*'|\S+)/g, " "));

  const envRef = /(^|[\s'"=\/\\<>|;&(:])\.env(\.(?!example\b|sample\b|template\b|defaults\b)[\w.-]+)?(?=$|[\s'"\/\\;|&)>])/i;
  if (envRef.test(cmd)) return "the command touches an .env file, which holds API keys";
  const glob = globHitsSecret(cmd, tool);
  if (glob) return glob;
  if (/-keypair\.json\b/i.test(cmd) || /[\\/]\.config[\\/]solana([\\/]|\b)/i.test(cmd) || /\btarget[\\/]deploy\b/i.test(cmd)) return "the command touches a Solana keypair file (target/deploy holds the program keypair)";
  if (/\bid_(rsa|ed25519|ecdsa|dsa)\b(?!\.pub)/.test(cmd) || /\.(pem|p12|pfx)\b/i.test(cmd)) return "the command touches private key material";
  if (/\bsolana-keygen\s+recover\b/.test(cmd)) return "solana-keygen recover asks for a seed phrase; Presign never handles seed phrases";
  if (printsEnvironment(cmd)) return "the command prints environment variables, which hold API keys";
  // Any use of a secret-named variable: printing it, sending it in a header, writing it to a file.
  if (/\$\{?(env:)?[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)[A-Z0-9_]*/.test(cmd) || /\$env:[A-Za-z0-9_]*(key|token|secret|password|private)/i.test(cmd)) return "the command uses a secret environment variable";
  if (/\[Environment\]::(SetEnvironmentVariable|GetEnvironmentVariable)\(\s*['"][A-Za-z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)/i.test(cmd)) return "the command reads or sets a secret; the user sets keys themselves";
  return null;
}

const GLOB = /[*?[{]/;

/** File names a glob must not be able to reach. */
const SECRET_NAMES = [".env", ".env.local", ".env.production", ".env.development", ".env.production.local", ".env.test.local", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "server.pem", "private.key", "cert.p12", "cert.pfx", "presign_guard-keypair.json", "wallet-keypair.json", "keypair.json", "credentials.json", ".credentials.json"];
/** Paths whose every file is a secret (program and CLI keypairs). */
const SECRET_PATHS = ["guard/target/deploy/presign_guard-keypair.json", "target/deploy/presign_guard-keypair.json", ".config/solana/id.json", "home/dev/.config/solana/id.json"];
const KEY_EXT = /^(pem|p12|pfx|key)$/i;

const BRACE_LIMIT = 256;

/**
 * Expands {a,b} alternatives so each variant can be matched on its own. Returns null when the
 * expansion would exceed BRACE_LIMIT: callers deny rather than check only part of it.
 */
function expandBraces(glob) {
  let out = [glob];
  for (let guard = 0; guard < 32; guard++) {
    const next = [];
    let expanded = false;
    for (const g of out) {
      const m = g.match(/\{([^{}]*)\}/);
      if (!m) {
        next.push(g);
        continue;
      }
      // A bash sequence ({1..9}, {a..z}) is not expanded here: refuse rather than guess.
      if (m[1].includes("..")) return null;
      expanded = true;
      for (const alt of m[1].split(",")) next.push(g.slice(0, m.index) + alt + g.slice(m.index + m[0].length));
      if (next.length > BRACE_LIMIT) return null;
    }
    out = next;
    if (!expanded) return out;
  }
  return null;
}

/**
 * Shell glob → RegExp. `dot: false` follows the shell default (dotglob off): `*` and `?` at the
 * start of a path segment do not match a leading dot; a literal `.` or a [class] can.
 */
function globToRegExp(glob, { dot }) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const segStart = i === 0 || glob[i - 1] === "/";
    if (c === "*" && glob[i + 1] === "*") {
      re += dot ? "(?:[^/]*/)*[^/]*" : "(?:(?!\\.)[^/]*/)*(?!\\.)[^/]*";
      i += glob[i + 2] === "/" ? 2 : 1;
      if (glob[i] === "/") re += "/?";
    } else if (c === "*") re += segStart && !dot ? "(?!\\.)[^/]*" : "[^/]*";
    else if (c === "?") re += segStart && !dot ? "[^/.]" : "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end === -1) re += "\\[";
      else {
        re += `[${glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** Why a glob could reach a secret file, or null. */
function globReason(rawGlob, { dot }) {
  const variants = expandBraces(rawGlob.replace(/\\/g, "/").replace(/^(\.\/|~\/)/, ""));
  if (variants === null) return `${rawGlob} has too many brace alternatives to check`;
  for (const glob of variants) {
    const segments = glob.split("/");
    const base = segments[segments.length - 1];
    // Whole-path check: a glob inside a keypair directory, or a recursive one that reaches it.
    if (segments.length > 1 && GLOB.test(glob)) {
      // Matched as a path suffix too: `C:/Users/x/.config/solana/*` or `deploy/*` run from guard/target.
      const rel = glob.replace(/^\/+/, "").replace(/^[A-Za-z]:\//, "");
      const full = globToRegExp(rel, { dot });
      const tail = globToRegExp(`**/${rel}`, { dot: true });
      if (SECRET_PATHS.some((p) => full.test(p) || tail.test(`x/${p}`))) return `${rawGlob} can match a Solana keypair`;
    }
    // After brace expansion (`.env.{local,x}`) or under `**/`, the last segment may be a plain name.
    if (!GLOB.test(base)) {
      const literal = secretReason(base);
      if (literal) return `${rawGlob} names ${literal}`;
      continue;
    }
    // Pattern rules first, so names not in SECRET_NAMES (`.env.staging*`, `my-keypair-?.json`) are caught.
    const prefix = base.split(GLOB)[0];
    // Any wildcard after `.env` can extend past a template name (`.env.example*` → `.env.example.local`).
    if (prefix.startsWith(".env")) return `${rawGlob} can match an .env file`;
    if (prefix.startsWith(".") && ".env".startsWith(prefix)) return `${rawGlob} can match an .env file`;
    if (/keypair|credentials|id_(rsa|ed25519|ecdsa|dsa)/i.test(base)) return `${rawGlob} can match a key file`;
    if (/\.(pem|p12|pfx|key)$/i.test(base)) return `${rawGlob} can match a key file`;
    // Then the matcher, for globs whose literal parts do not name the secret (`.e[n]v.local`, `*.p?m`).
    const re = globToRegExp(base, { dot });
    const hits = SECRET_NAMES.filter((n) => re.test(n));
    if (hits.length === 0) continue;
    // A bare wildcard (`*`, `lib/*`) or a bare extension (`*.json`) is not aimed at a secret;
    // literal letters that survive in a matching secret name, a dot-file pattern, or a key
    // extension are.
    const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
    const stem = base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base;
    const literalStem = stem.replace(/\[[^\]]*\]|[*?]/g, "");
    const literalAll = base.replace(/\[[^\]]*\]|[*?]/g, "");
    const dotFile = base.startsWith(".") || /^\[[^\]]*\.[^\]]*\]/.test(base);
    const keyExt = ext && !/^[*?]+$/.test(ext) && ["pem", "p12", "pfx", "key"].some((e) => globToRegExp(ext, { dot: true }).test(e));
    const envHit = hits.find((n) => n.startsWith(".env"));
    if (envHit && (dotFile || /env|local|prod|dev/i.test(literalAll))) return `${rawGlob} can match ${envHit}`;
    const keyHit = hits.find((n) => !n.startsWith(".env"));
    if (keyHit && (dotFile || keyExt || literalStem.length > 0 || KEY_EXT.test(ext))) return `${rawGlob} can match ${keyHit}`;
  }
  return null;
}

/**
 * Words of a POSIX shell command with quotes removed, each marked `glob` when a * ? [ { reached the
 * shell unquoted (only those are expanded: `grep -E '.*'` is a regex, `cat .*` is a glob).
 */
function shellGlobWords(s) {
  const words = [];
  let cur = "";
  let glob = false;
  let inWord = false;
  const flush = () => {
    if (inWord) words.push({ value: cur, glob });
    cur = "";
    glob = false;
    inWord = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      cur += end === -1 ? s.slice(i + 1) : s.slice(i + 1, end);
      i = end === -1 ? s.length : end;
      inWord = true;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) cur += s[j] === "\\" && /["\\$`]/.test(s[j + 1] ?? "") ? s[++j] : s[j];
      i = j;
      inWord = true;
    } else if (c === "\\") {
      cur += s[++i] ?? "";
      inWord = true;
    } else if (/[\s|;&<>()]/.test(c)) flush();
    else {
      if (/[*?[{]/.test(c)) glob = true;
      cur += c;
      inWord = true;
    }
  }
  flush();
  return words;
}

/** A glob word in a shell command (`.env*`, `.e?v.local`, `.*`, `*keypair*`, `*.p?m`) that can reach a secret. */
function globHitsSecret(cmd, tool) {
  const dot = /\bshopt\s+-s\s+(dotglob|globstar)|\s-Force\b|-Hidden\b/i.test(cmd);
  // PowerShell cmdlets expand wildcards in -Path arguments even when quoted, so every word counts there.
  // Heredoc bodies never undergo pathname or brace expansion in sh, so they are left out of the glob
  // check (the .env and keypair checks above still read them: `$(cat .env)` in a heredoc runs).
  const words = tool === "PowerShell"
    ? cmd.split(/[\s'"|;&<>()]+/).map((value) => ({ value, glob: GLOB.test(value) }))
    : shellGlobWords(cmd.replace(/<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "<<HEREDOC"));
  for (const w of words) {
    if (!w.glob) continue;
    const why = globReason(w.value, { dot });
    if (why) return `a glob in the command: ${why}`;
  }
  return null;
}

/** Commands whose output is the whole environment, or a secret from it. */
function printsEnvironment(cmd) {
  if (/\bprintenv\b/.test(cmd)) return true;
  // `env` alone or with only flags prints everything; `env NAME=value command` runs a command and is fine.
  if (/(^|[;&|(]\s*)env((\s+-[\w-]+)*)\s*($|[|;&)>])/.test(cmd)) return true;
  if (/(^|[;&|(]\s*)(export\s+-p|declare\s+-[a-zA-Z]*[xp][a-zA-Z]*|set|typeset\s+-x|compgen\s+-v)\s*($|[|;&)>])/.test(cmd)) return true;
  if (/\/proc\/[^\s/]+\/environ\b/.test(cmd)) return true;
  if (/\b(Get-ChildItem|gci|dir|ls|Get-Item|gi|Get-Content|gc|Get-ItemProperty)\s+(-Path\s+)?['"]?env:/i.test(cmd)) return true;
  if (/\[Environment\]::GetEnvironmentVariables\s*\(/i.test(cmd)) return true;
  // Inline code that dumps or reads secrets (a plain `grep process.env` search is not code and stays allowed).
  const inlineCode = /\b(node|bun|deno|tsx)\b[^|;&]*\s(-e|-p|--eval|--print|eval)\b|\bpython3?\b[^|;&]*\s-c\b|\bruby\b[^|;&]*\s-e\b/.test(cmd);
  if (inlineCode && (/process\.env(?!\s*\.\s*[A-Za-z_])/.test(cmd) || /process\.env\s*(\.\s*|\[\s*['"])[A-Za-z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)/i.test(cmd) || /os\.environ\b|ENV\[/.test(cmd))) return true;
  return false;
}

/** Grep options that can reach secret files: a glob, or a path. */
function grepReason(ti) {
  const byPath = secretReason(ti.path);
  if (byPath) return byPath;
  const g = typeof ti.glob === "string" ? ti.glob : "";
  if (!g) return null;
  // Grep globs are matched with dot files included: the conservative reading.
  const why = globReason(g, { dot: true });
  return why ? `Grep glob ${why}` : null;
}

export function decide(input) {
  const tool = input?.tool_name ?? "";
  const ti = input?.tool_input ?? {};
  let reason = null;
  if (tool === "Bash" || tool === "PowerShell") reason = commandReason(ti.command, tool);
  else if (tool === "Grep") reason = grepReason(ti);
  else reason = secretReason(ti.file_path) ?? secretReason(ti.notebook_path) ?? secretReason(ti.path);
  if (!reason) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Secret guard: ${reason}. Ask the user to do this themselves if it is really needed; never paste secret values into the conversation.`,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const raw = readFileSync(0, "utf8");
  const out = decide(raw.trim() ? JSON.parse(raw) : {});
  if (out) process.stdout.write(JSON.stringify(out));
}
