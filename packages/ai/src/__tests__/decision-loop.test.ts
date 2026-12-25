import { describe, expect, it } from "vitest";
import { createMockDecisionModel, type MockDecisionTurn } from "@orionstack/testing";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";
import {
  DEFAULT_MAX_STEPS,
  GOAL_COMPLETE_THRESHOLD,
  MAX_LOOP_STEPS,
  runDecisionBuildLoop,
} from "../loop/decision-loop";
import type { DecidedUiTree } from "../loop/ui-tree";

/**
 * Bounded Decision Loop: done ONLY on green gates + goal ≥ 0.85, hard step
 * cap, exactly 2 batched decide passes per step, ZERO extract calls when a
 * --spec is provided.
 */

const SPEC = FreeformUiSpecSchema.parse({
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [
    { name: "title", label: "Title", kind: "text" },
    { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
  ],
});

/** Pass 1 answers: centered card, header, input form + checklist display. */
const PASS1_TURN: MockDecisionTurn = {
  layout__root_shell: { type: "choice", choice: "centered_card" },
  layout__outer_surface: { type: "choice", choice: "card" },
  layout__max_width: { type: "choice", choice: "lg" },
  layout__has_header: { type: "boolean", probability: 0.95 },
  layout__has_input_form: { type: "boolean", probability: 0.9 },
  layout__has_filter_tabs: { type: "boolean", probability: 0.1 },
  layout__has_stats_bar: { type: "boolean", probability: 0.1 },
  layout__primary_display: { type: "choice", choice: "checklist" },
  list__has_priority_badges: { type: "boolean", probability: 0.9 },
};

/** Pass 2 answers: react_state form + divider list with all row controls. */
const PASS2_TURN: MockDecisionTurn = {
  form__engine: { type: "choice", choice: "react_state" },
  form__layout: { type: "choice", choice: "stacked_col" },
  form__input_kind: { type: "choice", choice: "input" },
  form__has_enum_select: { type: "boolean", probability: 0.9 },
  list__item_style: { type: "choice", choice: "divider_rows" },
  list__has_toggle_checkbox: { type: "boolean", probability: 0.9 },
  list__has_delete_button: { type: "boolean", probability: 0.9 },
  list__has_enum_badge: { type: "boolean", probability: 0.9 },
  list__has_empty_state: { type: "boolean", probability: 0.9 },
};

const GOAL_MET_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: GOAL_COMPLETE_THRESHOLD + 0.05 },
};

const GOAL_UNMET_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: GOAL_COMPLETE_THRESHOLD - 0.1 },
};

function okGates(): {
  compile: (tree: DecidedUiTree, step: number) => Promise<{ ok: boolean; files: string[] }>;
  verifyLint: () => Promise<{ ok: boolean; output: string }>;
  verifyTypecheck: () => Promise<{ ok: boolean; output: string }>;
} {
  return {
    compile: async () => ({
      ok: true,
      files: ["src/app/page.tsx", "src/components/todo-workspace.tsx"],
    }),
    verifyLint: async () => ({ ok: true, output: "" }),
    verifyTypecheck: async () => ({ ok: true, output: "" }),
  };
}

