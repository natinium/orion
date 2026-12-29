/**
 * Central source of truth for Orion's pinned working-set versions, engine
 * floors, protocol revisions, and governance constants.
 *
 * `@orionstack/core` is the zero-heavy-dependency kernel: everything in this
 * file must stay platform-agnostic (web-standard globals only) and additive.
 */

/** npm package name of the Orion kernel package. */
export const ORION_PACKAGE_NAME = "@orionstack/core";

/** Version of the Orion kernel package. */
export const ORION_VERSION = "0.1.0";

/** Supported Node.js engine floor shared by every Orion workspace package. */
export const ORION_NODE_ENGINE = "^22.12.0 || ^24.0.0 || >=26.0.0";

/** Model Context Protocol specification revision Orion v0.1 targets. */
export const ORION_MCP_SPEC_VERSION = "2025-11-25";

/**
 * Soft cap on plugins merged into a single Orion config. Doubles as the
 * type-level merge depth bound for {@link MergePluginBucket}, so inference
 * always terminates cleanly even for pathological plugin graphs.
 */
export const ORION_PLUGIN_SOFT_CAP = 20;

/** Plugin count at which Orion tooling starts warning about inference weight. */
export const ORION_PLUGIN_WARN_THRESHOLD = 18;

/** Process exit codes used by every Orion CLI command and harness session. */
export const EXIT_CODES = {
  ABORTED_CONFIRMATION: 3,
  OK: 0,
  RUNTIME_ERROR: 1,
  SECURITY_VIOLATION: 4,
  VALIDATION_OR_MISSING_FLAGS: 2,
} as const;

/** Known npm squat / impersonator package names blocked by Orion tooling. */
export const SQUAT_BLOCKLIST = [
  "autumn",
  "useautumn",
  "@useautumn/autumn",
  "chapa",
  "chapa-node",
  "paystack",
  "wasp",
] as const;

/** A package name present in {@link SQUAT_BLOCKLIST}. */
export type SquatPackageName = (typeof SQUAT_BLOCKLIST)[number];

/**
 * Verified `v0.1` working set: the exact dependency versions Orion generates
 * into applications and verifies in `orion check`. Single source of truth for
 * the compiler, templates, and compatibility gates.
 */
export const PINNED_VERSIONS = {
  "@ai-sdk/anthropic": "4.0.125",
  "@ai-sdk/google": "4.0.149",
  "@ai-sdk/openai": "4.0.141",
  "@napi-rs/keyring": "2.1.3",
  "@axe-core/playwright": "4.14.1",
  "@json-render/core": "0.24.0",
  "@libsql/client": "0.18.0",
  "@modelcontextprotocol/sdk": "1.32.3",
  "@neondatabase/serverless": "1.2.2",
  "@orpc/client": "1.17.4",
  "@orpc/contract": "1.17.4",
  "@orpc/openapi": "1.17.4",
  "@orpc/react-query": "1.17.4",
  "@orpc/server": "1.17.4",
  "@playwright/test": "1.66.1",
  "@scalar/nextjs-api-reference": "0.12.32",
  "@t3-oss/env-nextjs": "0.13.11",
  "@tanstack/react-form": "1.33.6",
  "@tanstack/react-query": "5.108.9",
  "@tanstack/react-table": "9.3.1",
  ai: "7.1.15",
  "ai-sdk-ollama": "4.7.1",
  "better-auth": "1.7.31",
  cn: "0.5.2",
  "drizzle-kit": "0.31.11",
  "drizzle-orm": "0.45.4",
  "drizzle-zod": "0.8.3",
  msw: "3.0.12",
  "mcp-handler": "2.6.0",
  next: "16.5.3",
  nuqs: "2.10.3",
  oxfmt: "0.83.0",
  oxlint: "1.98.0",
  "oxlint-tsgolint": "7.1.2000",
  "radix-ui": "1.9.1",
  react: "19.3.1",
  "react-dom": "19.3.1",
  shadcn: "4.24.1",
  tailwindcss: "4.3.5",
  vitest: "5.1.2",
  zod: "4.6.7",
  zustand: "5.1.0",
  // Task 11A — pipeline pins consumed by the init recipe chain options.
  "@tailwindcss/turbopack": "4.3.5",
  typescript: "7.1.2",
  "@types/node": "24.19.5",
  "@types/react": "19.3.4",
  "@types/react-dom": "19.3.0",
  "@vitejs/plugin-react": "6.3.1",
  jsdom: "31.3.0",
  "@testing-library/dom": "10.4.2",
  "@testing-library/jest-dom": "6.10.0",
  "@testing-library/react": "16.3.3",
} as const;
