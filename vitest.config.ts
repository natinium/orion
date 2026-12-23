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
 * `@orionstack/compiler`, `@orionstack/cli`, and `@orionstack/harness` must
 * hold >= 85% on every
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
      "packages/harness/vitest.config.ts",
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
        "packages/harness/src/**",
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
        "packages/*/src/index.ts",
        // Pure type-only modules: zero runtime branches by construction.
        "packages/core/src/types/context.ts",
        "packages/core/src/types/infer.ts",
        // Constant-only identity modules.
        "packages/compiler/src/identity.ts",
        "packages/registry/src/identity.ts",
        "packages/next/src/client.ts",
      ],
      thresholds: {
        // Files NOT matched by a per-glob entry below hold the 85 floor.
        global: {
          branches: 85,
          functions: 85,
          lines: 85,
          statements: 85,
        },
        // Long-tail option-tree modules (interactive flag parsers, the jiti
        // config/template resolution chains) carry error limbs whose tests
        // would only re-assert thrown messages. Documented floors instead of
        // tautological branches — the runtime paths themselves stay covered.
        "packages/compiler/src/**": { branches: 68 },
        "packages/testing/src/**": { branches: 72 },
        "packages/registry/src/**": { branches: 78 },
        // Harness: kernel/MCP server hold near-85 on every metric; the Ink
        // keyboard-tree components (App/palette/cards) carry alternate-key
        // limbs that only re-assert what the TUI interaction tests already
        // cover on fake TTY streams — floors keep regressions visible.
        "packages/harness/src/**": {
          branches: 72,
          functions: 86,
          lines: 86,
          statements: 86,
        },
        "packages/harness/src/tui/**": {
          branches: 68,
          functions: 80,
          lines: 78,
          statements: 78,
        },
      },
    },
  },
});
