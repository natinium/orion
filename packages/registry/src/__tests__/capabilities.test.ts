import { describe, expect, it } from "vitest";
import { CAPABILITY_LIST, getCapability } from "../capabilities";
import { featureCrudCapability } from "../capabilities/feature-crud";
import { uiCardCapability } from "../capabilities/ui-card";
import { uiTableCapability } from "../capabilities/ui-table";

describe("capability registry", () => {
  it("registers exactly the three built-in capabilities with stable metadata", () => {
    expect(CAPABILITY_LIST.map((capability) => capability.id)).toEqual([
      "feature.crud",
      "ui.table",
      "ui.card",
    ]);
    expect(featureCrudCapability.command).toBe("g feature");
    expect(uiTableCapability.command).toBe("ui table");
    expect(uiCardCapability.command).toBe("ui card");
    expect(featureCrudCapability.category).toBe("feature");
    expect(uiTableCapability.category).toBe("ui");
    expect(uiCardCapability.category).toBe("ui");
    for (const capability of CAPABILITY_LIST) {
      expect(capability.dryRunStrategy).toBe("vfs-diff");
      expect(capability.tags.length).toBeGreaterThan(0);
      expect(capability.description.length).toBeGreaterThan(0);
    }
  });

  it("validates canonical blueprints against each capability schema", () => {
    const featureInput = featureCrudCapability.schema.safeParse({
      fields: [
        { name: "total", required: true, type: "integer" },
        { enumValues: ["draft", "paid"], name: "status", required: true, type: "enum" },
        { name: "issuedAt", required: true, type: "timestamp" },
        { name: "paid", required: true, type: "boolean" },
        { name: "customer", required: true, type: "text" },
      ],
      kind: "feature.crud",
      name: "invoices",
      roles: ["user", "member"],
      tenantScoped: true,
      withForm: true,
      withMcp: true,
      withTable: true,
    });
    expect(featureInput.success).toBe(true);

    const tableInput = uiTableCapability.schema.safeParse({
      bulkActions: true,
      columns: [{ key: "total", label: "Total", renderer: "mono" }],
      csvExport: true,
      kind: "ui.table",
      name: "invoices-table",
      preset: "admin-bulk-crud",
      rowActions: ["view", "delete"],
      serverPagination: true,
    });
    expect(tableInput.success).toBe(true);

    const cardInput = uiCardCapability.schema.safeParse({
      actions: ["bookmark", "share"],
      font: "geist",
      gradient: "warm-glass",
      kind: "ui.card",
      mediaAspect: "16:9",
      name: "release-card",
      preset: "apple-editorial",
      radius: "xl",
    });
    expect(cardInput.success).toBe(true);
  });

  it("rejects invalid blueprints with actionable issues", () => {
    const missingEnumValues = featureCrudCapability.schema.safeParse({
      fields: [{ name: "status", required: true, type: "enum" }],
      kind: "feature.crud",
      name: "orders",
      roles: ["user"],
      tenantScoped: true,
      withForm: true,
      withMcp: true,
      withTable: true,
    });
    expect(missingEnumValues.success).toBe(false);
    if (!missingEnumValues.success) {
      expect(JSON.stringify(missingEnumValues.error.issues)).toContain("enumValues");
    }

    expect(
      uiTableCapability.schema.safeParse({
        bulkActions: false,
        columns: [{ key: "a", label: "A" }],
        csvExport: false,
        kind: "ui.table",
        name: "x",
        preset: "not-a-preset",
        rowActions: [],
        serverPagination: false,
      }).success,
    ).toBe(false);

    expect(
      uiCardCapability.schema.safeParse({
        actions: [],
        font: "comic-sans",
        gradient: "none",
        kind: "ui.card",
        mediaAspect: "none",
        name: "x",
        preset: "vercel-mono",
        radius: "md",
      }).success,
    ).toBe(false);

    expect(featureCrudCapability.schema.safeParse({ kind: "feature.crud" }).success).toBe(false);
  });

  it("getCapability throws CONFIG_INVALID for unknown ids", () => {
    expect(() => getCapability("feature.destroy")).toThrowError(
      /Unknown capability "feature\.destroy"/,
    );
    expect(getCapability("ui.card").id).toBe("ui.card");
  });
});
