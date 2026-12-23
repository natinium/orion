import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // The kernel, MCP server, and TUI must stay deterministic and offline;
    // bound workers so adversarial CI machines cannot OOM on parallel suites.
    maxWorkers: 4,
  },
});
