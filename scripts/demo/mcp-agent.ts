/**
 * MCP agent demo (Trade Guard), for a screen recording: a scripted agent talks to the real Presign MCP server over stdio, the
 * way an agent framework would, and asks it about three trades before signing. The operator's policy
 * (scripts/demo/agent-policy.json: Jupiter venues only, $10 per order, 5x leverage, a price limit) is given to the MCP server
 * through PRESIGN_POLICY_FILE, not by the agent. Nothing is signed or sent; no key is involved.
 *
 *   npm run dev                                                  a Presign API to ask (or point PRESIGN_API_URL at one)
 *   npm run demo:mcp-agent                                       asks http://localhost:3000
 *   PRESIGN_API_URL=http://localhost:3107 npm run demo:mcp-agent
 *   npm run demo:mcp-agent -- --raw                              also print every JSON-RPC message (long ones cut)
 *   npm run demo:mcp-agent -- --pause=0                          no pause between steps (default 1500 ms)
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AGENT_STEPS, agentDecides, formatResult, type VerifyResult } from "./mcp-agent-steps.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiUrl = process.env.PRESIGN_API_URL ?? "http://localhost:3000";
const raw = process.argv.includes("--raw");
const pauseMs = Number(process.argv.find((a) => a.startsWith("--pause="))?.slice("--pause=".length) ?? 1500);
const TIMEOUT_MS = 90_000;

const server = spawn(process.execPath, [path.join(here, "../../mcp/server.ts")], {
  env: { ...process.env, PRESIGN_API_URL: apiUrl, PRESIGN_POLICY_FILE: path.join(here, "agent-policy.json") },
  stdio: ["pipe", "pipe", "inherit"],
});

type RpcResponse = { id: number; result?: Record<string, unknown>; error?: { message: string } };
const waiting = new Map<number, (r: RpcResponse) => void>();
const cut = (s: string) => (s.length > 240 ? `${s.slice(0, 240)}… (${s.length} chars)` : s);

createInterface({ input: server.stdout! }).on("line", (line) => {
  if (raw) console.log(`      ← ${cut(line)}`);
  let msg: RpcResponse;
  try {
    msg = JSON.parse(line) as RpcResponse;
  } catch {
    return; // not a JSON-RPC line: ignored, so the call it belongs to times out and the agent does not sign
  }
  waiting.get(msg.id)?.(msg);
  waiting.delete(msg.id);
});

let nextId = 1;
function send(method: string, params: Record<string, unknown>, notification = false): Promise<RpcResponse> | void {
  const id = notification ? undefined : nextId++;
  const line = JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });
  if (raw) console.log(`      → ${cut(line)}`);
  server.stdin!.write(`${line}\n`);
  if (id === undefined) return;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer to ${method} within ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
    waiting.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
  });
}

try {
  console.log(`\nPresign MCP agent demo. API: ${apiUrl}. Operator policy: scripts/demo/agent-policy.json\n`);
  const init = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "demo-trading-agent", version: "1.0.0" } })!;
  if (init.error) throw new Error(init.error.message);
  send("notifications/initialized", {}, true);
  const tools = await send("tools/list", {})!;
  const names = ((tools.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
  console.log(`Agent connected to the Presign MCP server. Tools: ${names.join(", ")}`);

  for (const [i, step] of AGENT_STEPS.entries()) {
    await sleep(pauseMs);
    console.log(`\n${i + 1}. Agent: "${step.intent}"`);
    console.log(`   Transaction: ${step.source}`);
    console.log(`   Agent → presign_verify_transaction${Object.keys(step.args).length > 1 ? ` (with ${Object.keys(step.args).filter((k) => k !== "transaction").join(", ")})` : ""}`);
    const res = await send("tools/call", { name: "presign_verify_transaction", arguments: step.args })!;
    const result = res.result as { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: VerifyResult } | undefined;
    if (res.error || !result || result.isError || !result.structuredContent) {
      console.log(`   Presign: no answer (${res.error?.message ?? result?.content?.[0]?.text ?? "empty result"})`);
      console.log(`   Agent decision: does not sign. ${agentDecides(undefined).reason}.`);
      continue;
    }
    for (const line of formatResult(result.structuredContent)) console.log(`   Presign  ${line}`);
    const decision = agentDecides(result.structuredContent.gate);
    console.log(`   Agent decision: ${decision.sign ? "may sign" : "does not sign"}. ${decision.reason[0].toUpperCase()}${decision.reason.slice(1)}.`);
  }
  console.log("\nNo transaction was signed or sent.\n");
} catch (error) {
  console.error(`\nDemo stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  server.stdin!.end();
  server.kill();
}
