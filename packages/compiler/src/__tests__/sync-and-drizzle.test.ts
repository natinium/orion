import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrionManifestSchema } from "@orionstack/core";
import { verifyMcpLockfile } from "@orionstack/next";
import { createJiti } from "jiti";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSync } from "../sync";

/**
 * Sync acceptance fixtures:
 * - `todos`: the REAL template feature sources (zod-runtime descriptors via
 *   `z.toJSONSchema` — the hand-written pattern), copied from the workspace.
 * - `invoices`: a compiler-shaped feature (descriptor literals) with its own
 *   api/schema files, added by the test — mirroring `orion g feature` + sync.
 *
 * `.orion/mcp-lock.json` MUST contain BOTH features' digests and pass
 * `@orionstack/next`'s `verifyMcpLockfile` — the zero-mismatch contract.
 */

const TODOS_MCP = `
  import { z } from "zod";
  import { computeToolDescriptorHash, type OrionToolDescriptor } from "@orionstack/next";
  import type { McpServer } from "@modelcontextprotocol/server";
  import type { OrionSessionDto } from "@orionstack/core";
  import * as dal from "./dal";
  import { createTodoInputSchema, listTodosInputSchema, toggleTodoInputSchema } from "./schema";
  void computeToolDescriptorHash;
  const listTodosInputJson = z.toJSONSchema(listTodosInputSchema, { io: "input" });
  const createTodoInputJson = z.toJSONSchema(createTodoInputSchema, { io: "input" });
  const toggleTodoInputJson = z.toJSONSchema(toggleTodoInputSchema, { io: "input" });
  export const todoToolDescriptors = [
    {
      description: "List the authenticated user's todos, optionally filtered by completion state.",
      inputSchemaJson: listTodosInputJson,
      name: "list_todos",
    },
    {
      description: "Create a todo for the authenticated user with a non-empty title (max 280 chars).",
      inputSchemaJson: createTodoInputJson,
      name: "create_todo",
    },
    {
      description: "Toggle the completion state of one of the authenticated user's todos by id.",
      inputSchemaJson: toggleTodoInputJson,
      name: "toggle_todo",
    },
  ] as const satisfies readonly OrionToolDescriptor[];
  export function registerTodoTools(server: McpServer, session: OrionSessionDto): void {
    void server;
    void session;
  }
`;
const TODOS_SCHEMA = `
  import { z } from "zod";
  export const listTodosInputSchema = z.object({ completed: z.boolean().optional() });
  export const createTodoInputSchema = z.object({ title: z.string().trim().min(1).max(280) });
  export const toggleTodoInputSchema = z.object({ id: z.string().min(1) });
`;
const TODOS_API = `
  export const listTodos = async () => [];
  export const createTodo = async () => ({});
  export const toggleTodo = async () => ({});
  export const deleteTodo = async () => ({});
`;
const TODOS_DRIZZLE = `
  import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
  import { user } from "./auth";
  export const todos = sqliteTable("todos", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  }, (table) => [index("todos_user_id_idx").on(table.userId)]);
`;
const AUTH_DRIZZLE = `
  import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
  export const user = sqliteTable("user", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  });
`;
const INVOICES_MCP = `
  import type { McpServer } from "@modelcontextprotocol/server";
  import type { OrionSessionDto } from "@orionstack/core";
  import * as dal from "./dal";
  void dal;
  export const invoiceToolDescriptors = [
    {
      name: "list_invoices",
      description: "List the authenticated user's invoices.",
      inputSchemaJson: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: { paid: { type: "boolean" } },
      },
    },
    {
      name: "create_invoice",
      description: "Create an invoice for the authenticated user.",
      inputSchemaJson: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: { total: { type: "number" } },
        required: ["total"],
      },
    },
  ] as const;
`;
const INVOICES_API = `
  export const listInvoices = async () => [];
  export const createInvoice = async () => ({});
`;
const INVOICES_DRIZZLE = `
  import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
  import { user } from "./auth";
  export const invoices = sqliteTable("invoices", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    total: integer("total").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  });
`;

