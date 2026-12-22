import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Orion template test runner.
 *
 * Default environment is `node` — the security suites (DAL, MCP, Flight
 * adversarial payloads) exercise real server modules where `@t3-oss/env`
 * runs in server mode. The single React component suite opts into jsdom via
 * the `@vitest-environment jsdom` pragma. `server-only` is aliased to a stub
 * so server modules import cleanly — the app itself never runs outside RSC.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "server-only": fileURLToPath(
        new URL("./src/__tests__/stubs/server-only.ts", import.meta.url),
      ),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    // Security suites share one in-memory libsql database per process, so
    // test FILES must not run concurrently (wipeSchema/ensureSchema would
    // race). Sequential files keep the suites deterministic; per-test
    // concurrency inside a file is untouched.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "file::memory:?cache=shared",
      BETTER_AUTH_SECRET: "orion-test-secret-7f3a9d2c1b",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      ORION_MCP_RESOURCE_URI: "https://test.orion.local/api/mcp",
    },
  },
});
