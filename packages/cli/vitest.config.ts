import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // CLI suites drive real compilers against temp dirs; bound workers so
    // the whole root run stays fast and memory-predictable.
    maxWorkers: 4,
  },
});
