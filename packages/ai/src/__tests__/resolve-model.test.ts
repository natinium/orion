import { experimental_decide } from "ai";
import { describe, expect, it } from "vitest";
import type { Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import {
  createDecisionLanguageModel,
  missingApiKeyError,
  resolveDecisionModel,
  assertResolvedTierSupports,
} from "../index";
import { createMockPlannerModel } from "@orionstack/testing";

/** BYOK resolver + tier-2 language-model adapter behavior (v3: no offline tier). */

describe("resolveDecisionModel", () => {
  it("explicit injected mock wins first (mock-or-heuristic tier)", async () => {
    const mock = createMockPlannerModel(["x"]) as unknown as Experimental_DecisionModelV4;
    const resolution = await resolveDecisionModel({
      env: { OPENAI_API_KEY: "sk-should-not-be-read" },
      explicitModel: {
        ...mock,
        doDecide: async () => ({ answers: {}, warnings: [] }),
        modelId: "orion-decision-mock",
        provider: "orion.testing",
        specificationVersion: "v4",
        supportedQuestionTypes: ["choice"],
      },
    });
    expect(resolution.tier).toBe("mock-or-heuristic");
    expect(resolution.source).toBe("explicit:orion.testing:orion-decision-mock");
    expect(resolution.model).toBeDefined();
  });

  it("OPENAI_API_KEY resolves the native decision model", async () => {
    const resolution = await resolveDecisionModel({
      env: { OPENAI_API_KEY: "sk-test" },
    });
    expect(resolution.tier).toBe("native");
    expect(resolution.source).toBe("openai:gpt-5.1");
    expect(resolution.model?.supportedQuestionTypes).toContain("choice");
  });

  it("ANTHROPIC_API_KEY resolves the native decision model", async () => {
    const resolution = await resolveDecisionModel({
      env: { ANTHROPIC_API_KEY: "sk-ant-test" },
    });
    expect(resolution.tier).toBe("native");
    expect(resolution.source).toBe("anthropic:claude-sonnet-4-5");
  });

  it("OLLAMA_BASE_URL resolves the tier-2 adapter", async () => {
    const resolution = await resolveDecisionModel({
      env: { OLLAMA_BASE_URL: "http://127.0.0.1:11434", ORION_OLLAMA_MODEL: "llama3.2:1b" },
    });
    expect(resolution.tier).toBe("language-model-adapter");
    expect(resolution.source).toBe("ollama:llama3.2:1b");
    expect(resolution.model?.supportedQuestionTypes).toEqual(["choice", "score", "boolean"]);
    expect(resolution.model?.supportedQuestionTypes).not.toContain("box");
  });

  it("no configuration → MISSING_API_KEY (never a silent heuristic)", async () => {
    await expect(resolveDecisionModel({ env: {} })).rejects.toMatchObject({
      code: "MISSING_API_KEY",
    });
    await expect(resolveDecisionModel({ env: {} })).rejects.toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);
  });

  it("missingApiKeyError carries actionable setup instructions", async () => {
    const error = missingApiKeyError();
    expect(error.message).toContain("GEMINI_API_KEY");
    expect(error.message).toContain("gemini-decision-2");
  });
});

describe("createDecisionLanguageModel (tier-2 adapter)", () => {
  it("round-trips choice/boolean answers through the JSON contract", async () => {
    const planner = createMockPlannerModel([
      JSON.stringify({
        db: { choice: "postgres", type: "choice" },
        needsAuth: { probability: 0.9, type: "boolean" },
      }),
    ]);
    const decisionModel = createDecisionLanguageModel(planner);
    const result = await experimental_decide({
      model: decisionModel,
      questions: {
        db: { criteria: { libsql: null, postgres: null }, type: "choice" },
        needsAuth: { instructions: "auth implied?", type: "boolean" },
      },
      state: [{ type: "json", value: { prompt: "postgres app with auth" } }],
    });
    expect(result.answers.db).toMatchObject({ choice: "postgres" });
    expect(result.answers.needsAuth).toMatchObject({ probability: 0.9 });
    expect(planner.doGenerateCalls).toHaveLength(1);
    const promptSent = JSON.stringify(planner.doGenerateCalls[0]);
    expect(promptSent).toContain("decision engine");
    expect(promptSent).toContain("postgres app with auth");
  });

  it("unanswered questions degrade to refusal (raw) — experimental_decide escalates", async () => {
    const planner = createMockPlannerModel(["{}"]);
    const decisionModel = createDecisionLanguageModel(planner);
    const raw = await decisionModel.doDecide({
      questions: { tone: { criteria: { warm: null }, type: "choice" } },
      state: [],
    });
    expect(raw.answers.tone).toMatchObject({ type: "refusal" });
    await expect(
      experimental_decide({
        model: decisionModel,
        questions: { tone: { criteria: { warm: null }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow(/refused question "tone"/);
  });

  it("fenced JSON and prose-wrapped JSON both parse", async () => {
    const fenced = createMockPlannerModel(['```json\n{"a":{"choice":"x","type":"choice"}}\n```']);
    const decisionModel = createDecisionLanguageModel(fenced);
    const result = await experimental_decide({
      model: decisionModel,
      questions: { a: { criteria: { x: null }, type: "choice" } },
      state: [],
    });
    expect(result.answers.a).toMatchObject({ choice: "x" });

    const prose = createMockPlannerModel([
      'Here you go: {"a":{"choice":"y","type":"choice"}} hope it helps',
    ]);
    const result2 = await experimental_decide({
      model: createDecisionLanguageModel(prose),
      questions: { a: { criteria: { y: null }, type: "choice" } },
      state: [],
    });
    expect(result2.answers.a).toMatchObject({ choice: "y" });
  });

  it("malformed adapter output throws TypeError (never silent)", async () => {
    const garbage = createMockPlannerModel(["no json here at all"]);
    const decisionModel = createDecisionLanguageModel(garbage);
    await expect(
      experimental_decide({
        model: decisionModel,
        questions: { a: { criteria: { x: null }, type: "choice" } },
        state: [],
      }),
    ).rejects.toThrow();
  });
});

describe("assertResolvedTierSupports", () => {
  it("rejects box questions ONLY on the language-model-adapter tier", () => {
    const adapter: { resolution: Parameters<typeof assertResolvedTierSupports>[0] } = {
      resolution: {
        model: {} as Experimental_DecisionModelV4,
        source: "ollama:x",
        tier: "language-model-adapter",
      },
    };
    expect(() => assertResolvedTierSupports(adapter.resolution, [{ type: "box" }])).toThrow(
      /box questions/,
    );
    expect(() =>
      assertResolvedTierSupports(adapter.resolution, [{ type: "choice" }]),
    ).not.toThrow();
    const native = {
      model: {} as Experimental_DecisionModelV4,
      source: "openai",
      tier: "native",
    } as const;
    expect(() => assertResolvedTierSupports(native, [{ type: "box" }])).not.toThrow();
    const nativeAgain = {
      model: {} as Experimental_DecisionModelV4,
      source: "anthropic",
      tier: "native",
    } as const;
    expect(() => assertResolvedTierSupports(nativeAgain, [{ type: "box" }])).not.toThrow();
  });
});
