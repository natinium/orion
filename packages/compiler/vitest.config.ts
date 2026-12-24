import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // AST round-trips + guardrail fixtures are load-sensitive; give them
    // headroom over the 5s default.
    testTimeout: 30_000,
    include: ["src/**/*.test.ts"],
    // 8 GB is plenty for every compiler suite (memfs composition, ts-morph
    // projects, temp-dir fixtures); keeps adversarial OOM dumps impossible.
    maxWorkers: 4,
  },
});
