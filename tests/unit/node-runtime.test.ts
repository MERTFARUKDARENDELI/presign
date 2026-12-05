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

// The demo scripts run with node as package.json starts them. A JSON import without `with { type: "json" }` passes tsc,
// the bundler and every unit test, but stops node: lib/trade/dflow.ts broke `npm run demo:trade-guard` that way (2026-12-05).
describe("demo scripts run by node", () => {
  it("npm run demo:trade-guard prints the six scenarios", () => {
    const out = execFileSync(process.execPath, ["--no-warnings", "--experimental-transform-types", "--import", "./scripts/devnet/register.mjs", "scripts/demo/trade-guard.ts", "--json"], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    expect((JSON.parse(out) as unknown[]).length).toBe(6);
  }, 120_000); // the child process has its own timeout; vitest's default of 5 s is too short under full-suite load

  it("the MCP agent demo's steps load under node's type stripping", () => {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import("./scripts/demo/mcp-agent-steps.ts"); console.log(m.AGENT_STEPS.length)`], { encoding: "utf8", timeout: 60_000 });
    expect(out.trim()).toBe("3");
  }, 60_000);
});
