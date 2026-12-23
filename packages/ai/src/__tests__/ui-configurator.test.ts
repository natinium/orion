import { describe, expect, it } from "vitest";
import { configureUiComponent, searchArchetypes, UI_ARCHETYPES } from "../decide/ui-configurator";
import { resolveDecisionModel } from "../decide/resolve-model";
import { createMockDecisionModel } from "@orionstack/testing";

/** 2-stage UI configurator: MiniSearch ranking + bounded decide flow. */

describe("searchArchetypes (stage 1)", () => {
  it("ranks apple-editorial first for editorial prompts", () => {
    const ranked = searchArchetypes("apple style warm glass editorial card");
    expect(ranked[0]).toBe("apple-editorial");
    expect(ranked.length).toBeLessThanOrEqual(5);
  });

  it("ranks admin-bulk-crud for export/bulk prompts", () => {
    const ranked = searchArchetypes("admin table with csv export and bulk select");
    expect(ranked[0]).toBe("admin-bulk-crud");
  });

  it("caps at 5 and falls back to vercel-mono on empty matches", () => {
    expect(searchArchetypes("zyqqx zzza")).toEqual(["vercel-mono"]);
    const corpusSize = UI_ARCHETYPES.length;
    expect(corpusSize).toBe(5);
  });
});

describe("configureUiComponent (offline)", () => {
  it("apple prompt → apple-editorial card with warm glass", async () => {
    const result = await configureUiComponent({
      name: "spotlight",
      prompt: "apple style warm glass gradient card",
      surface: "card",
    });
    expect(result.mode).toBe("offline-heuristic");
    expect(result.archetype).toBe("apple-editorial");
    expect(result.blueprint).toMatchObject({
      gradient: "warm-glass",
      kind: "ui.card",
      name: "spotlight",
      preset: "apple-editorial",
    });
  });

  it("keyword overrides: mono font + sharp radius", async () => {
    const result = await configureUiComponent({
      name: "code-card",
      prompt: "minimal sharp mono developer card",
      surface: "card",
    });
    expect(result.blueprint).toMatchObject({ font: "mono", radius: "md" });
    expect(result.overridesApplied).toBeGreaterThanOrEqual(2);
  });

  it("table surface: export/bulk keywords land on admin-bulk-crud", async () => {
    const result = await configureUiComponent({
      name: "invoices",
      prompt: "admin invoice table with csv export and bulk select",
      surface: "table",
    });
    expect(result.blueprint).toMatchObject({
      bulkActions: true,
      csvExport: true,
      kind: "ui.table",
      name: "invoices",
      preset: "admin-bulk-crud",
    });
  });

  it("explicit CLI flags win over decided overrides", async () => {
    const result = await configureUiComponent({
      flags: { gradient: "none", radius: "md" },
      name: "spotlight",
      prompt: "apple style warm glass gradient card",
      surface: "card",
    });
    expect(result.blueprint).toMatchObject({ gradient: "none", radius: "md" });
  });
});

describe("configureUiComponent (decision-model)", () => {
  it("mock decide picks archetype + overrides through the bounded gate", async () => {
    const model = createMockDecisionModel([
      {
        archetype: { choice: "linear-dark", type: "choice" },
        font: { choice: "geist", type: "choice" },
        gradient: { choice: "cool-glass", type: "choice" },
        mediaAspect: { choice: "none", type: "choice" },
        radius: { choice: "lg", type: "choice" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    const result = await configureUiComponent({
      name: "night-metrics",
      prompt: "dashboard card",
      resolution,
      surface: "card",
    });
    expect(result.mode).toBe("decision-model");
    expect(result.archetype).toBe("linear-dark");
    expect(result.blueprint).toMatchObject({ preset: "linear-dark", gradient: "cool-glass" });
    expect(model.calls).toHaveLength(1);
    // Bounded question set: archetype + ≤6 overrides (card: 4 here).
    expect(model.calls[0]?.questionIds.length).toBeLessThanOrEqual(6);
  });

  it("boolean overrides map by probability threshold", async () => {
    const model = createMockDecisionModel([
      {
        archetype: { choice: "admin-bulk-crud", type: "choice" },
        bulkActions: { probability: 0.2, type: "boolean" },
        csvExport: { probability: 0.95, type: "boolean" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    const result = await configureUiComponent({
      name: "ops",
      prompt: "operations table",
      resolution,
      surface: "table",
    });
    expect(result.blueprint).toMatchObject({ bulkActions: false, csvExport: true });
  });
});