describe("runSync (todos + invoices lockfile acceptance)", () => {
  let projectRoot = "";

  beforeAll(async () => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-sync-"));
    // Manifest (as init would have written).
    const manifest = OrionManifestSchema.parse({
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: ["todos"],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: ["auth", "mcp"],
      preset: "a0",
      projectName: "sync-fixture",
      reproducibleCommand: "pnpm dlx @orionstack/cli@0.1.0 init sync-fixture",
      updatedAt: new Date().toISOString(),
      version: "1",
    });
    writeFileSync(
      join(projectRoot, "orion.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    // todos feature (REAL template-shaped sources).
    mkdirs(join(projectRoot, "src/features/todos"));
    writeFileSync(join(projectRoot, "src/features/todos/mcp.ts"), dedent(TODOS_MCP), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/schema.ts"), dedent(TODOS_SCHEMA), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/dal.ts"), dedent(`export {};`), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/api.ts"), dedent(TODOS_API), "utf8");
    mkdirs(join(projectRoot, "src/db/schema"));
    writeFileSync(join(projectRoot, "src/db/schema/todos.ts"), dedent(TODOS_DRIZZLE), "utf8");
    writeFileSync(join(projectRoot, "src/db/schema/auth.ts"), dedent(AUTH_DRIZZLE), "utf8");
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("pins todos digests on the first sync and passes verifyMcpLockfile", async () => {
    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.features).toEqual(["todos"]);
    expect([...result.tools].sort()).toEqual(["create_todo", "list_todos", "toggle_todo"]);

    const lock = JSON.parse(
      readFileSync(join(projectRoot, ".orion/mcp-lock.json"), "utf8"),
    ) as Record<string, string>;
    expect(Object.keys(lock)).toHaveLength(3);

    const registry = (await createJiti(import.meta.url, { moduleCache: false }).import(
      join(projectRoot, ".orion/generated/mcp-registry.ts"),
    )) as { mcpToolDescriptors: Parameters<typeof verifyMcpLockfile>[0] };
    expect(() => verifyMcpLockfile(registry.mcpToolDescriptors, lock)).not.toThrow();

    // Machine-owned files were written; the manifest still validates.
    expect(result.flush.written).toContain(".orion/mcp-lock.json");
    expect(result.flush.updated).toContain("orion.json");
    expect(existsSync(join(projectRoot, ".orion/generated/rpc-routers.ts"))).toBe(true);
  });

  it("adds invoices digests after `orion g feature invoices` + sync", async () => {
    mkdirs(join(projectRoot, "src/features/invoices"));
    writeFileSync(join(projectRoot, "src/features/invoices/mcp.ts"), dedent(INVOICES_MCP), "utf8");
    writeFileSync(join(projectRoot, "src/features/invoices/api.ts"), dedent(INVOICES_API), "utf8");
    writeFileSync(join(projectRoot, "src/db/schema/invoices.ts"), dedent(INVOICES_DRIZZLE), "utf8");

    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.features).toEqual(["invoices", "todos"]);
    expect([...result.tools].sort()).toEqual([
      "create_invoice",
      "create_todo",
      "list_invoices",
      "list_todos",
      "toggle_todo",
    ]);

    const lock = JSON.parse(
      readFileSync(join(projectRoot, ".orion/mcp-lock.json"), "utf8"),
    ) as Record<string, string>;
    // BOTH features pinned — todos digests did not drift.
    expect(lock["list_todos"]).toMatch(/^[0-9a-f]{64}$/);
    expect(lock["create_invoice"]).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(lock)).toHaveLength(5);

    const registry = (await createJiti(import.meta.url, { moduleCache: false }).import(
      join(projectRoot, ".orion/generated/mcp-registry.ts"),
    )) as { mcpToolDescriptors: Parameters<typeof verifyMcpLockfile>[0] };
    expect(() => verifyMcpLockfile(registry.mcpToolDescriptors, lock)).not.toThrow();

    // rpc-routers: verb keys for both features, alphabetical and stable.
    const routers = readFileSync(join(projectRoot, ".orion/generated/rpc-routers.ts"), "utf8");
    expect(routers).toContain('import * as invoicesApi from "@/features/invoices/api";');
    expect(routers).toContain(
      '"invoices": { create: invoicesApi.createInvoice, list: invoicesApi.listInvoices },',
    );
    expect(routers).toContain(
      '"todos": { create: todosApi.createTodo, delete: todosApi.deleteTodo, list: todosApi.listTodos, toggle: todosApi.toggleTodo },',
    );

    // schema-registry: both drizzle modules re-exported.
    const schemaRegistry = readFileSync(
      join(projectRoot, ".orion/generated/schema-registry.ts"),
      "utf8",
    );
    expect(schemaRegistry).toContain('export * from "@/db/schema/invoices";');
    expect(schemaRegistry).toContain('export * from "@/db/schema/todos";');

    // Manifest features updated.
    const manifest = JSON.parse(readFileSync(join(projectRoot, "orion.json"), "utf8")) as {
      features: string[];
    };
    expect(manifest.features).toEqual(["invoices", "todos"]);
  });

  it("is deterministic: a second sync produces byte-identical registries", async () => {
    const before = readFileSync(join(projectRoot, ".orion/mcp-lock.json"), "utf8");
    const routersBefore = readFileSync(
      join(projectRoot, ".orion/generated/rpc-routers.ts"),
      "utf8",
    );
    const result = await runSync({ projectRoot, isTTY: false });
    expect(readFileSync(join(projectRoot, ".orion/mcp-lock.json"), "utf8")).toBe(before);
    expect(readFileSync(join(projectRoot, ".orion/generated/rpc-routers.ts"), "utf8")).toBe(
      routersBefore,
    );
    // Identical content → skipped, not rewritten.
    expect(result.flush.skipped).toContain(".orion/generated/rpc-routers.ts");
  });

  it("warns on unsafe drizzle changes (dropped column / table)", async () => {
    // Simulate a dropped column: rewrite the todos drizzle table without `completed`.
    writeFileSync(
      join(projectRoot, "src/db/schema/todos.ts"),
      dedent(TODOS_DRIZZLE).replace(/completed: integer\("completed"[^\n]*\n/, ""),
      "utf8",
    );
    // Simulate a dropped table: remove invoices entirely.
    rmSync(join(projectRoot, "src/db/schema/invoices.ts"));

    const result = await runSync({ projectRoot, isTTY: false });
    const kinds = result.unsafeChanges.map((change) => change.kind);
    expect(kinds).toContain("column-dropped");
    expect(kinds).toContain("table-dropped");
    expect(result.unsafeChanges.some((change) => change.detail.includes('"completed"'))).toBe(true);
    expect(result.unsafeChanges.some((change) => change.detail.includes('"invoices"'))).toBe(true);

    // The new snapshot is persisted for the next comparison.
    const snapshot = JSON.parse(
      readFileSync(join(projectRoot, ".orion/schema-snapshot.json"), "utf8"),
    ) as Record<string, Record<string, string>>;
    expect(snapshot["todos"]).not.toHaveProperty("completed");
    expect(snapshot["invoices"]).toBeUndefined();
  });

  it("throws MANIFEST_CORRUPT for a broken manifest and CONFIG_INVALID when missing", async () => {
    const broken = mkdtempSync(join(tmpdir(), "orion-sync-broken-"));
    try {
      writeFileSync(join(broken, "orion.json"), "{ not json", "utf8");
      await expect(runSync({ projectRoot: broken, isTTY: false })).rejects.toMatchObject({
        code: "MANIFEST_CORRUPT",
      });
      rmSync(join(broken, "orion.json"));
      await expect(runSync({ projectRoot: broken, isTTY: false })).rejects.toMatchObject({
        code: "CONFIG_INVALID",
      });
    } finally {
      rmSync(broken, { force: true, recursive: true });
    }
  });
});

// ── CRLF regression: snapshots must be line-ending independent ─────────

const TODOS_DRIZZLE_MULTILINE = `import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth";
export const todos = sqliteTable("todos", {
  id: text("id").primaryKey(),
  userId: text("user_id", {
    length: 280,
  }).notNull().references(() => user.id, { onDelete: "cascade" }),
  title: text("title", {
    length: 280,
  }).notNull(),
  completed: integer("completed", {
    mode: "boolean",
  }).notNull().default(false),
  createdAt: integer("created_at", {
    mode: "timestamp",
  }).notNull(),
  updatedAt: integer("updated_at", {
    mode: "timestamp",
  }).notNull(),
}, (table) => [index("todos_user_id_idx").on(table.userId)]);
`;

describe("runSync (CRLF independence)", () => {
  let projectRoot = "";

  beforeAll(async () => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-sync-crlf-"));
    const manifest = OrionManifestSchema.parse({
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: ["todos"],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: ["auth", "mcp"],
      preset: "a0",
      projectName: "sync-crlf-fixture",
      reproducibleCommand: "pnpm dlx @orionstack/cli@0.1.0 init sync-crlf-fixture",
      updatedAt: new Date().toISOString(),
      version: "1",
    });
    writeFileSync(
      join(projectRoot, "orion.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    mkdirs(join(projectRoot, "src/features/todos"));
    writeFileSync(join(projectRoot, "src/features/todos/mcp.ts"), dedent(TODOS_MCP), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/schema.ts"), dedent(TODOS_SCHEMA), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/dal.ts"), dedent(`export {};`), "utf8");
    writeFileSync(join(projectRoot, "src/features/todos/api.ts"), dedent(TODOS_API), "utf8");
    mkdirs(join(projectRoot, "src/db/schema"));
    writeFileSync(join(projectRoot, "src/db/schema/auth.ts"), dedent(AUTH_DRIZZLE), "utf8");
    // Multi-line column initializers — the shape oxfmt emits in the template.
    writeFileSync(join(projectRoot, "src/db/schema/todos.ts"), TODOS_DRIZZLE_MULTILINE, "utf8");
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("baselines the snapshot from LF sources", async () => {
    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.unsafeChanges).toEqual([]);
    // Stored initializer texts keep LF newlines regardless of the OS that ran sync.
    const snapshot = JSON.parse(
      readFileSync(join(projectRoot, ".orion/schema-snapshot.json"), "utf8"),
    ) as Record<string, Record<string, string>>;
    expect(snapshot.todos?.completed).toBe(
      'integer("completed", {\n    mode: "boolean",\n  }).notNull().default(false)',
    );
  });

  it("reports zero unsafe changes when schema sources are checked out with CRLF", async () => {
    // Simulate git autocrlf on Windows: identical content, CRLF line endings.
    writeFileSync(
      join(projectRoot, "src/db/schema/todos.ts"),
      TODOS_DRIZZLE_MULTILINE.replace(/\n/g, "\r\n"),
      "utf8",
    );
    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.unsafeChanges).toEqual([]);
  });
});

// ── helpers ───────────────────────────────────────────────────────────

function mkdirs(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

function dedent(source: string): string {
  const lines = source.split("\n");
  while (lines.length > 0 && lines[0]!.trim() === "") {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") {
    lines.pop();
  }
  return lines.join("\n").replaceAll("  ", "") + "\n";
}
