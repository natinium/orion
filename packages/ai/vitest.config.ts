import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // All AI flows must stay deterministic and offline in tests.
    maxWorkers: 4,
  },
});
