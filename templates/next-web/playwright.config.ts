import { defineConfig, devices } from "@playwright/test";

/**
 * Orion template E2E suite.
 *
 * Boots the real Next.js server against an isolated libSQL file and runs:
 * 1. proxy/header-bypass security probes,
 * 2. real authenticated CRUD with SSR hydration + persistence,
 * 3. @axe-core WCAG 2.1 AA audits,
 * 4. Scalar / MCP discovery smoke checks.
 *
 * Full Chromium E2E runs here and in CI (`template-e2e`) — never in
 * pre-commit or pre-push hooks.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["html"], ["github"]] : [["list"], ["html"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3211",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm db:push && pnpm exec next start --port 3211",
    url: process.env.E2E_BASE_URL ?? "http://localhost:3211",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NODE_ENV: "production",
      DATABASE_URL: "file:./.data/e2e.db",
      BETTER_AUTH_SECRET: "orion-e2e-secret-9d2c1b7f3a",
      // The suite signs up several users inside one rate-limit window —
      // raise the ceiling through the same validated knob deployments use.
      ORION_AUTH_RATE_LIMIT_MAX: "200",
      NEXT_PUBLIC_APP_URL: "http://localhost:3211",
      ORION_MCP_RESOURCE_URI: "http://localhost:3211/api/mcp",
    },
  },
});
