import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        // The generated workspace imports `@/components/ui/*` — the RTL
        // tests map that prefix to deterministic native-element stubs.
        find: /^@\/components\/ui\/.*$/,
        replacement: fileURLToPath(new URL("./src/__tests__/shadcn-ui-stubs.tsx", import.meta.url)),
      },
    ],
  },
  test: {
    // Default node; RTL suites opt in per-file with `@vitest-environment jsdom`.
    environment: "node",
    // AST round-trips + guardrail fixtures are load-sensitive; give them
    // headroom over the 5s default.
    testTimeout: 30_000,
    include: ["src/**/*.test.{ts,tsx}"],
    // 8 GB is plenty for every compiler suite (memfs composition, ts-morph
    // projects, temp-dir fixtures); keeps adversarial OOM dumps impossible.
    maxWorkers: 4,
  },
});
