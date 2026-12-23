import { describe, expect, it } from "vitest";
import { planBlueprint } from "../planner/blueprint-agent";
import { createMockPlannerModel } from "@orionstack/testing";

/** System 2 planner: ToolLoopAgent + strictly validated submit_blueprint. */

describe("planBlueprint", () => {
  it("accepts a valid ui.card tool call and returns the parsed blueprint", async () => {
    const model = createMockPlannerModel([
      {
        toolCall: {
          input: {
            actions: ["read-more", "share"],
            font: "inter-tight",
            gradient: "warm-glass",
            kind: "ui.card",
            mediaAspect: "16:9",
            name: "spotlight",
            preset: "apple-editorial",
            radius: "xl",
          },
          toolName: "submit_blueprint",
        },
      },
    ]);
    const result = await planBlueprint({
      model,
      prompt: "an apple editorial spotlight card",
    });
    expect(result.blueprint).toMatchObject({
      kind: "ui.card",
      name: "spotlight",
      preset: "apple-editorial",
    });
    expect(result.toolCalls).toBe(1);
    expect(model.doGenerateCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("accepts a valid ui.table tool call", async () => {
    const model = createMockPlannerModel([
      {
        toolCall: {
          input: {
            bulkActions: true,
            columns: [{ key: "id", label: "Id", renderer: "mono" }],
            csvExport: true,
            kind: "ui.table",
            name: "invoices",
            preset: "admin-bulk-crud",
            rowActions: ["view", "edit"],
            serverPagination: true,
          },
          toolName: "submit_blueprint",
        },
      },
    ]);
    const result = await planBlueprint({ model, prompt: "admin invoice table" });
    expect(result.blueprint).toMatchObject({ kind: "ui.table", preset: "admin-bulk-crud" });
  });

  it("rejects an invalid blueprint with BLUEPRINT_INVALID", async () => {
    const model = createMockPlannerModel([
      {
        toolCall: {
          input: {
            font: "comic-sans",
            gradient: "warm-glass",
            kind: "ui.card",
            mediaAspect: "none",
            name: "bad",
            preset: "not-a-preset",
            radius: "md",
          },
          toolName: "submit_blueprint",
        },
      },
    ]);
    await expect(planBlueprint({ model, prompt: "anything" })).rejects.toMatchObject({
      code: "BLUEPRINT_INVALID",
    });
  });

  it("a plain-text reply without the tool call fails with BLUEPRINT_NOT_SUBMITTED", async () => {
    const model = createMockPlannerModel(['I would build a card. {"kind":"ui.card"}']);
    await expect(planBlueprint({ model, prompt: "plan a card" })).rejects.toMatchObject({
      code: "BLUEPRINT_NOT_SUBMITTED",
    });
  });

  it("an invalid TOOL CALL input (schema mismatch) fails without crashing the loop", async () => {
    const model = createMockPlannerModel([
      {
        toolCall: {
          input: "not even an object",
          toolName: "submit_blueprint",
        },
      },
    ]);
    await expect(planBlueprint({ model, prompt: "plan" })).rejects.toThrow();
  });
});
