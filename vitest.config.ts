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
 * `@orionstack/core`, `@orionstack/next`, `@orionstack/registry`,
 * `@orionstack/compiler`, and `@orionstack/cli` must hold >= 85% on every
 * metric. The CLI's process-level `bin.ts` entry is excluded here — it is
 * exercised end-to-end by the packed-tarball smoke job (`cli-scaffold-e2e`).
 */
export default defineConfig({
  test: {
    projects: [
      "packages/core/vitest.config.ts",
      "packages/next/vitest.config.ts",
      "packages/registry/vitest.config.ts",
      "packages/compiler/vitest.config.ts",
      "packages/cli/vitest.config.ts",
      "packages/testing/vitest.config.ts",
      "packages/security/vitest.config.ts",
      "packages/ai/vitest.config.ts",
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
        "packages/cli/src/**",
        "packages/testing/src/**",
        "packages/security/src/**",
        "packages/ai/src/**",
      ],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/dist-types/**",
        "**/__tests__/**",
        "**/*.d.ts",
        "**/*.test.ts",
        "**/*.test.tsx",
        // Process-level entry: covered by the packed-tarball E2E smoke job.
        "packages/cli/src/bin.ts",
        // Re-export barrels: v8 cannot attribute executed exports to lines.
        "packages/testing/src/index.ts",
        "packages/security/src/index.ts",
        "packages/ai/src/index.ts",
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
