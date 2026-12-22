import { OrionUiTableBlueprintSchema } from "@orionstack/core";
import { defineCapability } from "../define-capability";

/**
 * `ui.table` — generate a data table surface: sortable columns, server
 * pagination, CSV export, bulk and row actions. Input contract is the
 * kernel `ui.table` blueprint schema.
 */
export const uiTableCapability = defineCapability({
  id: "ui.table",
  command: "ui table",
  category: "ui",
  tags: [
    "table",
    "tanstack",
    "datagrid",
    "csv",
    "export",
    "pagination",
    "bulk",
    "actions",
    "sortable",
    "list",
    "columns",
    "rows",
  ],
  description:
    "Generate a TanStack Table data surface with sortable columns, server pagination, CSV export, and bulk or per-row actions.",
  schema: OrionUiTableBlueprintSchema,
  dryRunStrategy: "vfs-diff",
});
