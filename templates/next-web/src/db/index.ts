import { createClient } from "@libsql/client";
import { drizzle as drizzleLibsql, type LibSQLDatabase } from "drizzle-orm/libsql";
import { drizzle as drizzleNeonHttp } from "drizzle-orm/neon-http";
import { env } from "@/env";
import * as schema from "./schema";

/**
 * Orion database binding.
 *
 * Default dialect is libSQL (`file:` URLs — local dev, tests, E2E). URLs
 * starting with `postgres://` / `postgresql://` route to Neon serverless
 * HTTP. Both drivers expose the identical Drizzle CRUD surface the DALs use,
 * so the union is collapsed at this single boundary (documented trade-off:
 * dialect-specific escape hatches are outside the Orion DAL contract).
 */
export type OrionDatabase = LibSQLDatabase<typeof schema>;

function isPostgresUrl(url: string): boolean {
  return url.startsWith("postgres://") || url.startsWith("postgresql://");
}

function createDb(): OrionDatabase {
  const url = env.DATABASE_URL;
  if (isPostgresUrl(url)) {
    return drizzleNeonHttp(url, { schema }) as unknown as OrionDatabase;
  }
  const client = createClient({ url });
  return drizzleLibsql(client, { schema });
}

export const db: OrionDatabase = createDb();
