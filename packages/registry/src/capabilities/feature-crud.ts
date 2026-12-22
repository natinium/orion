import { OrionFeatureCrudBlueprintSchema } from "@orionstack/core";
import { defineCapability } from "../define-capability";

/**
 * `feature.crud` — generate a full-stack CRUD feature slice: Drizzle table,
 * tenant-scoped DAL, oRPC procedures, TanStack table + form, MCP tools, and
 * security/E2E test scaffolds. Input contract is the kernel blueprint
 * schema (`@orionstack/core`), so a blueprint parsed anywhere validates
 * identically here — one schema, zero drift.
 */
export const featureCrudCapability = defineCapability({
  id: "feature.crud",
  command: "g feature",
  category: "feature",
  tags: [
    "crud",
    "feature",
    "scaffold",
    "generator",
    "entity",
    "invoices",
    "todos",
    "create",
    "list",
    "table",
    "form",
    "dal",
    "api",
    "drizzle",
    "orpc",
    "vertical",
    "slice",
  ],
  description:
    "Generate a full-stack CRUD feature slice (e.g. invoices or todos): Drizzle schema, tenant-scoped DAL, oRPC API, TanStack table and form, MCP tool descriptors, security tests.",
  schema: OrionFeatureCrudBlueprintSchema,
  dryRunStrategy: "vfs-diff",
});
