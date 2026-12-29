import { describe, expect, it } from "vitest";
import type { WorkerDecisionAnswer, WorkerDecisionQuestion, WorkerSpec } from "@orionstack/core";
import { selectSpecialistWorkers } from "../decide/worker-selector";

/** Deterministic fake bus returning configured answers + confidences. */
function fakeBus(config: Readonly<Record<string, { answer: unknown; confidence: number }>>): {
  ask: (question: WorkerDecisionQuestion) => Promise<WorkerDecisionAnswer>;
  readonly asked: WorkerDecisionQuestion[];
} {
  const asked: WorkerDecisionQuestion[] = [];
  return {
    asked,
    ask: async (question) => {
      asked.push(question);
      const configured = config[question.key] ?? { answer: { probability: 0 }, confidence: 0 };
      return {
        key: question.key,
        answer: configured.answer,
        confidence: configured.confidence,
      };
    },
  };
}

const SPECIALISTS: readonly WorkerSpec[] = [
  {
    id: "style-theme",
    tier: "specialist",
    phase: "design",
    description: "Should the request involve visual styling, theming, colors, or fonts?",
    run: async () => undefined,
  },
  {
    id: "ui-tree",
    tier: "specialist",
    phase: "build",
    description: "Should the request produce user-facing UI components or screens?",
    run: async () => undefined,
  },
  {
    id: "quality-tooling",
    tier: "specialist",
    phase: "tool_setup",
    description: "Should linting or formatting tooling be ensured for the project?",
    run: async () => undefined,
  },
  {
    id: "config-tuning",
    tier: "specialist",
    phase: "build",
    description: "Should build or compiler configuration be tuned?",
    run: async () => undefined,
  },
];

const CORE = ["env-preflight", "workflow-coordinator", "tool-setup", "verify-gate"];

describe("Wave 0 specialist selection", () => {
  it("activates UI specialists for a UI prompt and reports scores", async () => {
    const bus = fakeBus({
      "worker_style-theme": { answer: { probability: 0.986 }, confidence: 0.986 },
      "worker_ui-tree": { answer: { probability: 0.971 }, confidence: 0.971 },
      "worker_quality-tooling": { answer: { probability: 0.3 }, confidence: 0.3 },
      "worker_config-tuning": { answer: { probability: 0.1 }, confidence: 0.1 },
    });
    const result = await selectSpecialistWorkers({
      specs: [
        ...CORE.map((id) => ({
          id,
          tier: "core" as const,
          phase: "preflight" as const,
          description: `${id} core`,
          run: async () => undefined,
        })),
        ...SPECIALISTS,
      ],
      richContext: { prompt: "build a dark minimal todo app with priority badges" },
      decisionBus: bus,
    });
    expect(result.core).toEqual(CORE);
    expect(result.selected).toEqual(["style-theme", "ui-tree"]);
    expect(result.skipped).toEqual(["quality-tooling", "config-tuning"]);
    expect(result.scores["style-theme"]).toBeCloseTo(0.986);
    // ONE question per specialist — the bus receives exactly 4 asks.
    expect(bus.asked.length).toBe(4);
    // Descriptions ride verbatim as decision criteria.
    expect(bus.asked[0]?.instructions).toContain("visual styling");
    expect(bus.asked[0]?.instructions).toContain("dark minimal todo app");
  });

  it("SKIPS style-theme and ui-tree for a non-UI backend prompt", async () => {
    const bus = fakeBus({
      "worker_style-theme": { answer: { probability: 0.04 }, confidence: 0.04 },
      "worker_ui-tree": { answer: { probability: 0.07 }, confidence: 0.07 },
      "worker_quality-tooling": { answer: { probability: 0.91 }, confidence: 0.91 },
      "worker_config-tuning": { answer: { probability: 0.88 }, confidence: 0.88 },
    });
    const result = await selectSpecialistWorkers({
      specs: SPECIALISTS,
      richContext: { prompt: "tune the build config and add lint tooling to my backend service" },
      decisionBus: bus,
    });
    expect(result.selected).toEqual(["quality-tooling", "config-tuning"]);
    expect(result.skipped).toEqual(["style-theme", "ui-tree"]);
  });

  it("honors an explicit --workers override without any decision call", async () => {
    const bus = fakeBus({});
    const result = await selectSpecialistWorkers({
      specs: SPECIALISTS,
      richContext: { prompt: "anything" },
      decisionBus: bus,
      explicitWorkers: ["ui-tree"],
    });
    expect(result.selected).toEqual(["ui-tree"]);
    expect(result.skipped).toEqual(["style-theme", "quality-tooling", "config-tuning"]);
    expect(result.scores["ui-tree"]).toBe(1);
    expect(bus.asked.length).toBe(0);
  });

  it("rejects unknown --workers entries", async () => {
    const bus = fakeBus({});
    await expect(
      selectSpecialistWorkers({
        specs: SPECIALISTS,
        richContext: { prompt: "x" },
        decisionBus: bus,
        explicitWorkers: ["does-not-exist"],
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});
