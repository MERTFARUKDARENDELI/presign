import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

// Vitest config for mutation runs only (stryker.config.mjs). Stryker rewrites the files it mutates, so a
// test that reads those sources as text (catalog.test.ts scans lib/security/rules/*.ts for rule codes)
// sees instrumented code and fails before any mutant runs. Such tests still run in `npm test`.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      exclude: [...configDefaults.exclude, "tests/unit/catalog.test.ts"],
    },
  }),
);
