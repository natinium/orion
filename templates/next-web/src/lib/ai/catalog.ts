import { defineCatalog, defineSchema } from "@json-render/core";

/**
 * json-render catalog for the reference template.
 *
 * The `defineSchema` builder declares BOTH shapes: what the app provides
 * (catalog — keyed by component id) and what the model must emit (spec).
 * `defineCatalog` binds the concrete component entries, and
 * `AI_CATALOG_SYSTEM_PROMPT` (used by `/api/ai/chat`) documents them for the
 * model. The offline mock stream in the chat route lists these components
 * deterministically.
 */

const orionAiSchema = defineSchema((s) => ({
  catalog: s.object({
    // json-render catalogs carry components (and optional actions) as named
    // maps — `componentNames`/`actionNames` derive from these keys.
    components: s.map({
      description: s.string(),
      id: s.string(),
    }),
  }),
  spec: s.object({
    component: s.string(),
    props: s.record(s.any()),
  }),
}));

export const aiCatalog = defineCatalog(orionAiSchema, {
  components: {
    DataTable: {
      description: "Sortable, server-paginated data table with CSV export and bulk row actions.",
      id: "DataTable",
    },
    MetricCard: {
      description: "Metric headline card with label, value, delta and trend indicator.",
      id: "MetricCard",
    },
  },
});

export const AI_CATALOG_SYSTEM_PROMPT = [
  "You generate Orion UI specs as strict JSON.",
  "Available catalog components:",
  "- MetricCard: Metric headline card with label, value, delta and trend indicator.",
  "- DataTable: Sortable, server-paginated data table with CSV export and bulk row actions.",
  "Emit objects of the shape { component, props } where component is a catalog id.",
].join("\n");
