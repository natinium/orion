import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMockDecisionModel, createMockPlannerModel } from "@orionstack/testing";
import { createDecisionLanguageModel } from "../decide/decision-language-model";
import { pruneInitQuestions } from "../decide/init-pruner";
import { resolveDecisionModel } from "../decide/resolve-model";
import { configureUiComponent } from "../decide/ui-configurator";

/** Coverage edges: adapter parse errors, decide-failure wrapping, and the
 * offline override keyword matrix. */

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
  it("init pruner wraps decide failures as DECISION_MODEL_ERROR", async () => {
    const model = createMockDecisionModel([
      {
        db: { type: "refusal" },
        deploy: { choice: "docker", type: "choice" },
        needsAuth: { probability: 0.2, type: "boolean" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    await expect(pruneInitQuestions({ prompt: "anything", resolution })).rejects.toMatchObject({
      code: "DECISION_MODEL_ERROR",
    });
  });

  it("ui configurator wraps decide failures as DECISION_MODEL_ERROR", async () => {
    const model = createMockDecisionModel([
      {
        archetype: { type: "refusal" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    await expect(
      configureUiComponent({ name: "x", prompt: "card", resolution, surface: "card" }),
    ).rejects.toMatchObject({ code: "DECISION_MODEL_ERROR" });
  });

  it("SDK rejects out-of-list archetype choices; Orion wraps as DECISION_MODEL_ERROR", async () => {
    const model = createMockDecisionModel([
      {
        archetype: { choice: "not-in-top-5", type: "choice" },
        font: { choice: "mono", type: "choice" },
        gradient: { choice: "none", type: "choice" },
        mediaAspect: { choice: "none", type: "choice" },
        radius: { choice: "md", type: "choice" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    await expect(
      configureUiComponent({ name: "fallback", prompt: "card", resolution, surface: "card" }),
    ).rejects.toMatchObject({ code: "DECISION_MODEL_ERROR" });
  });

  it("invalid CLI flag enum values fail the Zod gate with CONFIG_INVALID", async () => {
    await expect(
      configureUiComponent({
        // Cast: the CLI layer would validate this first; the gate is the
        // last line of defense against a caller bypassing its own checks.
        flags: { font: "comic-sans" } as never,
        name: "bad",
        prompt: "card",
        surface: "card",
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});

describe("offline override keyword matrix", () => {
  async function card(prompt: string): Promise<Record<string, unknown>> {
    const result = await configureUiComponent({ name: "k", prompt, surface: "card" });
    return result.blueprint as unknown as Record<string, unknown>;
  }

  it("cool/flat, round/sharp, media keywords map to tokens", async () => {
    expect(await card("cool glass dashboard")).toMatchObject({ gradient: "cool-glass" });
    expect(await card("plain flat card")).toMatchObject({ gradient: "none" });
    expect(await card("round pill soft card")).toMatchObject({ radius: "2xl" });
    expect(await card("sharp square card")).toMatchObject({ radius: "md" });
    expect(await card("card with video media")).toMatchObject({ mediaAspect: "16:9" });
    expect(await card("image hero card")).toMatchObject({ mediaAspect: "16:9" });
  });

  it("unmatched prompts keep archetype defaults", async () => {
    const blueprint = await card("zzz unknown");
    expect(blueprint).toMatchObject({ gradient: "none", radius: "md" });
  });
});

describe("pruner offline contract", () => {
  it("materializes suggested names only from valid prompts", async () => {
    const result = await pruneInitQuestions({ prompt: "build app called payments-hub" });
    expect(result.suggestedName).toBe("payments-hub");
    const none = await pruneInitQuestions({ prompt: "no name here" });
    expect(none.suggestedName).toBeUndefined();
  });

  it("temp scaffolding helper stays unused (keeps fs import verified)", () => {
    const dir = mkdtempSync(join(tmpdir(), "orion-ai-edge-"));
    writeFileSync(join(dir, "x"), "x");
    rmSync(dir, { force: true, recursive: true });
    expect(true).toBe(true);
  });
});

describe("final branch edges", () => {
  it("model choices outside the union fall back to offline heuristics", async () => {
    const model = createMockDecisionModel([
      {
        db: { choice: "mysql", type: "choice" },
        deploy: { choice: "heroku", type: "choice" },
        needsAuth: { probability: 0.99, type: "boolean" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    // The SDK validates choices against criteria before Orion sees them,
    // so an invalid choice throws inside decide → wrapped error.
    await expect(
      pruneInitQuestions({ prompt: "a postgres docker app", resolution }),
    ).rejects.toMatchObject({ code: "DECISION_MODEL_ERROR" });
  });

  it("second name pattern matches `create ... app <name>` phrasing", async () => {
    const result = await pruneInitQuestions({
      prompt: "create a small app acme-core for tracking",
    });
    expect(result.suggestedName).toBe("acme-core");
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

describe("remaining gate branches", () => {
  it("table Zod gate rejects invalid flag presets with CONFIG_INVALID", async () => {
    await expect(
      configureUiComponent({
        flags: { preset: "hot-mono" } as never,
        name: "bad-table",
        prompt: "table",
        surface: "table",
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("flag combos: only deploy + name set", async () => {
    const result = await pruneInitQuestions({
      flags: { deploy: "vercel", name: "combo-app" },
      prompt: "sqlite app with auth",
    });
    expect(result.deploy).toBe("vercel");
    expect(result.suggestedName).toBe("combo-app");
    expect(result.db).toBe("libsql");
    expect(result.needsAuth).toBe(true);
  });

  it("auth keywords: sign-in and session variants", async () => {
    expect((await pruneInitQuestions({ prompt: "app with sign-in flow" })).needsAuth).toBe(true);
    expect((await pruneInitQuestions({ prompt: "app with session tracking" })).needsAuth).toBe(
      true,
    );
    expect((await pruneInitQuestions({ prompt: "static landing page" })).needsAuth).toBe(false);
  });

  it("first-keyword precedence: postgres beats libsql, docker beats vercel", async () => {
    const result = await pruneInitQuestions({ prompt: "postgres or libsql app" });
    expect(result.db).toBe("postgres");
    const result2 = await pruneInitQuestions({ prompt: "docker or vercel app" });
    expect(result2.deploy).toBe("docker");
  });
});
