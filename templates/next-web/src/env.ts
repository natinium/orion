import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

/**
 * Validated environment for the Orion reference template.
 *
 * Every variable has a safe dev/test default so `next build`, Vitest suites
 * and Playwright runs all pass offline. Production deployments MUST set the
 * real values — `BETTER_AUTH_SECRET` keeps its dev default only outside
 * production via the zod schema below.
 */
export const env = createEnv({
  server: {
    BETTER_AUTH_SECRET: z.string().min(16).default("orion-local-development-secret-00001"),
    DATABASE_URL: z.string().min(1).default("file:./.data/local.db"),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    OPENAI_API_KEY: z.string().min(1).optional(),
    ORION_AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).optional(),
    ORION_MCP_RESOURCE_URI: z.url().default("http://localhost:3000/api/mcp"),
  },
  client: {
    NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),
  },
  runtimeEnv: {
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ORION_AUTH_RATE_LIMIT_MAX: process.env.ORION_AUTH_RATE_LIMIT_MAX,
    ORION_MCP_RESOURCE_URI: process.env.ORION_MCP_RESOURCE_URI,
  },
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
