import { describe, expect, it } from "vitest";
import { createMockDecisionModel, createMockPlannerModel } from "@orionstack/testing";
import { createDecisionLanguageModel } from "../decide/decision-language-model";
import { resolveDecisionModel } from "../decide/resolve-model";

/** Coverage edges: adapter parse errors and decide-failure wrapping for the
 * language-model adapter tier. The v2 pruner/ui-configurator offline
 * keyword matrix is gone — v3 never guesses. */

describe("adapter parse edges", () => {
  it("malformed answer payloads throw TypeError (never silent garbage)", async () => {
    const planner = createMockPlannerModel([JSON.stringify({ a: { nonsense: true } })]);
    const decisionModel = createDecisionLanguageModel(planner);
    await expect(
      decisionModel.doDecide({
        questions: { a: { criteria: { x: null }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow(/does not match the adapter JSON contract/);
  });

  it("non-object JSON output throws instead of yielding answers", async () => {
    const planner = createMockPlannerModel(["[1,2,3]"]);
    const decisionModel = createDecisionLanguageModel(planner);
    await expect(
      decisionModel.doDecide({
        questions: { a: { criteria: { x: null }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow(/no JSON object|does not match/);
  });
});

describe("decision-failure wrapping", () => {
  it("decision failures surface at decide time (never swallowed)", async () => {
    const model = createMockDecisionModel([{ risky: { choice: "a", type: "choice" } }]);
    const failing = {
      ...model,
      doDecide: async () => {
        throw new Error("provider exploded");
      },
    } as typeof model;
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: failing });
    expect(resolution.tier).toBe("mock-or-heuristic");
    await expect(
      resolution.model.doDecide({
        questions: { risky: { criteria: { a: "a value", b: "b value" }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow(/provider exploded/);
  });

  it("fenced output without braces throws (never returns garbage)", async () => {
    const planner = createMockPlannerModel(["```json\nno braces at all\n```"]);
    const decisionModel = createDecisionLanguageModel(planner);
    await expect(
      decisionModel.doDecide({
        questions: { a: { criteria: { x: null }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow(/no JSON object/);
  });

  it("bare-prefix plain object answers map score answers too", async () => {
    const planner = createMockPlannerModel([
      JSON.stringify({ level: { score: 0.5, type: "score" } }),
    ]);
    const decisionModel = createDecisionLanguageModel(planner);
    const result = await decisionModel.doDecide({
      questions: { level: { criteria: ["low", "high"], type: "score" } },
      state: [],
    });
    expect(result.answers.level).toMatchObject({ score: 0.5 });
  });
});
