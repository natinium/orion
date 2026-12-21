/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: `ORION_WRITE_MCP_ARTIFACTS=1 pnpm vitest run src/__tests__/artifacts`
 * Source of truth: src/lib/ai/catalog.ts (defineCatalog).
 */

export interface CatalogRegistryEntry {
  readonly description: string;
  readonly id: string;
}

export const catalogRegistry: Readonly<Record<string, CatalogRegistryEntry>> = {
  DataTable: {
    id: "DataTable",
    description: "Sortable, server-paginated data table with CSV export and bulk row actions.",
  },
  MetricCard: {
    id: "MetricCard",
    description: "Metric headline card with label, value, delta and trend indicator.",
  },
};
