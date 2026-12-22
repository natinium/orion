import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // 8 GB is plenty for every compiler suite (memfs composition, ts-morph
    // projects, temp-dir fixtures); keeps adversarial OOM dumps impossible.
    maxWorkers: 4,
  },
});
