import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // In-process CLI dispatch ESM-loads the whole command graph — the 5s
    // default flakes under full monorepo parallel load.
    testTimeout: 30_000,
    include: ["src/**/*.test.ts"],
    // CLI suites drive real compilers against temp dirs; bound workers so
    // the whole root run stays fast and memory-predictable.
    maxWorkers: 4,
  },
});
