import { z } from "zod";

/**
 * Starter `@json-render/core` catalog schema — the re-exportable component
 * catalog Orion generates into AI-enabled apps. Structure-compatible with
 * the catalog format (components keyed by PascalCase name carrying a zod
 * props schema + description); `@json-render/core` stays a GENERATION
 * dependency of the app, never a dependency of this package.
 */

const catalogComponent = z.object({
  description: z.string().min(1),
  /** JSON Schema of the component props (zod v4 toJSONSchema output). */
  propsSchema: z.record(z.string(), z.unknown()),
  /** Optional suggested data source shape for generated demos. */
  sampleDataKeys: z.array(z.string()).default([]),
});

export const StarterCatalogSchema = z.object({
  components: z.record(z.string(), catalogComponent),
  /** Catalog format revision Orion emits. */
  revision: z.literal("v1"),
});

export type StarterCatalog = z.output<typeof StarterCatalogSchema>;
export type StarterCatalogComponent = z.output<typeof catalogComponent>;

/** MetricCard: one big KPI with optional trend delta. */
const METRIC_CARD: StarterCatalogComponent = {
  description: "Renders one KPI metric with optional trend delta and sparkline slot.",
  propsSchema: {
    properties: {
      format: { description: "compact | full", type: "string" },
      label: { type: "string" },
      trend: { description: "percentage delta vs previous period", type: "number" },
      value: { type: "number" },
    },
    required: ["label", "value"],
    type: "object",
  },
  sampleDataKeys: ["label", "value", "trend"],
};

/** DataTable: server-paginated rows bound to an RPC list procedure. */
const DATA_TABLE: StarterCatalogComponent = {
  description: "Renders a server-paginated table bound to an Orion RPC list procedure.",
  propsSchema: {
    properties: {
      columns: {
        items: {
          properties: { key: { type: "string" }, label: { type: "string" } },
          required: ["key", "label"],
          type: "object",
        },
        type: "array",
      },
      procedure: { description: "RPC verb path, e.g. todos.list", type: "string" },
    },
    required: ["columns", "procedure"],
    type: "object",
  },
  sampleDataKeys: ["columns", "procedure"],
};

/** The starter catalog Orion writes into AI-enabled generated apps. */
export const STARTER_CATALOG: StarterCatalog = StarterCatalogSchema.parse({
  components: {
    DataTable: DATA_TABLE,
    MetricCard: METRIC_CARD,
  },
  revision: "v1",
});

/** JSON Schema dump of the catalog contract (for docs + client validation). */
export function starterCatalogJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(StarterCatalogSchema, { io: "input" });
}
