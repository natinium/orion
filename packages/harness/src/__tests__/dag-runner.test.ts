import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrionBlackboard } from "../orchestrator/blackboard";
import { runOrchestratedBuild, type OrchestratorHooks } from "../orchestrator/dag-runner";
import { WorkerRegistry } from "../orchestrator/worker-registry";

/**
 * Deterministic, fully offline DAG-runner tests. The decision model is a
 * config-driven fake `DecisionModelV4` answering through the REAL batcher +
 * selector path (so coalescing, thresholds, and the confidence gate are all
 * exercised); every outside-world hook is a fake.
 */

/** Worker-question answer config: hyphenated keys per the Google contract. */
type BusConfig = Readonly<Record<string, { answer: unknown; confidence: number }>>;

/**
 * Builds a fake `DecisionModelV4` whose doDecide answers EVERY question of
 * the current call from `config` (worker_* → boolean probability,
 * shadcn__* → choice), attaching calibrated confidence via the Google
 * providerMetadata contract the batcher reads.
 */
function fakeDecisionModel(
  config: BusConfig,
): import("@orionstack/ai").DecisionBatcherOptions["model"] {
  return {
    specificationVersion: "v4",
    provider: "google",
    modelId: "gemini-decision-2",
    supportedQuestionTypes: ["choice", "score", "boolean"],
    doDecide: async (options) => {
      const questions = options.questions as Record<string, { type?: string }>;
      const answers: Record<string, unknown> = {};
      const confidence: Record<string, number> = {};
      for (const [key, question] of Object.entries(questions)) {
        const configured = config[key] ?? {
          answer: (() => {
            if (question.type !== "choice") return { probability: 0, type: "boolean" };
            const criteria = (question as { criteria?: Record<string, string> }).criteria;
            const firstOption =
              criteria !== undefined && typeof criteria === "object"
                ? (Object.keys(criteria)[0] ?? "other")
                : "other";
            return { choice: firstOption, type: "choice" };
          })(),
          confidence: 0,
        };
        answers[key] = configured.answer;
        confidence[key] = configured.confidence;
      }
      return {
        answers,
        warnings: [],
        usage: { inputTokens: 100, outputTokens: 0 },
        providerMetadata: { google: { confidence } },
      } as unknown as ReturnType<
        NonNullable<import("@orionstack/ai").DecisionBatcherOptions["model"]>["doDecide"]
      >;
    },
  };
}

const UI_CONFIG: BusConfig = {
  "worker_style-theme": { answer: { probability: 0.98, type: "boolean" }, confidence: 0.98 },
  "worker_ui-tree": { answer: { probability: 0.96, type: "boolean" }, confidence: 0.96 },
  "worker_config-tuning": { answer: { probability: 0.1, type: "boolean" }, confidence: 0.1 },
  "worker_quality-tooling": { answer: { probability: 0.9, type: "boolean" }, confidence: 0.9 },
  "worker_dependency-guard": { answer: { probability: 0.85, type: "boolean" }, confidence: 0.85 },
  worker_testing: { answer: { probability: 0.9, type: "boolean" }, confidence: 0.9 },
  "worker_dev-server": { answer: { probability: 0.05, type: "boolean" }, confidence: 0.05 },
  worker_docs: { answer: { probability: 0.3, type: "boolean" }, confidence: 0.3 },
  "worker_project-scaffold": { answer: { probability: 0.1, type: "boolean" }, confidence: 0.1 },
  shadcn__style: { answer: { choice: "vega", type: "choice" }, confidence: 0.9 },
  shadcn__base: { answer: { choice: "radix", type: "choice" }, confidence: 0.9 },
  shadcn__theme: { answer: { choice: "mauve", type: "choice" }, confidence: 0.09 },
  shadcn__font: { answer: { choice: "space-grotesk", type: "choice" }, confidence: 0.8 },
};

const BACKEND_CONFIG: BusConfig = {
  tailwind__mode: { answer: { choice: "light", type: "choice" }, confidence: 0.8 },
  "worker_style-theme": { answer: { probability: 0.03, type: "boolean" }, confidence: 0.03 },
  "worker_ui-tree": { answer: { probability: 0.05, type: "boolean" }, confidence: 0.05 },
  "worker_config-tuning": { answer: { probability: 0.93, type: "boolean" }, confidence: 0.93 },
  "worker_quality-tooling": { answer: { probability: 0.9, type: "boolean" }, confidence: 0.9 },
  "worker_dependency-guard": { answer: { probability: 0.87, type: "boolean" }, confidence: 0.87 },
  worker_testing: { answer: { probability: 0.89, type: "boolean" }, confidence: 0.89 },
  "worker_dev-server": { answer: { probability: 0.04, type: "boolean" }, confidence: 0.04 },
  worker_docs: { answer: { probability: 0.2, type: "boolean" }, confidence: 0.2 },
  "worker_project-scaffold": { answer: { probability: 0.02, type: "boolean" }, confidence: 0.02 },
};

