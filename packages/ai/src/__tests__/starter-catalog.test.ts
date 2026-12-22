import { describe, expect, it } from "vitest";
import {
  STARTER_CATALOG,
  StarterCatalogSchema,
  starterCatalogJsonSchema,
} from "../catalog/starter-catalog";

/** Starter catalog: structure-compatible @json-render/core format. */

describe("starter catalog", () => {
  it("ships MetricCard + DataTable with JSON Schema props", () => {
    expect(Object.keys(STARTER_CATALOG.components).sort()).toEqual(["DataTable", "MetricCard"]);
    expect(STARTER_CATALOG.revision).toBe("v1");
    const metric = STARTER_CATALOG.components.MetricCard;
    expect(metric?.propsSchema).toMatchObject({ required: ["label", "value"], type: "object" });
    const table = STARTER_CATALOG.components.DataTable;
    expect(table?.propsSchema.required).toEqual(["columns", "procedure"]);
  });

  it("round-trips through its own schema", () => {
    expect(() => StarterCatalogSchema.parse(STARTER_CATALOG)).not.toThrow();
  });

  it("dumps a JSON Schema with the draft 2020-12 marker", () => {
    const schema = starterCatalogJsonSchema();
    expect(JSON.stringify(schema)).toContain("object");
    expect(Object.keys(schema as Record<string, unknown>)).toContain("$schema");
  });

  it("rejects malformed catalogs", () => {
    expect(StarterCatalogSchema.safeParse({ components: {}, revision: "v9" }).success).toBe(false);
    expect(
      StarterCatalogSchema.safeParse({ components: { X: { description: "" } }, revision: "v1" })
        .success,
    ).toBe(false);
  });
});
