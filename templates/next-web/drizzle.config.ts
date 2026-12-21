import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit schema push/generate for the Orion reference template.
 * `DATABASE_URL` defaults to a local libSQL file so `pnpm db:push` works
 * offline on a fresh clone.
 */
export default defineConfig({
  dialect: "turso",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "file:./.data/local.db",
  },
});
