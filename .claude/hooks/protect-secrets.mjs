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
  if (/-keypair\.json\b/i.test(cmd) || /[\\/]\.config[\\/]solana[\\/]/i.test(cmd)) return "the command touches a Solana keypair file";
  if (/\bid_(rsa|ed25519|ecdsa|dsa)\b(?!\.pub)/.test(cmd) || /\.(pem|p12|pfx)\b/i.test(cmd)) return "the command touches private key material";
  if (/\bsolana-keygen\s+recover\b/.test(cmd)) return "solana-keygen recover asks for a seed phrase; Presign never handles seed phrases";
  if (/\bprintenv\b/.test(cmd) || /(^|[;&|]\s*)env\s*($|[|;&])/.test(cmd) || /\b(Get-ChildItem|gci|dir|ls)\s+env:/i.test(cmd)) return "the command prints environment variables, which hold API keys";
  if (/\b(echo|printf|Write-Output|Write-Host|cat)\b[^|;&]*\$\{?(env:)?[A-Za-z_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)[A-Za-z_]*/i.test(cmd)) return "the command prints a secret environment variable";
  if (/\$env:[A-Za-z_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)[A-Za-z_]*\s*=/i.test(cmd) || /\[Environment\]::SetEnvironmentVariable\(\s*['"][A-Za-z_]*(KEY|TOKEN|SECRET|PASSWORD|PRIVATE)/i.test(cmd)) return "the command sets a secret; the user sets keys themselves";
  return null;
}

export function decide(input) {
  const tool = input?.tool_name ?? "";
  const ti = input?.tool_input ?? {};
  let reason = null;
  if (tool === "Bash" || tool === "PowerShell") reason = commandReason(ti.command);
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
