import { defineConfig } from "vitest/config";

/**
 * Bench harness smoke project — imports the shared benchmark harness and
 * syntax-checks every bench runner so a `ReferenceError` (or any top-level
 * load crash) in `bench/**` fails `pnpm test` in CI before the live
 * benchmark workflows ever run. Runners execute `main()` at import time by
 * design (strictly live), so they are validated via `node --check` here and
 * via oxlint `no-undef` in the lint gate — never imported.
 */
export default defineConfig({
  test: {
    name: "bench",
    include: ["__tests__/**/*.test.ts"],
    environment: "node",
  },
});
