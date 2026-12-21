import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit schema push/generate for the Orion reference template.
 * `DATABASE_URL` defaults to a local libSQL file so `pnpm db:push` works
 * offline on a fresh clone. libSQL fails with SQLITE_CANTOPEN (14) when the
 * parent directory is missing, so file URLs get their directory created
 * upfront (mirrors the lazy db binding in `src/db/index.ts`).
 */
const rawUrl = process.env.DATABASE_URL ?? "file:./.data/local.db";
if (rawUrl.startsWith("file:")) {
  const path = rawUrl.slice("file:".length);
  if (path.length > 0 && !path.includes(":memory:")) {
    mkdirSync(dirname(path), { recursive: true });
  }
}

export default defineConfig({
  dialect: "turso",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: rawUrl,
  },
});
