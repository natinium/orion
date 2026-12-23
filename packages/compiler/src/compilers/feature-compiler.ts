import { OrionError } from "@orionstack/core";
import { z } from "zod";
import type { OrionFeatureCrudBlueprint } from "@orionstack/core";
import { camel, isValidSlug, pluralize, pascal, singularize, snake } from "../internal/names";
import { createVfs } from "../vfs";
import { flushVfsWithGuardrails } from "../guardrails/flush";
import type { FlushOptions, FlushResult } from "../guardrails/flush";
import { runSync } from "../sync";
import type { SyncResult } from "../sync";

/**
 * `feature.crud` compiler — generates the full vertical slice with the SAME
 * proven runtime patterns as the next-web reference template:
 *
 * 1. Drizzle table + Zod v4 schemas + wire-stable DTO (client-safe).
 * 2. Tenant-scoped DAL (`"server-only"`, session-user isolation, typed
 *    `AUTH_FORBIDDEN` with `forbidden_or_not_found` — no existence oracle).
 * 3. oRPC procedures behind the session middleware (typed error map).
 * 4. TanStack Query `queryOptions` with explicit portable types (TS2883-safe).
 * 5. `"use client"` table + form (declared ON the defining file — never
 *    through barrels under `sideEffects: false`).
 * 6. MCP tool descriptors as compile-time JSON literals (lockfile-stable)
 *    plus per-session tool registration.
 * 7. Security unit suite (unauthenticated / IDOR / two-session isolation)
 *    and a Playwright E2E spec.
 * 8. Protected RSC page with server-side prefetch into `<OrionHydrate>`.
 *
 * After composing, the compiler runs `runSync()` so `.orion/generated/*`
 * registries, the manifest, and `.orion/mcp-lock.json` stay in lockstep.
 */

/** Options for {@link compileFeature} (composes its own VFS). */
export interface FeatureCompileOptions extends Omit<FlushOptions, "vfs"> {
  /** Parsed `feature.crud` blueprint (validated via the registry schema). */
  readonly blueprint: OrionFeatureCrudBlueprint;
}

/** Result of {@link compileFeature}. */
export interface FeatureCompileResult {
  readonly flush: FlushResult;
  /** Sync outcome (registries + lockfile refreshed). */
  readonly sync: SyncResult;
  /** Project-relative paths of every generated file. */
  readonly files: readonly string[];
}

/** Normalized field spec used across all generators. */
interface FieldSpec {
  readonly camelName: string;
  readonly enumValues: readonly string[];
  readonly required: boolean;
  readonly snakeName: string;
  readonly type: OrionFeatureCrudBlueprint["fields"][number]["type"];
}

function normalizeFields(blueprintFields: OrionFeatureCrudBlueprint["fields"]): FieldSpec[] {
  return blueprintFields.map((field) => ({
    camelName: camel(field.name),
    enumValues: field.enumValues ?? [],
    required: field.required !== false,
    snakeName: snake(camel(field.name)),
    type: field.type,
  }));
}

/** DTO property type for a field. */
function dtoType(field: FieldSpec): string {
  switch (field.type) {
    case "boolean":
      return "boolean";
    case "enum":
      return field.enumValues.map((value) => JSON.stringify(value)).join(" | ") || "string";
    case "integer":
      return "number";
    case "text":
      return "string";
    case "timestamp":
      return "string";
  }
}

/** Zod expression for a create-input field. */
function createZodExpression(field: FieldSpec): string {
  let schema: string;
  switch (field.type) {
    case "boolean":
      schema = "z.boolean()";
      break;
    case "enum":
      schema = `z.enum([${field.enumValues.map((value) => JSON.stringify(value)).join(", ")}])`;
      break;
    case "integer":
      schema = "z.number().int()";
      break;
    case "text":
      schema = 'z.string().trim().min(1, "Value is required")';
      break;
    case "timestamp":
      schema = "z.coerce.date().optional()";
      break;
  }
  return field.type === "timestamp" || !field.required ? `${schema}.optional()` : schema;
}

/** TypeScript literal for a valid create-input value for one field. */
function seedLiteral(field: FieldSpec, label: string): string {
  switch (field.type) {
    case "boolean":
      return "false";
    case "enum":
      return JSON.stringify(field.enumValues[0] ?? "");
    case "integer":
      return "2500";
    case "text":
      return JSON.stringify(label);
    case "timestamp":
      return "new Date().toISOString()";
  }
}

/** Valid create-input literal covering every required field. */
function seedPayload(fields: readonly FieldSpec[], label: string): string {
  const required = fields.filter((field) => field.required);
  const body = required
    .map((field) => `${field.camelName}: ${seedLiteral(field, label)}`)
    .join(", ");
  return `{ ${body} } as never`;
}

/** Drizzle column expression for a field. */
function drizzleColumn(field: FieldSpec): string {
  const requiredSuffix = field.required && field.type !== "boolean" ? ".notNull()" : "";
  switch (field.type) {
    case "boolean":
      return `${field.snakeName}: integer("${field.snakeName}", { mode: "boolean" }).notNull().default(false)`;
    case "enum": {
      // $type<> narrows the stored TEXT to the declared union so DAL/DTO
      // assignments typecheck without casts.
      const union = field.enumValues.map((value) => JSON.stringify(value)).join(" | ") || "string";
      return `${field.snakeName}: text("${field.snakeName}")${requiredSuffix}.$type<${union}>()`;
    }
    case "text":
      return `${field.snakeName}: text("${field.snakeName}")${requiredSuffix}`;
    case "integer":
      return `${field.snakeName}: integer("${field.snakeName}")${requiredSuffix}`;
    case "timestamp":
      return `${field.snakeName}: integer("${field.snakeName}", { mode: "timestamp" })${requiredSuffix}`;
  }
}

