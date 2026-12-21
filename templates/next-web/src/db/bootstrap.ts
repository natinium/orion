import { sql } from "drizzle-orm";
import type { OrionDatabase } from "./index";

/**
 * Raw-SQL schema bootstrap for libSQL deployments (tests, E2E, local dev).
 * Production uses `pnpm db:push` (drizzle-kit) instead; the postgres path is
 * out of scope here because DDL differs per dialect.
 *
 * `IF NOT EXISTS` everywhere makes repeated calls idempotent, so suites can
 * call `ensureSchema()` in `beforeAll` after wiping tables.
 */
const DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "user" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL UNIQUE,
    "email_verified" INTEGER NOT NULL DEFAULT 0,
    "image" TEXT,
    "created_at" INTEGER NOT NULL,
    "updated_at" INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "session" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "token" TEXT NOT NULL UNIQUE,
    "expires_at" INTEGER NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "active_organization_id" TEXT,
    "created_at" INTEGER NOT NULL,
    "updated_at" INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "session_user_id_idx" ON "session" ("user_id")`,
  `CREATE TABLE IF NOT EXISTS "account" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "account_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "id_token" TEXT,
    "access_token_expires_at" INTEGER,
    "refresh_token_expires_at" INTEGER,
    "scope" TEXT,
    "password" TEXT,
    "created_at" INTEGER NOT NULL,
    "updated_at" INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "verification" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" INTEGER NOT NULL,
    "created_at" INTEGER,
    "updated_at" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS "organization" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL UNIQUE,
    "logo" TEXT,
    "metadata" TEXT,
    "created_at" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS "member" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "organization_id" TEXT NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "role" TEXT NOT NULL DEFAULT 'member',
    "created_at" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS "invitation" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "organization_id" TEXT NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
    "inviter_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expires_at" INTEGER NOT NULL,
    "created_at" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS "todos" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "title" TEXT NOT NULL,
    "completed" INTEGER NOT NULL DEFAULT 0,
    "created_at" INTEGER NOT NULL,
    "updated_at" INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "todos_user_id_idx" ON "todos" ("user_id")`,
];

/** Creates every table idempotently. libSQL/file URLs only. */
export async function ensureSchema(database: OrionDatabase): Promise<void> {
  for (const statement of DDL) {
    await database.run(sql.raw(statement));
  }
}

/** Drops every Orion table — used by security suites to seed from zero. */
export async function wipeSchema(database: OrionDatabase): Promise<void> {
  const drops = [
    "todos",
    "invitation",
    "member",
    "organization",
    "verification",
    "account",
    "session",
    "user",
  ];
  for (const table of drops) {
    await database.run(sql.raw(`DROP TABLE IF EXISTS "${table}"`));
  }
}
