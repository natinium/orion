import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Decision mocks must stay fully deterministic and offline; bound workers
    // so adversarial CI machines cannot OOM on parallel suites.
    maxWorkers: 4,
  },
});
