import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Reflection suites do real fs/dts-inspection work; the default 5s
    // timeout flakes under full monorepo parallel load.
    testTimeout: 30_000,
    include: ["src/**/*.test.ts"],
  },
});