/** Raw-SQL DDL line replicating the drizzle column for the test suite. */
function fieldDdlLine(field: FieldSpec): string {
  if (field.type === "boolean") {
    return `    "${field.snakeName}" INTEGER NOT NULL DEFAULT 0`;
  }
  const sqlType = field.type === "integer" || field.type === "timestamp" ? "INTEGER" : "TEXT";
  return `    "${field.snakeName}" ${sqlType}${field.required ? " NOT NULL" : ""}`;
}

/** Runtime zod schemas for the descriptors (compile-time JSON emission). */
function buildSchemas(
  fields: FieldSpec[],
  filterFields: FieldSpec[],
): {
  createInputSchema: z.ZodType;
  listInputSchema: z.ZodType;
} {
  const createInputSchema = z.object(
    Object.fromEntries(
      fields.map((field) => {
        let schema: z.ZodType;
        switch (field.type) {
          case "boolean":
            schema = z.boolean().optional();
            break;
          case "enum":
            schema =
              field.enumValues.length > 0
                ? field.required
                  ? z.enum([...field.enumValues])
                  : z.enum([...field.enumValues]).optional()
                : z.string().optional();
            break;
          case "integer":
            schema = field.required ? z.number().int() : z.number().int().optional();
            break;
          case "text":
            schema = field.required ? z.string().trim().min(1) : z.string().optional();
            break;
          case "timestamp":
            // MCP inputs are JSON — timestamps travel as ISO strings.
            schema = z.string().optional();
            break;
        }
        return [field.camelName, schema] as const;
      }),
    ),
  );
  const listShape: Record<string, z.ZodType> =
    filterFields.length > 0
      ? Object.fromEntries(
          filterFields.map((field) => [
            field.camelName,
            field.type === "boolean"
              ? z.boolean().optional()
              : field.enumValues.length > 0
                ? z.enum([...field.enumValues]).optional()
                : z.string().optional(),
          ]),
        )
      : { query: z.string().optional() };
  return { createInputSchema, listInputSchema: z.object(listShape) };
}

/** JSX node for one form field. */
function formFieldNode(field: FieldSpec): string {
  switch (field.type) {
    case "boolean":
      return `      <form.Field name="${field.camelName}">
        {(fieldApi) => (
          <label className="flex items-center gap-2 text-sm">
            <input
              checked={fieldApi.state.value ?? false}
              name={fieldApi.name}
              onBlur={fieldApi.handleBlur}
              onChange={(event) => fieldApi.setValue(event.target.checked)}
              type="checkbox"
            />
            ${pascal(field.camelName)}
          </label>
        )}
      </form.Field>`;
    case "enum":
      return `      <form.Field name="${field.camelName}">
        {(fieldApi) => (
          <select
            aria-label="${pascal(field.camelName)}"
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm"
            name={fieldApi.name}
            onBlur={fieldApi.handleBlur}
            onChange={(event) => fieldApi.setValue(event.target.value)}
            value={String(fieldApi.state.value ?? "")}
          >
${field.enumValues.map((value) => `            <option value="${value}">${value}</option>`).join("\n")}
          </select>
        )}
      </form.Field>`;
    case "integer":
      return `      <form.Field name="${field.camelName}">
        {(fieldApi) => (
          <Input
            aria-label="${pascal(field.camelName)}"
            name={fieldApi.name}
            onBlur={fieldApi.handleBlur}
            onChange={(event) => fieldApi.setValue(Number(event.target.value))}
            placeholder="${pascal(field.camelName)}"
            type="number"
            value={String(fieldApi.state.value ?? "")}
          />
        )}
      </form.Field>`;
    case "timestamp":
      return `      <input name="${field.camelName}" type="hidden" />`;
    default:
      return `      <form.Field name="${field.camelName}">
        {(fieldApi) => (
          <Input
            aria-label="${pascal(field.camelName)}"
            name={fieldApi.name}
            onBlur={fieldApi.handleBlur}
            onChange={(event) => fieldApi.setValue(event.target.value)}
            placeholder="${pascal(field.camelName)}"
            value={String(fieldApi.state.value ?? "")}
          />
        )}
      </form.Field>`;
  }
}

/** Default value literal for one form field. */
function formDefaultValue(field: FieldSpec): string {
  switch (field.type) {
    case "boolean":
      return `      ${field.camelName}: false,`;
    case "enum":
      return `      ${field.camelName}: ${JSON.stringify(field.enumValues[0] ?? "")},`;
    case "integer":
      return `      ${field.camelName}: 0,`;
    default:
      return `      ${field.camelName}: "",`;
  }
}

/**
 * Compiles a `feature.crud` blueprint into the full vertical slice and
 * refreshes the generated registries via `runSync()`.
 */
