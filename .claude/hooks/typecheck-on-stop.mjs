#!/usr/bin/env node
// Stop hook: before Claude finishes a turn in which TypeScript files changed, run the project's
// typecheck (`npm run typecheck` = next typegen && tsc --noEmit). On errors, Claude is sent back to
// fix them instead of reporting the work as done. Unchanged files since the last green run are not
// re-checked (fingerprint cached in the OS temp folder). A second consecutive stop is never blocked,
// so a failure the model cannot fix ends as a visible warning, not a loop.

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const raw = readFileSync(0, "utf8");
const input = raw.trim() ? JSON.parse(raw) : {};
const cwd = input.cwd || process.cwd();

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

let root;
try {
  root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  process.exit(0); // not a git checkout: nothing to compare
}

const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const changed = status
  .split(/\r?\n/)
  .map((l) => l.slice(3).trim().replace(/^"|"$/g, "").split(" -> ").pop())
  .filter((f) => f && /\.(ts|tsx|mts|cts)$/.test(f) && !/(^|\/)(node_modules|\.next|coverage)\//.test(f))
  .sort();
if (changed.length === 0) process.exit(0);

// Installed for every project (user settings): only projects with a `typecheck` npm script are checked.
let hasTypecheck = false;
try {
  hasTypecheck = typeof JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.typecheck === "string";
} catch {
  /* no package.json */
}
if (!hasTypecheck) process.exit(0);

if (!existsSync(join(root, "node_modules"))) {
  out({ systemMessage: "Typecheck skipped: node_modules is missing (run npm ci)." });
}

const fingerprint = createHash("sha256")
  .update(changed.map((f) => {
    try {
      const s = statSync(join(root, f));
      return `${f}:${s.size}:${s.mtimeMs}`;
    } catch {
      return `${f}:deleted`;
    }
  }).join("\n"))
  .digest("hex");
const cacheFile = join(tmpdir(), `presign-typecheck-${createHash("sha256").update(root).digest("hex").slice(0, 16)}.json`);
try {
  if (JSON.parse(readFileSync(cacheFile, "utf8")).fingerprint === fingerprint) process.exit(0);
} catch {
  /* no cache yet */
}

const run = spawnSync("npm", ["run", "typecheck"], { cwd: root, encoding: "utf8", shell: process.platform === "win32", timeout: 200_000 });
if (run.status === 0) {
  writeFileSync(cacheFile, JSON.stringify({ fingerprint, at: new Date().toISOString() }));
  process.exit(0);
}

const log = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
const errors = log.split(/\r?\n/).filter((l) => /error TS\d+|Type error|Error:/.test(l)).slice(0, 30);
const summary = errors.length ? errors.join("\n") : log.trim().split(/\r?\n/).slice(-20).join("\n");
const timedOut = run.error?.code === "ETIMEDOUT";

if (input.stop_hook_active) {
  out({ systemMessage: `Typecheck is still failing${timedOut ? " (timed out)" : ""} after a fix attempt. Do not report this work as complete.\n${summary}` });
}
out({
  decision: "block",
  reason: `npm run typecheck ${timedOut ? "timed out" : "failed"} for the changed TypeScript files (${changed.length}). Fix the errors, or say plainly that the code does not typecheck, before finishing:\n${summary}`,
});
