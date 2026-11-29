import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Watchtower and the MCP server run with plain `node` (type stripping only, no build step), unlike the app, which
// TypeScript compiles. A TypeScript-only construct (a constructor parameter property, an enum, a namespace) passes
// tsc and every unit test but stops the service at start-up — found in watchtower/io.ts during the 2026-10-19
// remediation. Each module is loaded here exactly as the services load it.

const modules = [...readdirSync("watchtower").filter((f) => f.endsWith(".ts") && f !== "main.ts").map((f) => `./watchtower/${f}`), "./mcp/protocol.ts"];

describe("services run by plain node load without a build step", () => {
  it.each(modules)("%s loads under node's type stripping", (m) => {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(m)}); console.log("loaded")`], { encoding: "utf8", timeout: 60_000 });
    expect(out.trim()).toBe("loaded");
  });

  it("watchtower/main.ts starts and stops at its configuration check when nothing is configured", () => {
    let message = "";
    try {
      execFileSync(process.execPath, ["watchtower/main.ts"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, TELEGRAM_BOT_TOKEN: "", WATCH_MULTISIGS: "", WATCH_GUARDS: "", PRESIGN_POLICY_FILE: "" }, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      message = String((error as { stderr?: string }).stderr ?? "");
    }
    expect(message).toContain("Set TELEGRAM_BOT_TOKEN");
  });
});
