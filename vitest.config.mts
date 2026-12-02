import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname),
      // `server-only` throws outside the React server bundle; tests run server code directly.
      "server-only": path.resolve(import.meta.dirname, "tests/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // Component tests (.test.tsx) opt in to a DOM with `// @vitest-environment jsdom`; everything else runs in node.
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    setupFiles: ["tests/setup.ts"],
    // Route tests stand in for one trusted proxy: each request's X-Forwarded-For is its client address.
    env: { PRESIGN_TRUSTED_PROXY_HOPS: "1" },
  },
});
