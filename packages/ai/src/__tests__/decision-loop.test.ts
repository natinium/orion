import { describe, expect, it } from "vitest";
import { createMockDecisionModel, type MockDecisionTurn } from "@orionstack/testing";
import { createOrionGoogleRegistry } from "../providers";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";
import {
  DEFAULT_MAX_STEPS,
  GOAL_COMPLETE_THRESHOLD,
  GOAL_COMPLETE_THRESHOLD_GATES_GREEN,
  MAX_LOOP_STEPS,
  STALE_REPEAT_ACCEPT_THRESHOLD,
  runDecisionBuildLoop,
} from "../loop/decision-loop";
import type { DecidedUiTree } from "../loop/ui-tree";

/**
 * Bounded Decision Loop: done ONLY on green gates + goal ≥ calibrated
 * threshold (0.70 gates-green / 0.85 otherwise), hard step cap, exactly 2
 * batched decide passes per step, ZERO extract calls when a --spec is
 * provided, and canonical identical-repeat circuit breaking (Task 10F).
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

/** Below BOTH calibrated thresholds (0.70 gates-green / 0.85 strict). */
const GOAL_UNMET_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: 0.5 },
};

/** Above the gates-green threshold but below the strict one. */
const GOAL_BORDERLINE_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: GOAL_COMPLETE_THRESHOLD_GATES_GREEN + 0.06 },
};

/** Above the acceptance floor but below the gates-green threshold. */
const GOAL_LOW_CONFIDENCE_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: STALE_REPEAT_ACCEPT_THRESHOLD + 0.01 },
};

