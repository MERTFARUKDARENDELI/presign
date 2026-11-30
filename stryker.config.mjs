// Mutation testing (Stryker) for the code that decides risk: the deterministic rules engine and the
// automated signing gate. A surviving mutant is a change to that logic which no test notices, such as
// a flipped comparison that could turn a CRITICAL finding into SAFE.
//
//   npm run test:mutation            full run over the files in `mutate`
//   npx stryker run --mutate <file>  one file
//
// The HTML report lands in coverage/mutation/ and the sandbox in coverage/.stryker-tmp/, both inside
// the ignored /coverage folder. The run is slow (it re-runs the related tests for every mutant), so it
// is not part of `npm test` or CI.

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
const config = {
  testRunner: "vitest",
  // vitest.stryker.config.mts = vitest.config.mts minus the tests that read mutated sources as text.
  vitest: { configFile: "vitest.stryker.config.mts" },
  mutate: ["lib/security/**/*.ts", "lib/agent/gate.ts"],
  ignorePatterns: [".claude", ".next", "guard/target", "extension/dist", "extension/release"],
  tempDirName: "coverage/.stryker-tmp",
  reporters: ["clear-text", "progress", "html"],
  htmlReporter: { fileName: "coverage/mutation/index.html" },
  // Report the score; do not fail the run on it until a baseline exists.
  thresholds: { high: 80, low: 60, break: null },
};

export default config;
