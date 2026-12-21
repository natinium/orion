import { z } from "zod";

/** Field types supported by generated CRUD features. */
const blueprintFieldType = z.enum(["text", "integer", "boolean", "enum", "timestamp"]);

/** Column renderers supported by generated tables. */
const uiTableRenderer = z.enum(["text", "mono", "badge", "status", "date"]);

/** Row actions supported by generated tables. */
const uiTableRowAction = z.enum(["view", "edit", "delete"]);

/**
 * `feature.crud` blueprint: a full vertical slice with table, form, and MCP
 * layers. Refinement: every `enum` field must declare a non-empty
 * `enumValues` array.
 */
export const OrionFeatureCrudBlueprintSchema = z
  .object({
    fields: z.array(
      z.object({
        enumValues: z.array(z.string()).optional(),
        name: z.string().min(1),
        required: z.boolean().optional(),
        type: blueprintFieldType,
      }),
    ),
    kind: z.literal("feature.crud"),
    name: z.string().min(1),
    roles: z.array(z.string()),
    tenantScoped: z.boolean(),
    withForm: z.boolean(),
    withMcp: z.boolean(),
    withTable: z.boolean(),
  })
  .superRefine((value, ctx) => {
    for (const [index, field] of value.fields.entries()) {
      if (
        field.type === "enum" &&
        (field.enumValues === undefined || field.enumValues.length === 0)
      ) {
        ctx.addIssue({
          code: "custom",
          message: `enum field "${field.name}" must declare a non-empty enumValues array.`,
          path: ["fields", index, "enumValues"],
        });
      }
    }
  });

/** `ui.table` blueprint: a server-paginated table surface. */
export const OrionUiTableBlueprintSchema = z.object({
  bulkActions: z.boolean(),
  columns: z.array(
    z.object({
      key: z.string().min(1),
      label: z.string().min(1),
      renderer: uiTableRenderer.optional(),
    }),
  ),
  csvExport: z.boolean(),
  kind: z.literal("ui.table"),
  name: z.string().min(1),
  preset: z.enum(["vercel-mono", "admin-bulk-crud", "compact-list"]),
  rowActions: z.array(uiTableRowAction),
  serverPagination: z.boolean(),
});

/** `ui.card` blueprint: a styled card surface. */
export const OrionUiCardBlueprintSchema = z.object({
  actions: z.array(z.enum(["bookmark", "share", "read-more", "edit"])),
  font: z.enum(["geist", "inter-tight", "mono"]),
  gradient: z.enum(["none", "warm-glass", "cool-glass"]),
  kind: z.literal("ui.card"),
  mediaAspect: z.enum(["none", "16:9", "4:3", "1:1"]),
  name: z.string().min(1),
  preset: z.enum(["vercel-mono", "apple-editorial", "linear-dark"]),
  radius: z.enum(["md", "lg", "xl", "2xl"]),
});

/**
 * Orion blueprint contract — the strictly Zod-validated JSON the planner
 * produces and the compiler consumes (discriminated on `kind`).
 */
export const OrionBlueprintSchema = z.discriminatedUnion("kind", [
  OrionFeatureCrudBlueprintSchema,
  OrionUiTableBlueprintSchema,
  OrionUiCardBlueprintSchema,
]);

/** Parsed output of {@link OrionBlueprintSchema}. */
export type OrionBlueprint = z.output<typeof OrionBlueprintSchema>;

/** Parsed `feature.crud` blueprint. */
export type OrionFeatureCrudBlueprint = z.output<typeof OrionFeatureCrudBlueprintSchema>;

/** Parsed `ui.table` blueprint. */
export type OrionUiTableBlueprint = z.output<typeof OrionUiTableBlueprintSchema>;

/** Parsed `ui.card` blueprint. */
export type OrionUiCardBlueprint = z.output<typeof OrionUiCardBlueprintSchema>;
