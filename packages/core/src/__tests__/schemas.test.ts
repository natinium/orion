import { describe, expect, it } from "vitest";
import {
  OrionBlueprintSchema,
  OrionFeatureCrudBlueprintSchema,
  OrionManifestSchema,
  OrionUiCardBlueprintSchema,
  OrionUiTableBlueprintSchema,
} from "../index";

const validManifest = {
  createdAt: "2026-12-21T00:00:00.000Z",
  orionVersion: "0.1.0",
  projectName: "plugin-stress-app",
  reproducibleCommand: "orion init plugin-stress-app --db libsql --deploy vercel",
  updatedAt: "2026-12-21T00:00:00.000Z",
  version: "1",
};

describe("OrionManifestSchema", () => {
  it("parses a minimal manifest and populates defaults", () => {
    const result = OrionManifestSchema.safeParse(validManifest);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.db).toBe("libsql");
      expect(result.data.deploy).toBe("vercel");
      expect(result.data.framework).toBe("next");
      expect(result.data.plugins).toEqual([]);
      expect(result.data.features).toEqual([]);
    }
  });

  it("keeps explicit values and optional presets", () => {
    const result = OrionManifestSchema.safeParse({
      ...validManifest,
      db: "postgres",
      deploy: "docker",
      features: ["todos", "billing"],
      framework: "tanstack-start",
      plugins: ["auth", "orgs"],
      preset: "saas-starter",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.db).toBe("postgres");
      expect(result.data.deploy).toBe("docker");
      expect(result.data.framework).toBe("tanstack-start");
      expect(result.data.preset).toBe("saas-starter");
      expect(result.data.plugins).toEqual(["auth", "orgs"]);
    }
  });

  it("rejects invalid slugs, versions, and timestamps", () => {
    expect(OrionManifestSchema.safeParse({ ...validManifest, projectName: "My App" }).success).toBe(
      false,
    );
    expect(
      OrionManifestSchema.safeParse({ ...validManifest, projectName: "-leading-dash" }).success,
    ).toBe(false);
    expect(
      OrionManifestSchema.safeParse({ ...validManifest, projectName: "a".repeat(64) }).success,
    ).toBe(false);
    expect(OrionManifestSchema.safeParse({ ...validManifest, version: "2" }).success).toBe(false);
    expect(OrionManifestSchema.safeParse({ ...validManifest, version: 1 }).success).toBe(false);
    expect(
      OrionManifestSchema.safeParse({ ...validManifest, createdAt: "last tuesday" }).success,
    ).toBe(false);
    expect(OrionManifestSchema.safeParse({ ...validManifest, db: "d1" }).success).toBe(false);
  });
});

describe("OrionFeatureCrudBlueprintSchema", () => {
  const validCrud = {
    fields: [
      { name: "title", required: true, type: "text" },
      { name: "priority", type: "enum", enumValues: ["low", "medium", "high"] },
      { name: "completed", type: "boolean" },
    ],
    kind: "feature.crud",
    name: "todos",
    roles: ["admin", "member"],
    tenantScoped: true,
    withForm: true,
    withMcp: false,
    withTable: true,
  };

  it("parses a valid feature.crud blueprint", () => {
    const result = OrionFeatureCrudBlueprintSchema.safeParse(validCrud);
    expect(result.success).toBe(true);
  });

  it("rejects enum fields without a non-empty enumValues array", () => {
    const missing = OrionFeatureCrudBlueprintSchema.safeParse({
      ...validCrud,
      fields: [{ name: "priority", type: "enum" }],
    });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      const issue = missing.error.issues[0];
      expect(issue?.message).toContain("enumValues");
      expect(issue?.path).toContain("fields");
    }

    const empty = OrionFeatureCrudBlueprintSchema.safeParse({
      ...validCrud,
      fields: [{ name: "priority", type: "enum", enumValues: [] }],
    });
    expect(empty.success).toBe(false);
  });

  it("rejects unknown kinds, field types, and shapes", () => {
    expect(
      OrionFeatureCrudBlueprintSchema.safeParse({ ...validCrud, kind: "feature.list" }).success,
    ).toBe(false);
    expect(
      OrionFeatureCrudBlueprintSchema.safeParse({
        ...validCrud,
        fields: [{ name: "bad", type: "blob" }],
      }).success,
    ).toBe(false);
    expect(OrionFeatureCrudBlueprintSchema.safeParse({ ...validCrud, name: "" }).success).toBe(
      false,
    );
  });
});

describe("OrionUiTableBlueprintSchema", () => {
  const validTable = {
    bulkActions: true,
    columns: [
      { key: "title", label: "Title", renderer: "text" },
      { key: "status", label: "Status", renderer: "status" },
    ],
    csvExport: false,
    kind: "ui.table",
    name: "todos-table",
    preset: "admin-bulk-crud",
    rowActions: ["view", "edit", "delete"],
    serverPagination: true,
  };

  it("parses a valid ui.table blueprint", () => {
    const result = OrionUiTableBlueprintSchema.safeParse(validTable);
    expect(result.success).toBe(true);
  });

  it("rejects unknown presets, renderers, and row actions", () => {
    expect(
      OrionUiTableBlueprintSchema.safeParse({ ...validTable, preset: "bootstrap" }).success,
    ).toBe(false);
    expect(
      OrionUiTableBlueprintSchema.safeParse({
        ...validTable,
        columns: [{ key: "x", label: "X", renderer: "sparkline" }],
      }).success,
    ).toBe(false);
    expect(
      OrionUiTableBlueprintSchema.safeParse({ ...validTable, rowActions: ["drop"] }).success,
    ).toBe(false);
  });

  it("feeds the discriminated OrionBlueprintSchema union", () => {
    expect(OrionBlueprintSchema.safeParse(validTable).success).toBe(true);
    expect(OrionBlueprintSchema.safeParse({ ...validTable, kind: "ui.card" }).success).toBe(false);
  });
});

describe("OrionUiCardBlueprintSchema", () => {
  const validCard = {
    actions: ["bookmark", "share"],
    font: "inter-tight",
    gradient: "warm-glass",
    kind: "ui.card",
    mediaAspect: "16:9",
    name: "pricing-card",
    preset: "apple-editorial",
    radius: "xl",
  };

  it("parses a valid ui.card blueprint", () => {
    const result = OrionUiCardBlueprintSchema.safeParse(validCard);
    expect(result.success).toBe(true);
  });

  it("rejects unknown gradients, radii, and aspects", () => {
    expect(OrionUiCardBlueprintSchema.safeParse({ ...validCard, gradient: "neon" }).success).toBe(
      false,
    );
    expect(OrionUiCardBlueprintSchema.safeParse({ ...validCard, radius: "3xl" }).success).toBe(
      false,
    );
    expect(
      OrionUiCardBlueprintSchema.safeParse({ ...validCard, mediaAspect: "21:9" }).success,
    ).toBe(false);
    expect(OrionUiCardBlueprintSchema.safeParse({ ...validCard, font: "comic-sans" }).success).toBe(
      false,
    );
  });
});
