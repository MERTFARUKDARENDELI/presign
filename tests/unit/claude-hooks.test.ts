import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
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

// The hook asks git for each alias, so these tests start real processes (about 0.1 s each on Windows, several times that
// under full-suite load). The aliases are written to the file in one go instead of one `git config` process each.
const GIT_PROCESS_TIMEOUT = 60_000;
function repoWithAliases(prefix: string, aliases: Record<string, string>): string {
  const repo = mkdtempSync(path.join(os.tmpdir(), prefix));
  expect(spawnSync("git", ["init", "-q"], { cwd: repo }).status).toBe(0);
  appendFileSync(path.join(repo, ".git", "config"), `[alias]\n${Object.entries(aliases).map(([name, value]) => `\t${name} = "${value}"\n`).join("")}`);
  return repo;
}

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
    // globs that expand to secret files (security review, finding 1)
    "cat .env*",
    "cat .e?v.local",
    "cat .en[v].local",
    "cat .env.{local,production}",
    "head .*",
    "cat guard/target/deploy/*",
    "cat **/*keypair*.json",
    "cat certs/*.pem",
    // environment dumps and secret variables (finding 2)
    "env",
    "env -0",
    "export -p",
    "declare -x",
    "set",
    "cat /proc/self/environ",
    "node -e \"console.log(process.env)\"",
    "node -p process.env.HELIUS_API_KEY",
    "python3 -c \"import os; print(os.environ)\"",
    "curl -H \"Authorization: Bearer $GITHUB_TOKEN\" https://api.github.com/user",
  ])("denies the shell bypass %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("deny");
  });

  // second security review: a real glob matcher instead of a prefix check
  it.each([
    "cat .e[n]v.local",
    "cat [.]env*",
    "cat *.p?m",
    "cat id_*",
    "cat ~/.config/solana/*",
    "cat C:/Users/dev/.config/solana/*",
    "cat deploy/*",
    "cat .env.{loc,prod}*",
    // third security review: names outside the sample list are still caught by pattern rules
    "cat .env.staging*",
    "cat my-keypair-?.json",
    "cat ops/credentials-*.json",
    "cat id_rsa*",
    "cat .env.example*",
    "cat .env{,.local}",
    "cat x{1..9}.pem",
  ])("denies the glob %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("deny");
  });

  it("denies a brace glob too large to check instead of checking part of it", () => {
    const many = `cat x{${Array.from({ length: 20 }, (_, i) => `a${i}`).join(",")}}{${Array.from({ length: 20 }, (_, i) => `b${i}`).join(",")}}.txt`;
    expect(decisionOf(protectSecrets(shell(many)))).toBe("deny");
  });

  // Quoted wildcards are not expanded by sh: regexes and sed scripts are not globs.
  it.each([
    "grep -E '.*KEY' lib/security/engine.ts",
    "sed -E 's/ - (.*)$/ -> \\1/' notes.txt",
    "rg \".*\\.ts$\" -l",
    "awk '/.e?v/ {print}' log.txt",
  ])("does not treat the quoted pattern in %s as a glob", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("allow");
  });

  it("ignores wildcards inside a heredoc body (no pathname expansion there)", () => {
    const commit = "git commit -F - <<'EOF'\nRefuse sequence braces ({1..9}) and .* in a commit message\nEOF\ngit log -1";
    expect(decisionOf(protectSecrets(shell(commit)))).toBe("allow");
  });

  it("allows a quoted heredoc commit message that mentions .env files", () => {
    expect(decisionOf(protectSecrets(shell("git commit -q -F - <<'EOF'\nGuard: deny reading .env.local and keypair files\nEOF")))).toBe("allow");
  });

  it.each([
    "bash <<'EOF'\ncat .env.local\nEOF",
    "node <<'EOF'\nrequire('fs').readFileSync('.env.local')\nEOF",
    "cd x && python3 - <<'EOF'\nprint(open('.env').read())\nEOF",
  ])("still denies a quoted heredoc fed to an interpreter: %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("deny");
  });

  it("still denies an env file read through a heredoc command substitution", () => {
    expect(decisionOf(protectSecrets(shell("cat <<EOF > out.txt\n$(cat .env.local)\nEOF")))).toBe("deny");
  });

  it("still treats quoted wildcards as globs for PowerShell, whose -Path expands them", () => {
    expect(decisionOf(protectSecrets(shell("Get-Content '.e*'", "PowerShell")))).toBe("deny");
  });

  it.each(["ls lib/*", "cat *.json", "ls src/**/*.ts", "cat docs/*.md", "rm -f coverage/*.log"])("allows the ordinary glob %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("allow");
  });

  it.each([
    "env NODE_ENV=test npm test",
    "set -euo pipefail && npm test",
    "grep -rn \"process.env\" lib",
    "ls -la",
    "cat package.json",
  ])("still allows %s", (command) => {
    expect(decisionOf(protectSecrets(shell(command)))).toBe("allow");
  });

  it.each([
    { pattern: "KEY", glob: ".env*" },
    { pattern: "KEY", glob: "**/.env.local" },
    { pattern: "secret", glob: "*keypair*.json" },
    { pattern: "BEGIN", glob: "**/*.pem" },
    { pattern: "x", glob: ".*" },
  ])("denies Grep with glob $glob (finding 3)", (tool_input) => {
    expect(decisionOf(protectSecrets({ tool_name: "Grep", tool_input }))).toBe("deny");
  });

  it("allows Grep with an ordinary glob", () => {
    expect(decisionOf(protectSecrets({ tool_name: "Grep", tool_input: { pattern: "gateFor", glob: "**/*.ts" } }))).toBe("allow");
  });

  it.each([
    "Get-Content .\\.env.local",
    "Get-ChildItem env:",
    "Get-Item env:HELIUS_API_KEY",
    "gci Env:*",
    "$env:HELIUS_API_KEY = 'x'",
    "Write-Output $env:GITHUB_PERSONAL_ACCESS_TOKEN",
    "[Environment]::GetEnvironmentVariables()",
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
    "anchor build",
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

  // security review, finding 4: pushes that reach main through git options, quotes or --all
  it.each([
    "git -C . push origin main",
    "git -c push.default=current push origin 'main'",
    "git push origin \"HEAD:refs/heads/main\"",
    "git push origin +main",
    "git push --all origin",
    "git push --mirror origin",
    "git push -fu origin feat/x",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("ask");
  });

  // finding 5: guard/Anchor.toml sets provider.cluster = "devnet", so `anchor test` deploys to devnet
  it.each([
    "cd guard && anchor test",
    "anchor test --skip-local-validator",
    "anchor run deploy-script",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands({ ...shell(command), cwd: process.cwd() }))).toBe("ask");
  });

  // second security review: shell quoting, run-time values and aliases in push arguments
  it.each([
    "git push origin ma\"in\"",
    "git push origin ma\\in",
    "git push origin $(git rev-parse --abbrev-ref HEAD)",
    "git push origin `cat branch.txt`",
    "B=main; git push origin $B",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("ask");
  });

  // third security review: inline -c aliases, alias chains, shell aliases, shell expansion
  it.each([
    "git -c alias.p=push p origin main",
    "git -c alias.x=\"!git push origin main\" x",
    "git push origin ma{in,}",
    "git push origin ma?n",
    "git push origin ~/x:main",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("ask");
  });

  // fourth security review: alias case, GIT_CONFIG_* environment, external git-<name> programs
  it.each([
    "git -c ALIAS.P=push p origin main",
    "git -c Alias.Ship=\"push origin main\" SHIP",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin main",
    "git pushall",
    // fifth review: options that take a value, --config-env, non-plain subcommand words
    "git --git-dir .git push origin main",
    "git --work-tree . push origin main",
    "git --config-env alias.p=PUSHCMD p",
    "git --config-env=alias.p=PUSHCMD p",
    // sixth review: push config injection, command-running built-ins, GIT_CONFIG / HOME overrides
    "git -c remote.origin.push=refs/heads/x:refs/heads/main push",
    "git -c include.path=/tmp/evil status",
    "git submodule foreach git push origin main",
    "git rebase --exec \"git push\" HEAD~1",
    "GIT_CONFIG_GLOBAL=/tmp/c git p",
    "Git_Config_Count=1 GIT p",
    "HOME=/tmp/fake git status",
  ])("asks before %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("ask");
  });

  it.each(["git status -s", "git log --oneline -5", "git diff --stat", "git lfs ls-files", "git worktree list"])("allows the built-in %s", (command) => {
    expect(decisionOf(guardCommands(shell(command)))).toBe("allow");
  });

  it("follows an alias chain and asks for a shell alias", () => {
    const repo = repoWithAliases("hook-alias-chain-", {
      p1: "p2",
      p2: "push origin main",
      sh: "!echo hi",
      st: "status -s",
      opt: "-c x.y=z push origin main",
      ext: "nonexistent-tool",
    });
    try {
      expect(decisionOf(guardCommands({ ...shell("git p1"), cwd: repo }))).toBe("ask");
      expect(decisionOf(guardCommands({ ...shell("git sh"), cwd: repo }))).toBe("ask");
      expect(decisionOf(guardCommands({ ...shell("git opt"), cwd: repo }))).toBe("ask");
      expect(decisionOf(guardCommands({ ...shell("git ext"), cwd: repo }))).toBe("ask");
      expect(decisionOf(guardCommands({ ...shell("git st"), cwd: repo }))).toBe("allow");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, GIT_PROCESS_TIMEOUT);

  it("asks before a git alias that pushes", () => {
    const repo = repoWithAliases("hook-alias-", { ship: "push origin main" });
    try {
      expect(decisionOf(guardCommands({ ...shell("git ship"), cwd: repo }))).toBe("ask");
      expect(decisionOf(guardCommands({ ...shell("git status"), cwd: repo }))).toBe("allow");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, GIT_PROCESS_TIMEOUT);

  it("finds Anchor.toml in a parent directory, like Anchor does", () => {
    const out = guardCommands({ ...shell("anchor test"), cwd: path.resolve("guard/programs/presign-guard") }) as { hookSpecificOutput: { permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("devnet");
  });

  it("asks before anchor test when no Anchor.toml is found (unknown is not local)", () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "hook-anchor-"));
    try {
      expect(decisionOf(guardCommands({ ...shell("anchor test"), cwd: empty }))).toBe("ask");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("names the Anchor.toml cluster when the command states none", () => {
    const out = guardCommands({ ...shell("cd guard && anchor deploy"), cwd: process.cwd() }) as { hookSpecificOutput: { permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("devnet (the cluster in Anchor.toml)");
  });

  it("allows anchor test against a local validator", () => {
    expect(decisionOf(guardCommands({ ...shell("anchor test --provider.cluster localnet"), cwd: process.cwd() }))).toBe("allow");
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
