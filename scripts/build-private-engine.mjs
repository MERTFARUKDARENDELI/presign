// Builds public/private-engine.js: the transaction analysis for private mode (/private, plan 2.1), to run in the browser.
// It is the server's own code (lib/transaction/analyze.ts and everything it calls), so both give the same verdict.
//
// What is swapped, and nothing else: the RPC settings (the person's own endpoint), the log and metrics (nothing), and two
// Node modules a browser does not have. RugCheck and OtterSec are switched off by the same settings an operator has.
// Server-only modules enter the browser only when they are in REVIEWED: any other one (an AI client, the session secret,
// the approval key) stops the build, and so do an unresolved import and a setting (process.env) left in the output.
//
// Runs before `next build` and `next dev` (package.json); the file is generated and not committed.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "public", "private-engine.js");

/** Server module → what the browser gets instead (lib/private/). */
const REPLACED = {
  "lib/solana/config.ts": "rpc-config.ts",
  "lib/api/logger.ts": "silent.ts",
  "lib/api/metrics.ts": "silent.ts",
  "lib/anchor/inflate.ts": "inflate.ts",
  "node:crypto": "node-crypto.ts",
};

/** Modules marked "server-only" that may run in a browser: they hold no secret and reach the network only through rpcCall. */
const REVIEWED = new Set([
  "lib/transaction/analyze.ts",
  "lib/transaction/simulate.ts",
  "lib/anchor/source.ts",
  "lib/guard/analyze.ts",
  "lib/guard/holders.ts",
  "lib/multisig/analyze.ts",
  "lib/multisig/chain.ts",
  "lib/multisig/history.ts",
  "lib/multisig/payload.ts",
  "lib/presign/received-tokens.ts",
  "lib/presign/recipient-history.ts",
  "lib/solana/accounts.ts",
  "lib/solana/client.ts",
  "lib/solana/tokens.ts",
  "lib/token/age-source.ts",
  "lib/token/scanner.ts",
  "lib/trade/doves-price.ts",
  // These two also call an outside service, which the settings below switch off.
  "lib/token/rugcheck.ts",
  "lib/verify/upgrade.ts",
]);

const SETTINGS = {
  RUGCHECK_DISABLED: "true",
  OTTERSEC_DISABLED: "true",
  NODE_ENV: "production",
  NEXT_PUBLIC_GUARD_PROGRAM_ID: process.env.NEXT_PUBLIC_GUARD_PROGRAM_ID ?? "",
};

const rel = (file) => path.relative(root, file).split(path.sep).join("/");
const swapped = (name) => path.join(root, "lib", "private", REPLACED[name]);

/** The bundled code. `entry` is only for the test that an unreviewed module stops the build. */
export async function bundlePrivateEngine(entry = "lib/private/engine.ts") {
  const problems = [];
  const bundle = await rolldown({
    input: path.join(root, entry),
    platform: "browser",
    tsconfig: path.join(root, "tsconfig.json"),
    transform: {
      define: { ...Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])), "process.env": "({})" },
      inject: { Buffer: ["buffer", "Buffer"] },
    },
    onLog: (level, log) => {
      if (level === "warn") problems.push(log.message);
    },
    plugins: [
      {
        name: "presign-private-engine",
        async resolveId(source, importer) {
          if (source === "server-only") {
            if (!REVIEWED.has(rel(importer))) problems.push(`${rel(importer)} is server-only and not reviewed for the browser`);
            return "\0server-only";
          }
          if (source in REPLACED) return swapped(source);
          const found = await this.resolve(source, importer, { skipSelf: true });
          return found && rel(found.id) in REPLACED ? swapped(rel(found.id)) : found;
        },
        load: (id) => (id === "\0server-only" ? "export {}" : null),
      },
    ],
  });
  try {
    const { output } = await bundle.generate({ format: "esm", minify: true, codeSplitting: false });
    const { code } = output[0];
    if (output.length !== 1) problems.push(`expected one file, got ${output.length}`);
    if (/\bprocess\.env\b/.test(code)) problems.push("a setting (process.env) is left in the output");
    if (problems.length === 0) return { code, modules: output[0].moduleIds.map(rel) };
  } catch (error) {
    problems.push(error.message);
  } finally {
    await bundle.close();
  }
  throw new Error(`private engine not built:\n- ${[...new Set(problems)].join("\n- ")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code } = await bundlePrivateEngine();
  if ((await readFile(OUT, "utf8").catch(() => null)) !== code) await writeFile(OUT, code);
  console.log(`Private mode engine: ${rel(OUT)} (${Math.round(code.length / 1024)} KB)`);
}
