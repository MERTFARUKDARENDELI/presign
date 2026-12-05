/**
 * Prints the four Trade Guard demo scenarios (scripts/demo/trade-guard-scenarios.ts) with what Presign says now and what the engine
 * said before Trade Guard. Offline and deterministic: real recorded mainnet data, the real rules, no RPC.
 *
 *   npm run demo:trade-guard            readable table
 *   npm run demo:trade-guard -- --json  the scenarios as JSON (inputs included, for pasting into /transaction)
 */
import { buildTradeGuardScenarios, type RatedRequest } from "@/scripts/demo/trade-guard-scenarios";

const scenarios = buildTradeGuardScenarios();

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(scenarios, null, 2));
} else {
  const line = (r: RatedRequest) => `${r.level} · ${r.gate}${r.status === "COMPLETE" ? "" : ` · ${r.status.toLowerCase().replaceAll("_", " ")}`}`;
  const signals = (r: RatedRequest) => r.signals.map((s) => `    ${s.severity.padEnd(8)} ${s.code.split(":")[0].padEnd(28)} ${s.title}`).join("\n") || "    (none)";
  scenarios.forEach((s, i) => {
    console.log(`\n${i + 1}. ${s.title}`);
    console.log(`   ${s.story}`);
    console.log(`   Source: ${s.source}`);
    console.log(`   Input: ${s.input.kind === "signature" ? `mainnet signature ${s.input.value}` : `unsigned transaction, ${Buffer.from(s.input.value, "base64").length} bytes (--json prints it)`}`);
    if (s.policy) console.log(`   Policy: ${JSON.stringify(s.policy.trading)}`);
    console.log(`\n   Before Trade Guard (${s.before.engine}): ${line(s.before)}`);
    console.log(signals(s.before));
    if (s.before.note) console.log(`    → ${s.before.note}`);
    if (s.withoutPolicy) {
      console.log(`\n   Now, risk rules only: ${line(s.withoutPolicy)}`);
      console.log(signals(s.withoutPolicy));
    }
    console.log(`\n   Now${s.policy ? ", with the policy" : ""}: ${line(s.after)}`);
    console.log(signals(s.after));
    for (const c of s.after.policy?.checks ?? []) if (c.status === "violation") console.log(`    → ${c.label}: ${c.findings[0]}`);
  });
  console.log("\nGate: block = an agent must not sign; require_human_review = a person decides; no_known_risk = nothing known against signing.\n");
}