/** Below the acceptance floor — never accepted, even on identical repeats. */
const GOAL_LOW_TURN: MockDecisionTurn = {
  is_goal_complete: { type: "boolean", probability: STALE_REPEAT_ACCEPT_THRESHOLD - 0.25 },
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
    expect(result.steps[0]?.goalComplete).toBeCloseTo(0.5, 10);
    expect(result.steps[0]?.goalThreshold).toBe(GOAL_COMPLETE_THRESHOLD_GATES_GREEN);
    expect(result.reason).toContain("goal complete");
  });

  it("Task 10F STEP 2: borderline goal (0.76) is accepted immediately when all gates are green", async () => {
    // Live Round 2: step 0 was fully green (compile ✓ · lint ✓ · tsc ✓) and
    // scored goal = 0.7593 — the old flat 0.85 threshold rejected it and
    // burned 7 identical retries (~35s). The calibrated gates-green
    // threshold (0.70) converges on the FIRST step.
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_BORDERLINE_TURN]);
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
    expect(model.calls.length).toBe(3);
    expect(result.steps[0]?.goalThreshold).toBe(GOAL_COMPLETE_THRESHOLD_GATES_GREEN);
  });

  it("Task 10F STEP 2: identical clean repeat with confidence >= 0.65 converges cleanly", async () => {
    // Gates green, confidence between the acceptance floor and the
    // gates-green threshold: step 0 misses the calibrated threshold, and the
    // identical step-1 repeat accepts borderline confidence instead of
    // burning identical retries (max 2 steps / 6 decide calls, never 8×3).
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_CONFIDENCE_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_CONFIDENCE_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_CONFIDENCE_TURN,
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
    expect(result.done).toBe(true);
    expect(result.steps.length).toBe(2);
    expect(result.reason).toContain("borderline completion confidence");
    expect(result.steps[1]?.done).toBe(true);
    // Two iterations = 6 decide calls; the third turn set is NEVER consumed.
    expect(model.calls.length).toBe(6);
  });

  it("Task 10F STEP 2: identical repeat below the acceptance floor fails fast (circuitBroken)", async () => {
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_LOW_TURN,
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
    expect(result.circuitBroken).toBe(true);
    expect(result.steps.length).toBe(2);
    expect(result.reason).toContain("stale iteration circuit breaker");
    expect(model.calls.length).toBe(6);
  });

  it("Task 10F STEP 2: per-call probability jitter cannot defeat the repeat breaker", async () => {
    // THE live Round 2 regression: every step re-decided the SAME structure
    // but the raw `{ probability }` answers varied slightly per call, so the
    // old raw-answer hash never matched and 8 steps ran. The canonical
    // fingerprint excludes raw answers — jitter-free structural repeats break.
    const jitteredPass1 = (seed: number): MockDecisionTurn => ({
      ...PASS1_TURN,
      layout__has_header: { type: "boolean", probability: 0.9 - seed * 0.13 },
    });
    const model = createMockDecisionModel([
      jitteredPass1(0),
      PASS2_TURN,
      GOAL_LOW_TURN,
      jitteredPass1(1),
      PASS2_TURN,
      GOAL_LOW_TURN,
      jitteredPass1(2),
      PASS2_TURN,
      GOAL_LOW_TURN,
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
    expect(result.circuitBroken).toBe(true);
    expect(result.steps.length).toBe(2);
    expect(model.calls.length).toBe(6);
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

  it("Task 10E STEP 4c: aggregates per-stage timings onto every outcome", async () => {
    const model = createMockDecisionModel([PASS1_TURN, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      callbacks: {
        compile: async () => ({
          ok: true,
          files: ["src/app/page.tsx"],
          timings: {
            shadcnMs: 12,
            emitMs: 3,
            flushMs: 4,
            oxfmtMs: 5,
            pnpmInstallMs: 7,
          },
        }),
        verifyLint: async () => ({ ok: true, output: "" }),
        verifyTypecheck: async () => ({ ok: true, output: "" }),
      },
    });
    expect(result.done).toBe(true);
    expect(result.timings.totalMs).toBeGreaterThanOrEqual(0);
    // Compiler-internals flow through, decision-call latencies come from the
    // real call telemetry, and no-extract runs omit the key entirely.
    expect(result.timings.shadcnMs).toBeGreaterThanOrEqual(12);
    expect(result.timings.emitMs).toBeGreaterThanOrEqual(3);
    expect(result.timings.oxfmtMs).toBe(5);
    expect(result.timings.pnpmInstallMs).toBe(7);
    expect(result.timings.decisionPass1Ms).toBeGreaterThanOrEqual(0);
    expect(result.timings.decisionCompleteMs).toBeGreaterThanOrEqual(0);
    expect("extractMs" in result.timings).toBe(false);
    // Per-step timings ride the telemetry entries too.
    expect(result.steps[0]?.timings?.compileMs).toBeGreaterThanOrEqual(0);
    expect(result.steps[0]?.timings?.shadcnMs).toBe(12);
    expect(result.steps[0]?.timings?.pnpmInstallMs).toBe(7);
  });

  it("Task 10E STEP 2: step 1 compile failure → step 2 retry succeeds (loop-level repair path)", async () => {
    // The dogfood bug: a multi-step run threw MISSING_REQUIRED_FLAGS on the
    // SECOND compile because the first step's own output counted as
    // user-owned. The loop contract: compile receives the step number and is
    // invoked again cleanly — the user-owned plumbing itself is covered by
    // the compiler's loop-ownership tests.
    const model = createMockDecisionModel([
      PASS1_TURN,
      PASS2_TURN,
      GOAL_UNMET_TURN,
      PASS1_TURN,
      PASS2_TURN,
      GOAL_MET_TURN,
    ]);
    const compileSteps: number[] = [];
    const result = await runDecisionBuildLoop({
      prompt: "a compact todo tracker",
      spec: SPEC,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      callbacks: {
        compile: async (_tree, step) => {
          compileSteps.push(step);
          // Step 0 "conflicts" with itself; the retry (step 1) succeeds.
          return {
            ok: step >= 1,
            files: ["src/app/page.tsx", "src/components/todo-workspace.tsx"],
          };
        },
        verifyLint: async () => ({ ok: true, output: "" }),
        verifyTypecheck: async () => ({ ok: true, output: "" }),
      },
    });
    expect(result.done).toBe(true);
    expect(compileSteps).toEqual([0, 1]);
    expect(result.steps.length).toBe(2);
    expect(result.steps[0]?.done).toBe(false);
    expect(result.steps[1]?.done).toBe(true);
  });
});

// ── Task 10G STEP 1b — mid-loop on-demand Flash enrichment wiring ──────────

/** Pass 1 with filter tabs + priority badges DECIDED (both features ON). */
const PASS1_TURN_FEATURES_ON: MockDecisionTurn = {
  layout__root_shell: { type: "choice", choice: "centered_card" },
  layout__outer_surface: { type: "choice", choice: "card" },
  layout__max_width: { type: "choice", choice: "lg" },
  layout__has_header: { type: "boolean", probability: 0.95 },
  layout__has_input_form: { type: "boolean", probability: 0.9 },
  layout__has_filter_tabs: { type: "boolean", probability: 0.95 },
  layout__has_stats_bar: { type: "boolean", probability: 0.1 },
  layout__primary_display: { type: "choice", choice: "checklist" },
  list__has_priority_badges: { type: "boolean", probability: 0.986 },
};

/** A spec that carries an enum field but NO filterLabels. */
const SPEC_ENUM_ONLY = FreeformUiSpecSchema.parse({
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [{ name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] }],
});

/** A spec that already provides BOTH enrichment targets (no Flash call). */
const SPEC_FULL = FreeformUiSpecSchema.parse({
  appTitle: "Invoice Desk",
  entityName: "invoice",
  heading: "Invoices",
  inputPlaceholder: "Add an invoice",
  submitLabel: "Add",
  emptyStateText: "No invoices yet.",
  fields: [{ name: "status", label: "Status", kind: "enum", enumValues: ["draft", "paid"] }],
  filterLabels: ["All", "Unpaid", "Paid"],
});

/** A bare spec: no custom fields, no filter labels — BOTH enrichments needed. */
const SPEC_NO_FIELDS = FreeformUiSpecSchema.parse({
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [],
});

/** Instant backoff for the 503 storms (no real sleeping in tests). */
const INSTANT_SLEEP = async (): Promise<void> => undefined;

function okGatesWithTree(): ReturnType<typeof okGates> {
  return okGates();
}

describe("runDecisionBuildLoop — mid-loop Flash enrichment (Task 10G STEP 1b)", () => {
  it("asks Flash for the missing filter labels and the tree carries them", async () => {
    let fetchCount = 0;
    const fetchFn = (async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: JSON.stringify({ f0: ["All", "Unpaid", "Paid"] }) }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 26, totalTokenCount: 44 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key", fetchFn });
    const model = createMockDecisionModel([PASS1_TURN_FEATURES_ON, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "an invoice tracker with unpaid/paid filters",
      spec: SPEC_ENUM_ONLY,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      extractModel: registry.extractModel,
      extractModelId: registry.extractModelId,
      callbacks: okGatesWithTree(),
    });
    expect(result.done).toBe(true);
    // EXACTLY one enrichment Flash call (filter labels only — the spec has an enum).
    expect(fetchCount).toBe(1);
    expect(result.tree?.filterLabels).toEqual(["All", "Unpaid", "Paid"]);
    expect(result.steps[0]?.enriched).toBe(true);
    expect(result.enrichTelemetry).toMatchObject({ modelId: "gemini-3.5-flash-lite" });
    expect(result.timings.enrichMs).toBeGreaterThan(0);
  });

  it("makes ZERO extra Flash calls when --spec already provides the labels", async () => {
    let fetchCount = 0;
    const fetchFn = (async () => {
      fetchCount += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key", fetchFn });
    const model = createMockDecisionModel([PASS1_TURN_FEATURES_ON, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "an invoice tracker with unpaid/paid filters",
      spec: SPEC_FULL,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      extractModel: registry.extractModel,
      extractModelId: registry.extractModelId,
      callbacks: okGatesWithTree(),
    });
    expect(result.done).toBe(true);
    expect(fetchCount).toBe(0);
    expect(result.steps[0]?.enriched).toBeUndefined();
    expect(result.tree?.filterLabels).toEqual(["All", "Unpaid", "Paid"]);
  });

  it("enriches a missing enum badge field contextually (no extraction-provided enum)", async () => {
    let fetchCount = 0;
    const fetchFn = (async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      f0: ["All", "Unpaid", "Paid"],
                      f1: JSON.stringify({
                        name: "status",
                        label: "Status",
                        kind: "enum",
                        enumValues: ["draft", "sent", "paid"],
                      }),
                    }),
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 26, totalTokenCount: 44 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key", fetchFn });
    const model = createMockDecisionModel([PASS1_TURN_FEATURES_ON, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "an invoice tracker",
      spec: SPEC_NO_FIELDS,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      extractModel: registry.extractModel,
      extractModelId: registry.extractModelId,
      sleep: INSTANT_SLEEP,
      callbacks: okGatesWithTree(),
    });
    expect(result.done).toBe(true);
    expect(fetchCount).toBe(1);
    expect(result.tree?.fields.map((field) => field.name)).toEqual(["status"]);
    expect(result.tree?.fields[0]).toMatchObject({
      kind: "enum",
      enumValues: ["draft", "sent", "paid"],
    });
    // Both missing needs were filled by the single enrichment call.
    expect(result.tree?.filterLabels).toEqual(["All", "Unpaid", "Paid"]);
    // The decided badges now have a real enum field to render.
    expect(result.tree?.requiredShadcnComponents).toContain("badge");
  });

  it("falls back cleanly when Flash dies: default synthesis still covers the badges", async () => {
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 503, message: "high demand", status: "UNAVAILABLE" },
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key", fetchFn });
    const model = createMockDecisionModel([PASS1_TURN_FEATURES_ON, PASS2_TURN, GOAL_MET_TURN]);
    const result = await runDecisionBuildLoop({
      prompt: "a todo tracker",
      spec: SPEC_NO_FIELDS,
      options: [],
      decisionModel: model,
      decisionModelId: "gemini-decision-2",
      extractModel: registry.extractModel,
      extractModelId: registry.extractModelId,
      sleep: INSTANT_SLEEP,
      callbacks: okGatesWithTree(),
    });
    expect(result.done).toBe(true);
    // Enrichment omitted → deterministic priority synthesis kicks in.
    expect(result.tree?.fields.map((field) => field.name)).toEqual(["priority"]);
    expect(result.tree?.requiredShadcnComponents).toContain("badge");
  });
});