/** Seeds an initialized project (so scaffold/docs/testing specialists skip). */
function seedProject(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-dag-"));
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", dependencies: { react: "19.3.1" }, devDependencies: { vitest: "5.1.2" } }, null, 2)}\n`,
  );
  writeFileSync(join(root, "tsconfig.json"), "{}\n");
  writeFileSync(join(root, ".oxlintrc.json"), "{}\n");
  writeFileSync(join(root, "vitest.config.ts"), "export default {};\n");
  writeFileSync(join(root, "components.json"), "{}\n");
  writeFileSync(join(root, "CLAUDE.md"), "docs\n");
  return root;
}

function hooks(overrides: Partial<OrchestratorHooks> = {}): OrchestratorHooks {
  return {
    recipeOptionsResolver: async () => ({}),
    builtinDir: "/nonexistent/builtin-recipes",
    ...overrides,
  };
}

describe("DAG runner (4-stage race-free orchestration)", () => {
  it("NON-UI backend prompt: Wave 0 SKIPS style-theme and ui-tree", async () => {
    const root = seedProject();
    try {
      const result = await runOrchestratedBuild({
        projectRoot: root,
        richContext: {
          prompt: "tune the compiler config and audit dependencies for my backend service",
        },
        model: fakeDecisionModel(BACKEND_CONFIG),
        modelId: "gemini-decision-2",
        hooks: hooks({
          buildUi: async () => {
            throw new Error("ui-tree must NOT run for a non-UI prompt");
          },
        }),
        verify: { lint: false, typecheck: false, formatCheck: false },
      });
      expect(result.workers.selected).toEqual([
        "config-tuning",
        "quality-tooling",
        "dependency-guard",
        "testing",
      ]);
      expect(result.workers.skipped).toContain("style-theme");
      expect(result.workers.skipped).toContain("ui-tree");
      // The UI build engine was never invoked (no broken JSX on disk).
      expect(result.proposals.find((proposal) => proposal.workerId === "ui-tree")).toBeUndefined();
      expect(result.batcher.totalQuestions).toBeGreaterThanOrEqual(9);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("UI todo prompt: activates style-theme + ui-tree + testing, applies the confidence gate, and converges", async () => {
    const root = seedProject();
    try {
      const builtFiles: string[] = [];
      const result = await runOrchestratedBuild({
        projectRoot: root,
        richContext: { prompt: "build a dark minimal todo app with priority badges" },
        model: fakeDecisionModel(UI_CONFIG),
        modelId: "gemini-decision-2",
        hooks: hooks({
          buildUi: async (ctx) => {
            // The UI engine receives the orchestrator's coalesced bus.
            const engineProbe = await ctx.decisionBus.ask({
              key: "ui__engine_probe",
              kind: "boolean",
              instructions: "Engine probe question?",
            });
            expect(engineProbe.confidence).toBeGreaterThanOrEqual(0);
            builtFiles.push("src/components/todo-workspace.tsx");
            return { ok: true, files: [...builtFiles], done: true };
          },
        }),
        verify: { lint: false, typecheck: false, formatCheck: false },
      });
      // Wave 0 activated the UI specialists.
      expect(result.workers.selected).toContain("style-theme");
      expect(result.workers.selected).toContain("ui-tree");
      expect(result.workers.selected).toContain("testing");
      // Confidence gate: mauve came back at 0.09 (< 0.35) → defaulted to neutral.
      const axes = result.boardFacts["style-theme"]?.["decidedStyleAxes"] as {
        style: { value: string; defaulted: boolean };
        theme: { value: string; defaulted: boolean };
        font: { value: string; defaulted: boolean };
      };
      expect(axes.theme.value).toBe("neutral");
      expect(axes.theme.defaulted).toBe(true);
      // Confident picks pass through.
      expect(axes.style.value).toBe("vega");
      expect(axes.style.defaulted).toBe(false);
      expect(axes.font.value).toBe("space-grotesk");
      // The UI engine ran and its files are recorded.
      expect(builtFiles).toContain("src/components/todo-workspace.tsx");
      // Batcher stats: Wave 0 + style axes + engine probe coalesced hard.
      expect(result.batcher.totalQuestions).toBeGreaterThanOrEqual(13);
      expect(result.batcher.coalescedSavingsRatio).toBeGreaterThan(0.5);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("verify-gate failure marks done:false and the failed check carries diagnostics", async () => {
    const root = seedProject();
    try {
      // A deliberately FAILING test file → the vitest gate must fail (the
      // --passWithNoTests flag only spares EMPTY suites, not red tests).
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(
        join(root, "src", "broken.test.ts"),
        `import { describe, expect, it } from "vitest";\n\ndescribe("broken", () => {\n  it("fails on purpose", () => {\n    expect(1).toBe(2);\n  });\n});\n`,
      );
      const result = await runOrchestratedBuild({
        projectRoot: root,
        richContext: { prompt: "audit deps" },
        model: fakeDecisionModel(BACKEND_CONFIG),
        modelId: "gemini-decision-2",
        hooks: hooks(),
        verify: {
          lint: false,
          typecheck: false,
          formatCheck: false,
          tests: true,
        },
      });
      expect(result.verification.ok).toBe(false);
      expect(result.done).toBe(false);
      const vitestCheck = result.verification.checks.find((check) => check.id === "vitest");
      expect(vitestCheck?.ok).toBe(false);
      expect(vitestCheck?.status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("concurrent proposals touching package.json serialize safely through the lock manager", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-dag-write-"));
    try {
      writeFileSync(join(root, "package.json"), "{}\n");
      const board = new OrionBlackboard();
      const { withResourceLocks } = await import("../orchestrator/resource-lock");
      const write = (key: string, value: string): Promise<void> =>
        withResourceLocks(["package.json"], () => {
          const current = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<
            string,
            string
          >;
          current[key] = value;
          writeFileSync(join(root, "package.json"), `${JSON.stringify(current, null, 2)}\n`);
          board.markCommitted("package.json");
          return Promise.resolve();
        });
      await Promise.all([write("one", "1"), write("two", "2")]);
      const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<
        string,
        string
      >;
      expect(manifest.one).toBe("1");
      expect(manifest.two).toBe("2");
      expect(board.snapshot().committedFiles).toContain("package.json");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the registry keeps core workers first and supports custom registration", () => {
    const registry = new WorkerRegistry();
    expect(registry.byTier("core").map((spec) => spec.id)).toEqual([
      "env-preflight",
      "workflow-coordinator",
      "tool-setup",
      "verify-gate",
    ]);
    expect(registry.byTier("specialist").length).toBe(9);
    registry.register({
      id: "custom-community-worker",
      tier: "specialist",
      phase: "ops",
      description: "Should a community integration run?",
      run: async () => undefined,
    });
    expect(registry.get("custom-community-worker")?.tier).toBe("specialist");
    expect(registry.byTier("specialist").length).toBe(10);
  });

  it("specialist proposals gate recipe calls on real project state", async () => {
    const root = seedProject();
    try {
      // quality-tooling proposes NOTHING because .oxlintrc.json already
      // exists; testing proposes NOTHING because vitest.config.ts exists.
      const result = await runOrchestratedBuild({
        projectRoot: root,
        richContext: { prompt: "audit the project tooling and deps" },
        model: fakeDecisionModel(BACKEND_CONFIG),
        modelId: "gemini-decision-2",
        hooks: hooks(),
        verify: { lint: false, typecheck: false, formatCheck: false },
      });
      const recipeCalls = result.proposals.flatMap((proposal) => proposal.recipeCalls);
      expect(recipeCalls).toEqual([]);
      // dependency-guard recorded its audit.
      expect(result.boardFacts["dependency-guard"]?.["audited"]).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("env-preflight records the environment facts onto the blackboard", async () => {
    const root = seedProject();
    try {
      const result = await runOrchestratedBuild({
        projectRoot: root,
        richContext: { prompt: "x" },
        model: fakeDecisionModel(BACKEND_CONFIG),
        modelId: "gemini-decision-2",
        hooks: hooks(),
        verify: { lint: false, typecheck: false, formatCheck: false },
      });
      const facts = result.boardFacts["env-preflight"];
      expect(facts?.["nodeOk"]).toBe(true);
      expect(facts?.["hasPackageJson"]).toBe(true);
      expect(facts?.["hasTsConfig"]).toBe(true);
      expect(typeof facts?.["port3000Free"]).toBe("boolean");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("the blackboard snapshot is immutable for workers", async () => {
    const board = new OrionBlackboard();
    board.recordFacts("w", { key: "value" });
    const snapshot = board.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.facts)).toBe(true);
    expect(Object.isFrozen(snapshot.facts["w"])).toBe(true);
    board.recordFacts("w", { key: "changed" });
    // The worker's earlier snapshot is untouched.
    expect(snapshot.facts["w"]?.["key"]).toBe("value");
    expect(board.readFact<string>("key")).toBe("changed");
  });
});
