import { defineConfig } from "vitest/config";

/**
 * Root-level scripts project — unit tests for the standalone scripts that
 * support the local-install UX (`scripts/install-local.mjs`). The scripts
 * themselves are guarded (`import.meta.url === argv[1]` main gate), so
 * importing them here is side-effect-free.
 */
export default defineConfig({
  test: {
    name: "scripts",
    include: ["__tests__/**/*.test.ts"],
    environment: "node",
  },
});
