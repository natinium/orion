import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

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

/** Local file path behind a `file:` URL (null for memory/remote URLs). */
function libsqlFilePath(url: string): string | null {
  if (!url.startsWith("file:")) {
    return null;
  }
  const raw = url.slice("file:".length);
  return raw.includes(":memory:") ? null : raw;
}

function createDb(): OrionDatabase {
  const url = env.DATABASE_URL;
  if (isPostgresUrl(url)) {
    return drizzleNeonHttp(url, { schema }) as unknown as OrionDatabase;
  }
  const path = libsqlFilePath(url);
  if (path) {
    // libSQL fails with SQLITE_CANTOPEN (14) if the parent dir is missing —
    // fresh clones and CI runners must not need manual setup steps.
    mkdirSync(dirname(path), { recursive: true });
  }
  const client = createClient({ url });
  return drizzleLibsql(client, { schema });
}

let instance: OrionDatabase | null = null;

/**
 * Lazily-bound database: importing this module never opens a connection, so
 * `next build` page-data collection, Prerender workers and cold starts do not
 * require a live database. The first property access resolves (and caches)
 * the real Drizzle instance and forwards calls bound to it.
 */
export const db: OrionDatabase = new Proxy({} as OrionDatabase, {
  get(_target, prop) {
    instance ??= createDb();
    const source = instance as unknown as Record<string | symbol, unknown>;
    const value = source[prop];
    return typeof value === "function" ? (value as () => unknown).bind(instance) : value;
  },
});