describe("runDecisionBuildLoop", () => {
  it("finishes in one step when all gates pass and the goal is met", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      callbacks: okGates(),
    });
    expect(result.done).toBe(true);
    expect(result.steps.length).toBe(1);
    expect(result.files.length).toBe(2);
    expect(result.tree?.layout.rootShell).toBe("centered_card");
    expect(result.tree?.regions).toEqual([
      { index: 0, type: "form" },
      { index: 1, type: "list" },
    ]);
    // Exactly 2 batched passes + 1 completion check.
    expect(model.calls.length).toBe(3);
    expect(model.calls[0]?.questionIds).toContain("layout__root_shell");
    expect(model.calls[1]?.questionIds).toContain("form__engine");
    expect(model.calls[2]?.questionIds).toEqual(["is_goal_complete"]);
    // Regression (Task 10C): the completion call must ride the step
    // telemetry so `--json` consumers can account for EVERY decision call's
    // tokens — not just pass1/pass2.
    const stepZero = result.steps[0] as {
      completion?: { questionCount: number; modelId: string };
    };
    expect(stepZero.completion).toBeDefined();
    expect(stepZero.completion?.questionCount).toBe(1);
    expect(stepZero.completion?.modelId).toBe("gemini-decision-2");
  });

  it("makes ZERO extract calls when --spec is provided", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      callbacks: okGates(),
    });
    expect(result.done).toBe(true);
    expect(result.steps.every((entry) => entry.extracted === false)).toBe(true);
    // No extraction model was even required.
    expect(result.spec).toEqual(SPEC);
  });

  it("blocks done=true when lint fails even with goal = 0.99", async () => {
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_MET_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_MET_TURN,
    ]);
    const gates = okGates();
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 2,
      callbacks: {
        ...gates,
        verifyLint: async () => ({ ok: false, output: "oxlint: 1 error" }),
      },
    });
    expect(result.done).toBe(false);
    expect(result.steps.length).toBe(2);
    expect(result.steps[0]?.done).toBe(false);
    expect(result.steps[0]?.lintOk).toBe(false);
    expect(result.reason).toContain("oxlint failed");
    // The next iteration re-runs the batched passes (calls 4..6).
    expect(model.calls.length).toBe(6);
    expect(model.calls[3]?.questionIds).toContain("layout__root_shell");
  });

  it("blocks done=true when tsc fails even with goal = 0.99", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 1,
      callbacks: {
        ...okGates(),
        verifyTypecheck: async () => ({ ok: false, output: "tsc: TS2322" }),
      },
    });
    expect(result.done).toBe(false);
    expect(result.reason).toContain("tsc failed");
  });

  it("blocks done=true when the HTTP probe fails even with goal = 0.99", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 1,
      probeUrl: "http://127.0.0.1:39999",
      callbacks: {
        ...okGates(),
        probeHttp: async () => ({ ok: false, status: 500, hasNextErrorOverlay: true, snippet: "" }),
      },
    });
    expect(result.done).toBe(false);
    expect(result.steps[0]?.httpOk).toBe(false);
    expect(result.reason).toContain("dev-server probe failed");
  });

  it("blocks done=true when the completion check is below the threshold", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_UNMET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 1,
      callbacks: okGates(),
    });
    expect(result.done).toBe(false);
    expect(result.steps[0]?.goalComplete).toBeCloseTo(GOAL_COMPLETE_THRESHOLD - 0.1, 10);
    expect(result.reason).toContain("goal complete");
  });

  it("caps iterations at the hard MAX_LOOP_STEPS ceiling", async () => {
    // Varying trees per iteration (alternating width) keep the stale
    // circuit breaker from firing, so the cap itself is what stops the loop.
    const turns: MockDecisionTurn[] = [];
    for (let index = 0; index < MAX_LOOP_STEPS; index += 1) {
      turns.push(
        {
          ...PASS1_TURN,
          layout__max_width: {
            type: "choice",
            choice: index % 2 === 0 ? "lg" : "xl",
          },
        },
        PASS2_TURN,
        GOAL_UNMET_TURN,
      );
    }
    const model = createMockDecisionModel(turns);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 50,
      callbacks: okGates(),
    });
    expect(result.done).toBe(false);
    expect(result.steps.length).toBe(MAX_LOOP_STEPS);
    expect(result.reason).toContain("bounded loop exhausted");
    expect(DEFAULT_MAX_STEPS).toBe(8);
  });

  it("stale-iteration circuit breaker stops identical failing repeats", async () => {
    // Task 10D STEP 3 regression: the dogfood loop burned 8 identical
    // failing steps (goal=0.0098). Now the second identical iteration stops
    // immediately instead of re-asking the same questions.
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_UNMET_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_UNMET_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_UNMET_TURN,
    ]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 8,
      callbacks: okGates(),
    });
    expect(result.done).toBe(false);
    expect(result.steps.length).toBe(2);
    expect(result.reason).toContain("stale iteration circuit breaker");
    // Two iterations = 6 decide calls; the third turn set is NEVER consumed.
    expect(model.calls.length).toBe(6);
  });

  it("feeds compact structured diagnostics into subsequent decide state", async () => {
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_UNMET_TURN,
      {
        ...PASS1_TURN,
        layout__max_width: { type: "choice", choice: "xl" },
      },
      PASS2_TURN,
      GOAL_MET_TURN,
    ]);
    const gates = okGates();
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      maxSteps: 2,
      callbacks: {
        ...gates,
        verifyTypecheck: async () => ({
          ok: false,
          output: "src/app/page.tsx:12:5 - error TS2322: Type 'x' is not assignable.",
        }),
      },
    });
    expect(result.steps.length).toBe(2);
    // The second iteration's pass1 state must carry the structured
    // diagnostics of the failed first iteration. The AI SDK serializes the
    // shared state into state parts before doDecide, so assert on the
    // serialized payload.
    const serializedState = JSON.stringify(model.calls[3]?.state ?? {});
    expect(serializedState).toContain('"tscOk":false');
    expect(serializedState).toContain('["form","list"]');
    expect(serializedState).toContain("TS2322");
  });

  it("streams per-step telemetry through onStep", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const seen: number[] = [];
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      callbacks: {
        ...okGates(),
        onStep: (entry) => seen.push(entry.step),
      },
    });
    expect(result.done).toBe(true);
    expect(seen).toEqual([0]);
    expect(result.steps[0]?.pass1?.structuralKeys.length).toBeGreaterThan(0);
  });
});