export async function compileFeature(
  options: FeatureCompileOptions,
): Promise<FeatureCompileResult> {
  const { blueprint } = options;
  if (!isValidSlug(blueprint.name)) {
    throw new OrionError(`Feature name "${blueprint.name}" must be a lowercase kebab slug.`, {
      code: "CONFIG_INVALID",
    });
  }
  if (blueprint.fields.length === 0) {
    throw new OrionError(`Feature "${blueprint.name}" must declare at least one field.`, {
      code: "CONFIG_INVALID",
    });
  }

  const name = blueprint.name;
  // The slug may be plural by convention (`todos`, `invoices`): tools and
  // procedure names use the singular, the wire key uses the plural.
  const singular = camel(singularize(name));
  const plural = pluralize(singular);
  const PascalSingular = pascal(singular);
  const PascalPlural = pascal(plural);
  const tableName = snake(plural);
  const fields = normalizeFields(blueprint.fields);
  const booleanField = fields.find((field) => field.type === "boolean") ?? null;
  const hasToggle = booleanField !== null;
  const filterFields = fields.filter((field) => field.type === "boolean" || field.type === "enum");

  const vfs = createVfs();
  const files: string[] = [];

  // ── 1. Drizzle schema ──────────────────────────────────────────────
  const drizzleImports = needsInteger(fields)
    ? "index, integer, sqliteTable, text"
    : "index, sqliteTable, text";
  const indexExpression = blueprint.tenantScoped
    ? `index("${tableName}_user_id_idx").on(table.userId)`
    : `index("${tableName}_created_at_idx").on(table.createdAt)`;
  const drizzleSchema = `import { ${drizzleImports} } from "drizzle-orm/sqlite-core";${
    blueprint.tenantScoped ? '\nimport { user } from "./auth";' : ""
  }

/**
 * The \`${tableName}\` table — generated by \`orion g feature ${name}\`.
 *${
   blueprint.tenantScoped
     ? ` * Every query on this table MUST be scoped by \`userId\` inside the DAL
 * (see \`src/features/${name}/dal.ts\`).`
     : " * Rows are global (tenantScoped=false) — the DAL never scopes by user."
 }
 */
