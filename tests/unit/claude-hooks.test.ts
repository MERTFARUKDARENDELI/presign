import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
// The Claude Code hooks are plain .mjs scripts; their decision functions are exported for tests.
import { decide as guardCommands } from "../../.claude/hooks/guard-commands.mjs";
import { decide as protectSecrets } from "../../.claude/hooks/protect-secrets.mjs";

type Decision = "allow" | "ask" | "deny";

function decisionOf(out: unknown): Decision {
  const d = (out as { hookSpecificOutput?: { permissionDecision?: Decision } } | null)?.hookSpecificOutput?.permissionDecision;
  return d ?? "allow";
}

const file = (tool: string, file_path: string) => ({ tool_name: tool, tool_input: { file_path } });
const shell = (command: string, tool = "Bash") => ({ tool_name: tool, tool_input: { command } });

describe("protect-secrets hook", () => {
  it.each([
    ["Read", "C:\\Users\\dev\\presign\\.env.local"],
    ["Read", "/repo/.env"],
    ["Edit", "/repo/.env.production.local"],
    ["Write", "/repo/.env.development"],
    ["Read", "/repo/guard/target/deploy/presign_guard-keypair.json"],
    ["Read", "C:\\Users\\dev\\.config\\solana\\id.json"],
    ["Read", "/home/dev/.ssh/id_ed25519"],
    ["Read", "/repo/certs/server.pem"],
  ])("denies %s of %s", (tool, p) => {
    expect(decisionOf(protectSecrets(file(tool, p)))).toBe("deny");
  });

  it.each([
    ["Read", "/repo/.env.example"],
    ["Read", "/repo/lib/security/engine.ts"],
    ["Read", "/repo/docs/monkey-patching.md"],
    ["Read", "/home/dev/.ssh/id_ed25519.pub"],
  ])("allows %s of %s", (tool, p) => {
    expect(decisionOf(protectSecrets(file(tool, p)))).toBe("allow");
  });

  it("denies Grep aimed at an env file", () => {
    expect(decisionOf(protectSecrets({ tool_name: "Grep", tool_input: { pattern: "KEY", path: "/repo/.env.local" } }))).toBe("deny");
  });

  it.each([
    "cat .env.local",
    "cp .env.example .env.local",
    "git add -f .env",
    "type .\\.env.local",
    "printenv",
    "echo $HELIUS_API_KEY",
    "solana-keygen recover -o wallet.json",
    "cat ~/.config/solana/id.json",
  ])("denies the shell command %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("deny");
  });

  it.each([
    "Get-Content .\\.env.local",
    "Get-ChildItem env:",
    "$env:HELIUS_API_KEY = 'x'",
    "[Environment]::SetEnvironmentVariable('HELIUS_API_KEY','x','User')",
  ])("denies the PowerShell command %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command, "PowerShell")))).toBe("deny");
  });

  it.each([
    "cat .env.example",
    "node --env-file-if-exists=.env.local watchtower/main.ts",
    "npm run typecheck && npm test",
    "grep -rn envelope lib/transaction",
    "git status --short",
  ])("allows the shell command %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("allow");
  });
});

describe("guard-commands hook", () => {
  it.each([
    "solana transfer RecipientAddr 1 --url mainnet-beta",
    "solana -um program deploy target/deploy/presign_guard.so",
    "anchor deploy --provider.cluster mainnet",
    "spl-token transfer MINT 5 DEST --url https://api.mainnet-beta.solana.com",
    "solana program set-upgrade-authority PROG --new-upgrade-authority X -um",
  ])("denies the mainnet state change %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("deny");
  });

  it.each([
    "solana program deploy target/deploy/presign_guard.so -ud",
    "anchor deploy --provider.cluster devnet",
    "solana transfer RecipientAddr 1",
    "spl-token create-token",
    "npm run demo:guard",
    "vercel deploy --prod",
    "vercel env pull .env.local",
    "git push origin main",
    "git push origin HEAD:main",
    "git push --force origin feat/x",
    "gh pr merge 12 --squash",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("ask");
  });

  it.each([
    "anchor build && anchor test",
    "cargo test -p presign-guard",
    "solana balance --url mainnet-beta",
    "solana program show PROG -um",
    "spl-token accounts --url mainnet-beta",
    "vercel deploy",
    "git push -u origin chore/presign-claude-config",
    "git status && git log --oneline -3",
  ])("allows %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("allow");
  });

  it("ignores tools other than Bash and PowerShell", () => {
    expect(decisionOf(guardCommands(file("Read", "x")))).toBe("allow");
  });
});

describe("hook scripts as Claude Code runs them", () => {
  const run = (script: string, input: unknown) =>
    spawnSync(process.execPath, [path.resolve(".claude/hooks", script)], { input: JSON.stringify(input), encoding: "utf8" });

  it("prints a deny decision on stdout and exits 0", () => {
    const r = run("protect-secrets.mjs", file("Read", "/repo/.env.local"));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("prints nothing for an allowed call", () => {
    const r = run("guard-commands.mjs", shell("npm test"));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
});
