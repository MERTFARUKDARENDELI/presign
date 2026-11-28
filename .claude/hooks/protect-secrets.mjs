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
function commandReason(command) {
  if (typeof command !== "string") return null;
  // Running a program with an env file passes the secrets to it without showing them: allowed.
  const cmd = command.replace(/--env-file(-if-exists)?(=|\s+)("[^"]*"|'[^']*'|\S+)/g, " ");

  const envRef = /(^|[\s'"=\/\\<>|;&(:])\.env(\.(?!example\b|sample\b|template\b|defaults\b)[\w.-]+)?(?=$|[\s'"\/\\;|&)>])/i;
  if (envRef.test(cmd)) return "the command touches an .env file, which holds API keys";
  const glob = globHitsSecret(cmd);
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

// A glob such as `.env*`, `.e?v.local`, `.*`, `*keypair*` or a recursive `*.pem` can expand to a secret file.
function globHitsSecret(cmd) {
  for (const raw of cmd.split(/[\s'"|;&<>()]+/)) {
    if (!GLOB.test(raw)) continue;
    const token = raw.replace(/\\/g, "/");
    const segments = token.split("/").filter(Boolean);
    const base = segments[segments.length - 1] ?? "";
    const prefix = base.split(GLOB)[0];
    if (prefix.startsWith(".") && (".env".startsWith(prefix) || prefix.startsWith(".env"))) return "a glob in the command can match .env files";
    if (/keypair|id_(rsa|ed25519|ecdsa|dsa)|credentials/i.test(base) || /\.(pem|p12|pfx|key)$/i.test(base)) return "a glob in the command can match key files";
    if (/(^|\/)(\.config\/solana|target\/deploy)(\/|$)/i.test(token)) return "a glob in the command can match a Solana keypair";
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
  const g = typeof ti.glob === "string" ? ti.glob.replace(/\\/g, "/") : "";
  if (!g) return null;
  if (/\.env(?!\.(example|sample|template|defaults)\b)/i.test(g) || /(^|\/|\{|,)\.\*/.test(g)) return `glob ${g} can match .env files`;
  if (/keypair|id_(rsa|ed25519|ecdsa|dsa)|credentials|\.(pem|p12|pfx|key)\b|target\/deploy|\.config\/solana/i.test(g)) return `glob ${g} can match key files`;
  return null;
}

export function decide(input) {
  const tool = input?.tool_name ?? "";
  const ti = input?.tool_input ?? {};
  let reason = null;
  if (tool === "Bash" || tool === "PowerShell") reason = commandReason(ti.command);
  else if (tool === "Grep") reason = grepReason(ti);
  else reason = secretReason(ti.file_path) ?? secretReason(ti.notebook_path) ?? secretReason(ti.path);
  if (!reason) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Presign secret guard: ${reason}. Ask the user to do this themselves if it is really needed; never paste secret values into the conversation.`,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const raw = readFileSync(0, "utf8");
  const out = decide(raw.trim() ? JSON.parse(raw) : {});
  if (out) process.stdout.write(JSON.stringify(out));
}