export const ${tableName} = sqliteTable(
  "${tableName}",
  {
    id: text("id").primaryKey(),${
      blueprint.tenantScoped
        ? `
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),`
        : ""
    }
${fields.map((field) => `    ${drizzleColumn(field)},`).join("\n")}
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [${indexExpression}],
);

export type ${PascalSingular}Row = typeof ${tableName}.$inferSelect;
`;
  vfs.writeFile(`src/db/schema/${name}.ts`, drizzleSchema);
  files.push(`src/db/schema/${name}.ts`);

  // ── 2. Zod schemas + DTO ───────────────────────────────────────────
  const schemaTs = `import { z } from "zod";

/**
 * The single source of truth for ${singular} validation — generated by
 * \`orion g feature ${name}\`. The same zod schemas power the oRPC input
 * validation, the TanStack Form validators, and the MCP tool descriptors.
 */

export const create${PascalSingular}InputSchema = z.object({
${fields.map((field) => `  ${field.camelName}: ${createZodExpression(field)},`).join("\n")}
});
export type Create${PascalSingular}Input = z.infer<typeof create${PascalSingular}InputSchema>;

export const list${PascalPlural}InputSchema = z.object({
${
  filterFields.length > 0
    ? filterFields
        .map(
          (field) =>
            `  ${field.camelName}: ${createZodExpression(field).replace(/\.optional\(\)$/, "")}.optional(),`,
        )
        .join("\n")
    : "  query: z.string().optional(),"
}
});
export type List${PascalPlural}Input = z.infer<typeof list${PascalPlural}InputSchema>;

export const ${singular}IdInputSchema = z.object({
  id: z.string().min(1),
});
export type ${PascalSingular}IdInput = z.infer<typeof ${singular}IdInputSchema>;

/** Wire-stable ${singular} projection returned by every surface (RPC, MCP, RSC). */
export interface ${PascalSingular}Dto {
  readonly id: string;
${fields.map((field) => `  readonly ${field.camelName}: ${dtoType(field)};`).join("\n")}
  /** ISO-8601 timestamp. */
  readonly createdAt: string;
  /** ISO-8601 timestamp. */
  readonly updatedAt: string;
}
`;
  vfs.writeFile(`src/features/${name}/schema.ts`, schemaTs);
  files.push(`src/features/${name}/schema.ts`);

  // ── 3. DAL ─────────────────────────────────────────────────────────
  const tenantScoped = blueprint.tenantScoped;
  const filtersCode = filterFields
    .map(
      (field) => `    if (input.${field.camelName} !== undefined) {
      scope = and(scope, eq(${tableName}.${field.camelName}, input.${field.camelName}));
    }`,
    )
    .join("\n");
  const globalFiltersCode = filterFields
    .map(
      (field) => `    if (input.${field.camelName} !== undefined) {
      conditions.push(eq(${tableName}.${field.camelName}, input.${field.camelName}));
    }`,
    )
    .join("\n");
  // Ownership scope: tenant-scoped features isolate rows per user; global
  // features (tenantScoped=false) never reference the user column.
  const ownershipScope = tenantScoped
    ? `and(eq(${tableName}.id, input.id), eq(${tableName}.userId, session.user.id))`
    : `eq(${tableName}.id, input.id)`;
  // Global features never reference the session inside the DAL body; the
  // underscore keeps `noUnusedParameters` clean while preserving the API.
  const sessionParam = tenantScoped ? "session" : "_session";

  const dalTs = `import "server-only";

import { randomUUID } from "node:crypto";

import { and, desc, eq${tenantScoped ? "" : ", type SQL"} } from "drizzle-orm";
import { OrionError, type OrionSessionDto } from "@orionstack/core";
import { db } from "@/db";
import { ${tableName}, type ${PascalSingular}Row } from "@/db/schema";
import type {
  Create${PascalSingular}Input,
  ${PascalSingular}IdInput,
  List${PascalPlural}Input,
  ${PascalSingular}Dto,
} from "./schema";

/**
 * ${PascalPlural} DAL — the ONLY module allowed to query the ${tableName} table.
 * Generated by \`orion g feature ${name}\`; same security invariants as the
 * reference template (enforced by the generated security suite):
 * 1.${tenantScoped ? " Every read/write is scoped by the verified session's \\`userId\\`." : " Rows are global (tenantScoped=false) — no per-user scoping."}
 * 2.${tenantScoped ? " A row that exists but belongs to another user is indistinguishable\n *    from a missing row — no existence oracle for other tenants." : " Ownership-sensitive operations stay guarded by the ownership scope."}
 * 3. Infrastructure failures propagate; nothing converts a DB error into
 *    an empty list or a \`null\`.
 */

function toDto(row: ${PascalSingular}Row): ${PascalSingular}Dto {
  return {
${fields
  .map((field) =>
    field.type === "timestamp"
      ? `    ${field.camelName}: row.${field.camelName}.toISOString(),`
      : `    ${field.camelName}: row.${field.camelName},`,
  )
  .join("\n")}
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function forbiddenOrNotFound(id: string): OrionError {
  return new OrionError(\`${PascalSingular} "\${id}" does not exist for this session (or belongs to another user).\`, {
    code: "AUTH_FORBIDDEN",
    details: { reason: "forbidden_or_not_found", ${singular}Id: id },
  });
}

export async function list${PascalPlural}(
  ${sessionParam}: OrionSessionDto,
  input: List${PascalPlural}Input,
): Promise<${PascalSingular}Dto[]> {
${
  tenantScoped
    ? `  let scope = eq(${tableName}.userId, session.user.id);
${filtersCode}`
    : `  const conditions: SQL[] = [];
${globalFiltersCode}`
}
  const rows = await db
    .select()
    .from(${tableName})
    .where(${tenantScoped ? "scope" : "conditions.length > 0 ? and(...conditions) : undefined"})
    .orderBy(desc(${tableName}.createdAt));
  return rows.map(toDto);
}

export async function create${PascalSingular}(
  ${sessionParam}: OrionSessionDto,
  input: Create${PascalSingular}Input,
): Promise<${PascalSingular}Dto> {
  const now = new Date();
  const rows = await db
    .insert(${tableName})
    .values({
      createdAt: now,
      id: randomUUID(),
      updatedAt: now,${tenantScoped ? "\n      userId: session.user.id," : ""}

${fields
  .map((field) => {
    if (field.type === "timestamp") {
      return `      ${field.camelName}: input.${field.camelName} ?? now,`;
    }
    if (field.type === "boolean") {
      return `      ${field.camelName}: input.${field.camelName} ?? false,`;
    }
    return `      ${field.camelName}: input.${field.camelName},`;
  })
  .join("\n")}
    })
    .returning();
  const row = rows[0];
  if (!row) {
    throw new Error("${singular} insert returned no row — infrastructure invariant violated");
  }
  return toDto(row);
}
${
  hasToggle
    ? `
export async function toggle${PascalSingular}(
  ${sessionParam}: OrionSessionDto,
  input: ${PascalSingular}IdInput,
): Promise<${PascalSingular}Dto> {
  const scope = ${ownershipScope};
  const existingRows = await db.select().from(${tableName}).where(scope);
  const existing = existingRows[0];
  if (!existing) {
    throw forbiddenOrNotFound(input.id);
  }
  const updatedRows = await db
    .update(${tableName})
    .set({ ${booleanField!.camelName}: !existing.${booleanField!.camelName}, updatedAt: new Date() })
    .where(scope)
    .returning();
  const updated = updatedRows[0];
  if (!updated) {
    throw new Error("${singular} update returned no row — infrastructure invariant violated");
  }
  return toDto(updated);
}
`
    : ""
}
export async function delete${PascalSingular}(
  ${sessionParam}: OrionSessionDto,
  input: ${PascalSingular}IdInput,
): Promise<{ id: string }> {
  const scope = ${ownershipScope};
  const existingRows = await db.select().from(${tableName}).where(scope);
  const existing = existingRows[0];
  if (!existing) {
    throw forbiddenOrNotFound(input.id);
  }
  await db.delete(${tableName}).where(scope);
  return { id: input.id };
}
`;
  vfs.writeFile(`src/features/${name}/dal.ts`, dalTs);
  files.push(`src/features/${name}/dal.ts`);

  // ── 4. oRPC API ────────────────────────────────────────────────────
  const apiTs = `import { os } from "@orpc/server";
import { OrionError } from "@orionstack/core";
import type { OrionSessionDto } from "@orionstack/core";
import { authDal } from "@/lib/auth";
import * as dal from "./dal";
import {
  create${PascalSingular}InputSchema,
  ${singular}IdInputSchema,
  list${PascalPlural}InputSchema,
} from "./schema";

/**
 * Generated oRPC surface for the ${name} feature (\`orion g feature ${name}\`).
 * Same middleware/error-map contract as the reference template: session
 * middleware turns infrastructure failures into typed 500s and missing
 * sessions into typed 401s — never \`null\` flowing into DALs.
 */

export interface OrionRpcContext {
  readonly headers: Headers;
}

const orionErrorMap = {
  AUTH_FORBIDDEN: { status: 403 },
  AUTH_INFRA_ERROR: { status: 500 },
  AUTH_UNAUTHORIZED: { status: 401 },
} as const;

const orionContext = os.$context<OrionRpcContext>();

const requireUser = orionContext.errors(orionErrorMap).use(async ({ context, errors, next }) => {
  const result = await authDal.getSession(context.headers);
  if (!result.ok) {
    throw errors.AUTH_INFRA_ERROR({ data: { message: result.error.message } });
  }
  if (result.data === null) {
    throw errors.AUTH_UNAUTHORIZED({
      data: { message: "Authentication required: no active session." },
    });
  }
  return next({ context: { session: result.data } });
});

type RequireUserContext = OrionRpcContext & { session: OrionSessionDto };

function mapDalError(
  error: unknown,
  errors: {
    AUTH_FORBIDDEN: (options?: { data?: Record<string, unknown> }) => Error;
  },
): never {
  if (error instanceof OrionError && error.code === "AUTH_FORBIDDEN") {
    throw errors.AUTH_FORBIDDEN({
      data: { ...error.details, message: error.message },
    });
  }
  throw error;
}

export const list${PascalPlural} = requireUser
  .input(list${PascalPlural}InputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.list${PascalPlural}((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });

export const create${PascalSingular} = requireUser
  .input(create${PascalSingular}InputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.create${PascalSingular}((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });
${
  hasToggle
    ? `
export const toggle${PascalSingular} = requireUser
  .input(${singular}IdInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.toggle${PascalSingular}((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });
`
    : ""
}
export const delete${PascalSingular} = requireUser
  .input(${singular}IdInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.delete${PascalSingular}((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });
`;
  vfs.writeFile(`src/features/${name}/api.ts`, apiTs);
  files.push(`src/features/${name}/api.ts`);

  // ── 5. Client query utils ──────────────────────────────────────────
  const queriesTs = `"use client";

import { createORPCReactQueryUtils, type RouterUtils } from "@orpc/react-query";
import type { RouterClient } from "@orpc/server";
import { client } from "@/lib/rpc/client";
import type { OrionRouter } from "@/lib/rpc/router";

/**
 * Generated TanStack Query utilities for the ${name} feature. The explicit
 * \`RouterUtils<...>\` annotation keeps the export portable (TS2883-safe).
 */
export const orpc: RouterUtils<RouterClient<OrionRouter>> =
  createORPCReactQueryUtils<RouterClient<OrionRouter>>(client);
`;
  vfs.writeFile(`src/features/${name}/queries.ts`, queriesTs);
  files.push(`src/features/${name}/queries.ts`);

  // ── 6. Table + form (client components) ────────────────────────────
  if (blueprint.withTable) {
    const tableFields = fields.filter((field) => field.type !== "timestamp");
    const columnDefs = tableFields
      .map(
        (field) =>
          `  columnHelper.accessor("${field.camelName}", { header: "${pascal(field.camelName)}", id: "${field.camelName}" }),`,
      )
      .join("\n");

    const toggleColumn =
      hasToggle && booleanField
        ? `  columnHelper.accessor("${booleanField.camelName}", { header: "${pascal(booleanField.camelName)}", id: "${booleanField.camelName}" }),
`
        : "";

    const tableTsx = `"use client";

import { Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useQueryState } from "nuqs";
import { useMemo } from "react";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
  type LegacyColumnDef,
} from "@tanstack/react-table/legacy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ${PascalSingular}CreateForm } from "./form";
import { orpc } from "./queries";
import type { ${PascalSingular}Dto } from "./schema";

/**
 * Generated client table for ${name} — TanStack v9 legacy surface + nuqs
 * search-param filtering. Data arrives hydrated from the RSC prefetch.
 */
const columnHelper = legacyCreateColumnHelper<${PascalSingular}Dto>();

const columns: ReadonlyArray<LegacyColumnDef<${PascalSingular}Dto, any>> = [
${toggleColumn}${columnDefs}
  columnHelper.accessor("createdAt", { header: "Created", id: "createdAt" }),
];

export function ${PascalPlural}Table() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useQueryState("q", { defaultValue: "" });
  const listQuery = useQuery(orpc.${plural}.list.queryOptions({ input: {} }));${
    hasToggle
      ? `
  const toggleMutation = useMutation(
    orpc.${plural}.toggle.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.${plural}.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );`
      : ""
  }
  const deleteMutation = useMutation(
    orpc.${plural}.delete.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.${plural}.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );

  const items = useMemo<${PascalSingular}Dto[]>(() => listQuery.data ?? [], [listQuery.data]);

  const table = useLegacyTable({
    columns,
    data: items,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: "includesString",
    state: { globalFilter: filter },
    onGlobalFilterChange: setFilter,
  });

  if (listQuery.isPending) {
    return <p className="text-sm text-neutral-500">Loading ${plural}…</p>;
  }
  if (listQuery.isError) {
    return (
      <p className="text-sm text-red-600" role="alert">
        Failed to load ${plural}: {String(listQuery.error.message)}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        aria-label="Filter ${plural}"
        onChange={(event) => {
          void setFilter(event.target.value);
        }}
        placeholder="Filter ${plural}…"
        value={filter}
      />
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-neutral-200 text-xs tracking-wide text-neutral-500 uppercase">
            {table.getHeaderGroups()[0]?.headers.map((header) => (
              <th className="px-3 py-2 font-medium" key={header.column.id}>
                {String(header.column.columnDef.header ?? header.column.id)}
              </th>
            ))}
            <th className="px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr className="border-b border-neutral-100 hover:bg-neutral-50" key={row.id}>
              ${rowCells(hasToggle, fields)}
              <td className="px-3 py-2 text-neutral-500">
                {new Date(row.getValue<string>("createdAt")).toLocaleString("en-US")}
              </td>
              <td className="px-3 py-2 text-right">
                <Button
                  aria-label={\`Delete \${row.original.id}\`}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate({ id: row.original.id })}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </td>
            </tr>
          ))}
          {table.getRowModel().rows.length === 0 ? (
            <tr>
              <td className="px-3 py-6 text-center text-neutral-400" colSpan={table.getAllColumns().length + 1}>
                No ${plural} yet — create the first one below.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <${PascalSingular}CreateForm />
    </div>
  );
}
`;
    vfs.writeFile(`src/features/${name}/table.tsx`, tableTsx);
    files.push(`src/features/${name}/table.tsx`);
  }

  if (blueprint.withForm) {
    const formFieldSpecs = fields;
    const formTsx = `"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "@tanstack/react-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { orpc } from "./queries";
import { create${PascalSingular}InputSchema } from "./schema";

/**
 * Generated TanStack Form v1 create form for ${name}. The shared zod schema
 * is the submit validator (Standard Schema — no adapter needed).
 */
export function ${PascalSingular}CreateForm() {
  const queryClient = useQueryClient();
  const createMutation = useMutation(
    orpc.${plural}.create.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.${plural}.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );

  const form = useForm({
    defaultValues: {
${formFieldSpecs.map((field) => formDefaultValue(field)).join("\n")}
    },
    onSubmit: async ({ value, formApi }) => {
      await createMutation.mutateAsync(value as never);
      formApi.reset();
    },
    validators: { onSubmit: create${PascalSingular}InputSchema },
  });

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
${formFieldSpecs.map((field) => formFieldNode(field)).join("\n")}
      <Button disabled={createMutation.isPending} type="submit">
        {createMutation.isPending ? "Adding…" : \`Add ${singular}\`}
      </Button>
    </form>
  );
}
`;
    vfs.writeFile(`src/features/${name}/form.tsx`, formTsx);
    files.push(`src/features/${name}/form.tsx`);
  }

  // ── 7. MCP tools ───────────────────────────────────────────────────
  if (blueprint.withMcp) {
    const { createInputSchema, listInputSchema } = buildSchemas(fields, filterFields);
    const descriptors: { description: string; inputSchemaJson: unknown; name: string }[] = [
      {
        description: `List the authenticated user's ${plural}${filterFields.length > 0 ? ", optionally filtered" : ""}.`,
        inputSchemaJson: z.toJSONSchema(listInputSchema, { io: "input" }),
        name: `list_${plural}`,
      },
      {
        description: `Create a ${singular} for the authenticated user.`,
        inputSchemaJson: z.toJSONSchema(createInputSchema, { io: "input" }),
        name: `create_${singular}`,
      },
    ];
    if (hasToggle && booleanField) {
      descriptors.push({
        description: `Toggle the ${booleanField.camelName} state of one of the authenticated user's ${plural} by id.`,
        inputSchemaJson: z.toJSONSchema(z.object({ id: z.string().min(1) }), { io: "input" }),
        name: `toggle_${singular}`,
      });
    }

    const registerCalls: {
      description: string;
      handler: string;
      inputSchema: string;
      title: string;
      toolName: string;
    }[] = [
      {
        description: descriptors[0]!.description,
        handler: `async (input) => textResult(await dal.list${PascalPlural}(session, input))`,
        inputSchema: `list${PascalPlural}InputSchema`,
        title: `List ${PascalPlural}`,
        toolName: `list_${plural}`,
      },
      {
        description: descriptors[1]!.description,
        handler: `async (input) => textResult(await dal.create${PascalSingular}(session, input))`,
        inputSchema: `create${PascalSingular}InputSchema`,
        title: `Create ${PascalSingular}`,
        toolName: `create_${singular}`,
      },
    ];
    if (hasToggle) {
      registerCalls.push({
        description: descriptors[2]!.description,
        handler: `async (input) => textResult(await dal.toggle${PascalSingular}(session, input))`,
        inputSchema: `${singular}IdInputSchema`,
        title: `Toggle ${PascalSingular}`,
        toolName: `toggle_${singular}`,
      });
    }

    const schemaImports = [
      `create${PascalSingular}InputSchema`,
      ...(hasToggle && booleanField ? [`${singular}IdInputSchema`] : []),
      `list${PascalPlural}InputSchema`,
    ];
    const mcpTs = `import type { McpServer } from "@modelcontextprotocol/server";
import type { OrionSessionDto } from "@orionstack/core";
import * as dal from "./dal";
import {
${schemaImports.map((name2) => `  ${name2},`).join("\n")}
} from "./schema";

/**
 * MCP tool surface for the ${name} feature (spec \`2025-11-25\`).
 *
 * Descriptor JSON below is a compile-time literal emitted by the compiler —
 * byte-stable across machines, so \`.orion/generated/mcp-registry.ts\` and
 * \`.orion/mcp-lock.json\` digests never drift. Wire this feature's tools
 * into \`src/app/api/mcp/route.ts\` (or rely on \`orion sync\` registries).
 */

export const ${singular}ToolDescriptors = ${JSON.stringify(descriptors, null, 2)} as const;

function textResult(payload: unknown) {
  return {
    content: [{ text: JSON.stringify(payload), type: "text" as const }],
  };
}

/** Registers the ${name} tools on an MCP server for one verified session. */
export function register${PascalPlural}Tools(server: McpServer, session: OrionSessionDto): void {
${registerCalls
  .map(
    (call) => `  server.registerTool(
    "${call.toolName}",
    {
      description: ${JSON.stringify(call.description)},
      inputSchema: ${call.inputSchema},
      title: "${call.title}",
    },
    ${call.handler},
  );`,
  )
  .join("\n\n")}
}
`;
    vfs.writeFile(`src/features/${name}/mcp.ts`, mcpTs);
    files.push(`src/features/${name}/mcp.ts`);
  }

  // ── 8. Security + E2E tests ────────────────────────────────────────
  const ddlLines = [
    `    "id" TEXT PRIMARY KEY NOT NULL`,
    blueprint.tenantScoped
      ? `    "user_id" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE`
      : null,
    ...fields.map((field) => fieldDdlLine(field)),
    `    "created_at" INTEGER NOT NULL`,
    `    "updated_at" INTEGER NOT NULL`,
  ]
    .filter((line) => line !== null)
    .join(",\n");

  const securityTs = `import { createProcedureClient, ORPCError, type AnyProcedure } from "@orpc/server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureSchema } from "@/db/bootstrap";
import { db } from "@/db";
import { ${tableName} as ${singular}Table } from "@/db/schema";
import {
  create${PascalSingular},
  delete${PascalSingular},
  list${PascalPlural},
  type OrionRpcContext,
} from "@/features/${name}/api";
${tenantScoped ? 'import * as dal from "@/features/' + '${name}/dal";' : ""}
import { auth${tenantScoped ? ", authDal" : ""} } from "@/lib/auth";

/**
 * Generated security suite for ${name} (mirror of the reference template's
 * DAL + RPC contract suite). The feature table is seeded directly here so
 * the suite stays self-contained.
 */

const PASSWORD = "orion-password-${name}-123";
const FEATURE_DDL = \`CREATE TABLE IF NOT EXISTS "${tableName}" (
${ddlLines}
)\`;
${tenantScoped ? `const FEATURE_INDEX = \`CREATE INDEX IF NOT EXISTS "${tableName}_user_id_idx" ON "${tableName}" ("user_id")\`;` : ""}

type AnyOrpcError = InstanceType<typeof ORPCError>;

function signedCookieFrom(headers: Headers): string {
  const prefix = "better-auth.session_token=";
  const setCookie = headers.getSetCookie().find((cookie) => cookie.startsWith(prefix));
  if (!setCookie) {
    throw new Error("signUpEmail did not return a session cookie");
  }
  return setCookie.split(";")[0]!.slice(prefix.length);
}

function headersFor(cookieValue: string): Headers {
  return new Headers({ cookie: \`better-auth.session_token=\${cookieValue}\` });
}

function procedureClient(procedure: AnyProcedure) {
  return createProcedureClient(procedure, {
    context: (callerContext: unknown) => callerContext as OrionRpcContext,
  });
}

const listClient = procedureClient(list${PascalPlural});
const createClient = procedureClient(create${PascalSingular});
const deleteClient = procedureClient(delete${PascalSingular});

let cookieA = "";
let cookieB = "";
let idA = "";
let idB = "";

beforeAll(async () => {
  // Self-contained setup: this suite never wipes the shared auth tables
  // (parallel suites would trample each other's in-memory schema); it only
  // recreates ITS feature table and indexes.
  await ensureSchema(db);
  await db.run(sql.raw(\`DROP TABLE IF EXISTS "${tableName}"\`));
  await db.run(sql.raw(FEATURE_DDL));${
    tenantScoped
      ? `
  await db.run(sql.raw(FEATURE_INDEX));`
      : ""
  }
  const a = await auth.api.signUpEmail({
    body: { email: "user-a@${name}.test", name: "User A", password: PASSWORD },
    returnHeaders: true,
  });
  cookieA = signedCookieFrom(a.headers);
  const b = await auth.api.signUpEmail({
    body: { email: "user-b@${name}.test", name: "User B", password: PASSWORD },
    returnHeaders: true,
  });
  cookieB = signedCookieFrom(b.headers);
  const rowA = (await createClient(
    ${seedPayload(fields, `A's ${singular}`)},
    { context: { headers: headersFor(cookieA) } },
  )) as { id: string };
  const rowB = (await createClient(
    ${seedPayload(fields, `B's ${singular}`)},
    { context: { headers: headersFor(cookieB) } },
  )) as { id: string };
  idA = rowA.id;
  idB = rowB.id;
});

describe("invariant 1 — unauthenticated access", () => {
  it("RPC list without any cookie rejects AUTH_UNAUTHORIZED", async () => {
    const error = await listClient({} as never, { context: { headers: new Headers() } }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ORPCError);
    expect((error as AnyOrpcError).code).toBe("AUTH_UNAUTHORIZED");
  });
});

${
  tenantScoped
    ? `describe("invariant 2 — cross-tenant IDOR", () => {
  it("A's list contains exactly A's row", async () => {
    const rows = (await listClient({} as never, { context: { headers: headersFor(cookieA) } })) as {
      id: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(idA);
  });

  it("B deleting A's ${singular} fails with AUTH_FORBIDDEN (forbidden_or_not_found)", async () => {
    const error = await deleteClient(
      { id: idA },
      { context: { headers: headersFor(cookieB) } },
    ).catch((e: unknown) => e);
    expect((error as AnyOrpcError).code).toBe("AUTH_FORBIDDEN");
    expect(((error as AnyOrpcError).data as { reason?: string }).reason).toBe("forbidden_or_not_found");
    const stillThere = await db.select().from(${singular}Table);
    expect(stillThere).toHaveLength(2);
  });

  it("dal-level delete mirrors the same contract", async () => {
    const sessionBResult = await authDal.getSession(headersFor(cookieB));
    if (!sessionBResult.ok || sessionBResult.data === null) {
      throw new Error("fixture: session B missing");
    }
    await expect(dal.delete${PascalSingular}(sessionBResult.data, { id: idA })).rejects.toMatchObject({
      code: "AUTH_FORBIDDEN",
      details: { reason: "forbidden_or_not_found" },
    });
  });
});

describe("invariant 3 — two-session isolation", () => {
  it("A and B never see each other's ${plural}", async () => {
    const a = (await listClient({} as never, { context: { headers: headersFor(cookieA) } })) as {
      id: string;
    }[];
    const b = (await listClient({} as never, { context: { headers: headersFor(cookieB) } })) as {
      id: string;
    }[];
    expect(a.map((row) => row.id)).toEqual([idA]);
    expect(b.map((row) => row.id)).toEqual([idB]);
  });
});`
    : `describe("invariant 2 — global rows are shared across sessions", () => {
  it("B sees A's global ${singular} too", async () => {
    const rows = (await listClient({} as never, { context: { headers: headersFor(cookieB) } })) as {
      id: string;
    }[];
    expect(rows.map((row) => row.id).sort()).toEqual([idA, idB].sort());
  });

  it("B deleting A's global ${singular} succeeds by design (no ownership scope)", async () => {
    await expect(
      deleteClient({ id: idA }, { context: { headers: headersFor(cookieB) } }),
    ).resolves.toMatchObject({ id: idA });
    const stillThere = await db.select().from(${singular}Table);
    expect(stillThere.map((row) => row.id)).toEqual([idB]);
  });
});`
}
`;
  vfs.writeFile(`src/features/${name}/__tests__/dal.security.test.ts`, securityTs);
  files.push(`src/features/${name}/__tests__/dal.security.test.ts`);

  const textFields = fields.filter((field) => field.type === "text");
  const e2eTs = `import { AxeBuilder } from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/**
 * Generated E2E spec for the ${name} feature (production server, isolated
 * libSQL file): authenticated create + list + delete, and a WCAG 2.1 AA
 * audit of the generated surface.
 */

const PASSWORD = "e2e-password-${name}-123";

async function signUp(page: Page): Promise<void> {
  const email = \`e2e-\${randomUUID()}@${name}.test\`;
  const response = await page.request.post("/api/auth/sign-up/email", {
    data: { email, name: "E2E User", password: PASSWORD },
  });
  expect(response.ok()).toBeTruthy();
}

test("authenticated ${plural} CRUD with a11y audit", async ({ page }) => {
  await signUp(page);
  await page.goto("/${plural}");

  await expect(page.getByRole("heading", { name: "${pascal(name)}" })).toBeVisible();

  const marker = \`e2e-${singular}-\${randomUUID()}\`;${
    textFields[0]
      ? `
  await page.getByLabel("${pascal(textFields[0].camelName)}").fill(marker);`
      : ""
  }
  await page.getByRole("button", { name: new RegExp(\`Add ${singular}\`, "i") }).click();
  await expect(page.getByText(marker)).toBeVisible();

  const row = page.locator("tr", { hasText: marker });
  await row.getByRole("button", { name: /Delete/i }).click();
  await expect(page.getByText(marker)).toHaveCount(0);

  const axeResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(
    axeResults.violations.filter((violation) => violation.impact === "critical"),
  ).toHaveLength(0);
});
`;
  vfs.writeFile(`e2e/${plural}.e2e.spec.ts`, e2eTs);
  files.push(`e2e/${plural}.e2e.spec.ts`);

  // ── 9. Protected RSC page ──────────────────────────────────────────
  const pageTsx = `import { dehydrateOrionQueryClient, getServerQueryClient } from "@orionstack/next";
import { OrionHydrate } from "@orionstack/next/client";
import { buildKey } from "@orpc/react-query";
import { call } from "@orpc/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { authDal } from "@/lib/auth";
import { list${PascalPlural} } from "@/features/${name}/api";
import { ${PascalPlural}Table } from "@/features/${name}/table";
import type { ${PascalSingular}Dto } from "@/features/${name}/schema";

/**
 * Protected ${name} surface — generated by \`orion g feature ${name}\`.
 * The list query is prefetched through the SAME oRPC procedure the RPC
 * route serves, under the SAME operation key the client uses, so
 * \`<OrionHydrate>\` transfers it and the table never refetches on mount.
 */

function ${PascalPlural}Skeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="text-sm text-neutral-500">
      Loading your ${plural}…
    </div>
  );
}

async function ${PascalPlural}Content() {
  const requestHeaders = await headers();
  const sessionResult = await authDal.getSession(requestHeaders);
  if (!sessionResult.ok) {
    throw new Error(\`Session lookup failed: \${sessionResult.error.message}\`);
  }
  if (sessionResult.data === null) {
    redirect("/login");
  }

  const queryClient = getServerQueryClient();
  const listKey = buildKey(["${plural}", "list"], { type: "query", input: {} });
  await queryClient.prefetchQuery({
    queryKey: listKey,
    queryFn: async () =>
      call(list${PascalPlural}, {}, { context: { headers: requestHeaders } }) as Promise<${PascalSingular}Dto[]>,
  });
  const dehydrated = dehydrateOrionQueryClient(queryClient);

  return (
    <OrionHydrate state={dehydrated}>
      <${PascalPlural}Table />
    </OrionHydrate>
  );
}

export default function ${PascalPlural}Page() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">${pascal(name)}</h1>
        <p className="text-sm text-neutral-500">
          Tenant-scoped CRUD with oRPC contracts and SSR hydration.
        </p>
      </div>
      <Suspense fallback={<${PascalPlural}Skeleton />}>
        <${PascalPlural}Content />
      </Suspense>
    </div>
  );
}
`;
  vfs.writeFile(`src/app/(dashboard)/${plural}/page.tsx`, pageTsx);
  files.push(`src/app/(dashboard)/${plural}/page.tsx`);

  // ── 10. Refresh generated registries via sync ──────────────────────
  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  const sync = await runSync({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: options.isTTY,
    machineOwnedUpdate: true,
    overwrite: options.overwrite,
    projectRoot: options.projectRoot,
    promptOverwrite: options.promptOverwrite,
  });

  return { files, flush, sync };
}

function needsInteger(fields: FieldSpec[]): boolean {
  return fields.some(
    (field) => field.type === "integer" || field.type === "boolean" || field.type === "timestamp",
  );
}

/** JSX for the data cells of one generated table row. */
function rowCells(hasToggle: boolean, fields: FieldSpec[]): string {
  const booleanField = fields.find((field) => field.type === "boolean") ?? null;
  const cells: string[] = [];
  if (hasToggle && booleanField) {
    cells.push(`              <td className="px-3 py-2">
                <button
                  aria-label={\`Toggle \${row.original.id}\`}
                  className="inline-flex"
                  onClick={() => toggleMutation.mutate({ id: row.original.id })}
                  type="button"
                >
                  {row.original.${booleanField.camelName} ? "✓" : "○"}
                </button>
              </td>`);
  }
  for (const field of fields.filter((entry) => entry.type !== "timestamp")) {
    cells.push(
      `              <td className="px-3 py-2">{String(row.original.${field.camelName})}</td>`,
    );
  }
  return cells.join("\n");
}
