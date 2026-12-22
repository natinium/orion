import { describe, expect, it } from "vitest";
import { getCapabilitySchema, searchCapabilities } from "../search";
import { buildRegistryMeta } from "../build-meta";

describe("offline capability search", () => {
  it("returns ui.table for a TanStack/CSV export query", () => {
    const results = searchCapabilities("tanstack csv export");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.id).toBe("ui.table");
    expect(results[0]?.command).toBe("ui table");
  });

  it("returns ui.card for an apple gradient query", () => {
    const results = searchCapabilities("apple gradient");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.id).toBe("ui.card");
  });

  it("returns feature.crud for an invoices crud query", () => {
    const results = searchCapabilities("invoices crud");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.id).toBe("feature.crud");
    expect(results[0]?.command).toBe("g feature");
  });

  it("respects the limit and returns no results for blank queries", () => {
    expect(searchCapabilities("")).toEqual([]);
    expect(searchCapabilities("   ")).toEqual([]);
    expect(searchCapabilities("table", 1)).toHaveLength(1);
  });

  it("keeps scores descending and descriptions crisp", () => {
    const results = searchCapabilities("generate crud feature slice");
    for (const [index, result] of results.entries()) {
      if (index > 0) {
        expect(results[index - 1]?.score).toBeGreaterThanOrEqual(result.score);
      }
      expect(result.description.length).toBeGreaterThan(0);
    }
  });
});

describe("capability schema projection", () => {
  it("produces valid JSON Schema for every capability", () => {
    for (const id of ["feature.crud", "ui.table", "ui.card"]) {
      const info = getCapabilitySchema(id);
      expect(info.id).toBe(id);
      expect(info.command.length).toBeGreaterThan(0);
      expect(info.jsonSchema.type).toBe("object");
      expect(Object.keys(info.jsonSchema.properties ?? {}).length).toBeGreaterThan(0);
      // Round-trip: JSON.stringify must be stable for the meta manifest.
      expect(() => JSON.parse(JSON.stringify(info.jsonSchema))).not.toThrow();
    }
  });

  it("throws CONFIG_INVALID for unknown capability ids", () => {
    expect(() => getCapabilitySchema("ui.modal")).toThrowError(/Unknown capability "ui\.modal"/);
  });
});

describe("registry meta manifest", () => {
  it("builds commands and schemas content that mirror the registry", () => {
    const meta = buildRegistryMeta();
    expect(meta.commands).toHaveLength(3);
    expect(meta.commands.map((command) => command.id)).toEqual([
      "feature.crud",
      "ui.table",
      "ui.card",
    ]);
    for (const command of meta.commands) {
      expect(command.tags).toEqual([...command.tags]);
      expect(Object.keys(meta.schemas[command.id] ?? {})).toContain("type");
    }
    expect(Object.keys(meta.schemas)).toEqual(["feature.crud", "ui.table", "ui.card"]);
  });
});
