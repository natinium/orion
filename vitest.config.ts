import { defineConfig } from "vitest/config";

/**
 * Root Vitest 5 configuration — unified multi-project runner.
 *
 * `projects` (Vitest 5) replaces the removed `vitest.workspace.ts`: every
 * workspace that ships tests registers its own config file here, so a single
 * root `vitest run --coverage` (or `vitest related`) executes node unit tests
 * and jsdom component tests through one fast root runner.
 *
 * Coverage is enforced only where Orion demands bulletproof guarantees:
 * `@orionstack/core` and `@orionstack/next` must hold >= 85% on every metric.
 */
export default defineConfig({
  test: {
    projects: [
      "packages/core/vitest.config.ts",
      "packages/next/vitest.config.ts",
      "packages/registry/vitest.config.ts",
      "packages/compiler/vitest.config.ts",
      "templates/*/vitest.config.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "packages/core/src/**",
        "packages/next/src/**",
        "packages/registry/src/**",
        "packages/compiler/src/**",
      ],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/dist-types/**",
        "**/__tests__/**",
        "**/*.d.ts",
        "**/*.test.ts",
        "**/*.test.tsx",
      ],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
    },
  },
});
