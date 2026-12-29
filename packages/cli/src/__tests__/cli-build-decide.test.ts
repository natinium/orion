import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import { detectAgentContext } from "@orionstack/core";
import { envelope, makeIo } from "./helpers";
import { runBuild } from "../commands/build";
import { runDecide } from "../commands/decide";
import type { CommandContext } from "../command-context";

/**
 * `orion build` + `orion decide`: unkeyed runs fail loudly (exit 2,
 * MISSING_API_KEY, zero offline guessing); keyed runs with an injected mock
 * decision model + offline shadcn fetch stay fully deterministic —
 * `--spec --dry-run` verifies the loop → compiler wiring end to end without
 * touching disk.
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-cli-build-"));
  roots.push(dir);
  return dir;
}

/** Minimal base canvas: components.json + package.json + globals.css + layout. */
function writeCanvas(dir: string): void {
  mkdirSync(join(dir, "src", "app"), { recursive: true });
  writeFileSync(
    join(dir, "components.json"),
    `${JSON.stringify({
      style: "new-york",
      aliases: { components: "@/components", ui: "@/components/ui", utils: "@/lib/utils" },
      tailwind: { baseColor: "neutral" },
    })}\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({
      name: "canvas",
      version: "0.0.0",
      private: true,
      dependencies: { cn: "1.0.0", "radix-ui": "1.0.0", zod: "4.6.7" },
    })}\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "app", "globals.css"),
    ":root {\n  --radius: 0.625rem;\n}\n\n.dark {\n  --radius: 0.625rem;\n}\n",
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "app", "layout.tsx"),
    'export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n',
    "utf8",
  );
}

function commandFor(dir: string): { command: CommandContext; io: ReturnType<typeof makeIo> } {
  const io = makeIo({}, false);
  return {
    command: {
      ctx: detectAgentContext(io.env, io.isTTY),
      cwd: dir,
      io,
      prompts: { get: async () => undefined as never },
    },
    io,
  };
}

/** Offline shadcn registry fetch fixture (serves every needed component). */
function fixtureFetch(): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0]) => {
    const name = String(url).split("/").at(-1)?.replace(".json", "") ?? "";
    const content = `import { cn } from "@/lib/utils";\n\nexport function ${name}() {\n  return null;\n}\n`;
    return new Response(
      JSON.stringify({
        name,
        type: "registry:ui",
        dependencies: [],
        files: [{ path: `registry/new-york-v4/ui/${name}.tsx`, type: "registry:ui", content }],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
}

/**
 * Answers EVERY question deterministically by type (choice → first criteria
 * label, boolean → 0.9, score → 0) so the mock tracks any narrowed set.
 */
function dynamicMockModel(goalProbability: number): Experimental_DecisionModelV4 {
  return {
    provider: "orion.testing",
    modelId: "orion-decision-mock",
    specificationVersion: "v4",
    supportedQuestionTypes: ["choice", "score", "boolean"],
    doDecide: async (callOptions: {
      questions: Readonly<Record<string, { type: string; criteria: unknown }>>;
    }) => {
      const answers: Record<string, unknown> = {};
      for (const [id, question] of Object.entries(callOptions.questions)) {
        if (id === "is_goal_complete") {
          answers[id] = { type: "boolean", probability: goalProbability };
        } else if (question.type === "choice") {
          const first = Object.keys(question.criteria as Record<string, unknown>)[0] ?? "other";
          answers[id] = { type: "choice", choice: first };
        } else if (question.type === "score") {
          answers[id] = { type: "score", score: 0 };
        } else {
          answers[id] = { type: "boolean", probability: 0.9 };
        }
      }
      return { answers, warnings: [] } as never;
    },
  } as unknown as Experimental_DecisionModelV4;
}

const SCRUB_KEYS = ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"] as const;

function scrubEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of SCRUB_KEYS) {
    env[key] = "";
  }
  return env;
}

const SPEC = {
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [{ name: "title", label: "Title", kind: "text" }],
};

describe("orion build — unkeyed guard", () => {
  it("exits 2 with MISSING_API_KEY and never compiles anything", async () => {
    const dir = scratch();
    writeCanvas(dir);
    const { command, io } = commandFor(dir);
    // runBuild throws; the runCli dispatcher converts it to the exit-2 envelope.
    await expect(
      runBuild("a compact todo tracker", { json: true }, command, {
        env: scrubEnv(),
        credentialsPath: join(dir, "nope", "credentials.json"),
      }),
    ).rejects.toMatchObject({
      code: "MISSING_API_KEY",
      exitCode: 2,
      fixCommand: "orion key set google",
    });
    expect(io.out()).toBe("");
    // Zero files touched: the canvas is pristine.
    expect(existsSync(join(dir, "src", "components"))).toBe(false);
  });
});

/** Task 11B test helper: fake orchestrator that ONLY runs hooks.buildUi. */
function fakeOrchestrator(): unknown {
  return async (options: {
    richContext?: unknown;
    hooks: {
      buildUi?: (ctx: unknown) => Promise<{ ok: boolean; files: readonly string[]; done: boolean }>;
    };
  }) => {
    const built =
      options.hooks.buildUi === undefined
        ? undefined
        : await options.hooks.buildUi({
            richContext: options.richContext ?? { prompt: "test" },
          });
    return {
      ok: built?.ok ?? true,
      done: built?.done ?? true,
      workers: { core: [], selected: [], skipped: [], scores: {} },
      batcher: {
        totalQuestions: 0,
        apiCallsExecuted: 0,
        shards: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalLatencyMs: 0,
        estimatedCostUsd: 0,
        coalescedSavingsRatio: 0,
      },
      proposals: [],
      committedRecipes: [],
      files: built?.files ?? [],
      verification: { ok: true, checks: [], totalMs: 0 },
      log: [],
      boardFacts: {},
    };
  };
}

describe("orion build — --spec --dry-run with injected loop", () => {
  it("runs the 2-pass loop, plans the compile, and touches zero files on dry-run", async () => {
    const dir = scratch();
    writeCanvas(dir);
    const { command, io } = commandFor(dir);
    const code = await runBuild(
      "a compact todo tracker",
      { json: true, spec: JSON.stringify(SPEC), dryRun: true, overwrite: true, maxSteps: 1 },
      command,
      {
        env: { ...scrubEnv(), GEMINI_API_KEY: "test-only-key" },
        credentialsPath: join(dir, "orion", "credentials.json"),
        fetchFn: fixtureFetch(),
        runGate: (_cwd, gate) => ({ ok: true, output: `${gate} ok` }),
        runLoop: (async (options: unknown) => {
          const loopOptions = options as Parameters<
            typeof import("@orionstack/ai").runAttributeBuildLoop
          >[0];
          const { runAttributeBuildLoop } = await import("@orionstack/ai");
          const { narrowShadcnCatalog } = await import("@orionstack/adapters");
          return runAttributeBuildLoop({
            ...loopOptions,
            catalogCandidates: narrowShadcnCatalog({ prompt: loopOptions.prompt }),
            decisionModel: dynamicMockModel(0.99),
          });
        }) as never,
        runOrchestrator: fakeOrchestrator() as never,
      },
    );
    expect(code).toBe(0);
    const parsed = envelope<{
      done: boolean;
      files: string[];
      reason: string;
      steps: { mode: string; batcher: { totalQuestions: number; apiCallsExecuted: number } }[];
    }>(io);
    expect(parsed.command).toBe("build");
    expect(parsed.data.done).toBe(true);
    expect(parsed.data.steps.length).toBe(1);
    // Task 11C: the batcher telemetry replaced the pass1/pass2 split.
    expect(parsed.data.steps[0]?.batcher.totalQuestions).toBeGreaterThan(0);
    // Dry-run: planned writes recorded, zero real files created.
    expect(parsed.data.files.length).toBeGreaterThan(0);
    expect(existsSync(join(dir, "src", "components", "todo-workspace.tsx"))).toBe(false);
    // The planned page.tsx write stayed a plan (dry-run touches zero files).
    expect(parsed.data.files).toContain("src/app/page.tsx");
  }, 60_000);
});

describe("orion build — progressive live HMR waves (Task 10G STEP 4)", () => {
  /** Seeds the pristine scaffold record for the writeCanvas files. */
  function seedPristineRecord(dir: string): void {
    const { createHash } = require("node:crypto") as typeof import("node:crypto");
    const hash = (relPath: string): string =>
      createHash("sha256")
        .update(readFileSync(join(dir, relPath), "utf8"))
        .digest("hex");
    mkdirSync(join(dir, ".orion"), { recursive: true });
    writeFileSync(
      join(dir, ".orion", "scaffold.json"),
      `${JSON.stringify(
        {
          packageManager: "pnpm",
          source: "defaults",
          pristineHashes: {
            "src/app/globals.css": hash("src/app/globals.css"),
            "src/app/layout.tsx": hash("src/app/layout.tsx"),
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  it("flushes the 4 progressive HMR waves and logs them on stderr", async () => {
    const dir = scratch();
    writeCanvas(dir);
    seedPristineRecord(dir);
    const { command, io } = commandFor(dir);
    const code = await runBuild(
      "a compact todo tracker",
      {
        json: true,
        spec: JSON.stringify(SPEC),
        progressive: true,
        noInstall: true,
        maxSteps: 1,
      },
      command,
      {
        env: { ...scrubEnv(), GEMINI_API_KEY: "test-only-key" },
        credentialsPath: join(dir, "orion", "credentials.json"),
        fetchFn: fixtureFetch(),
        runGate: (_cwd, gate) => ({ ok: true, output: `${gate} ok` }),
        runLoop: (async (options: unknown) => {
          const loopOptions = options as Parameters<
            typeof import("@orionstack/ai").runAttributeBuildLoop
          >[0];
          const { runAttributeBuildLoop } = await import("@orionstack/ai");
          const { narrowShadcnCatalog } = await import("@orionstack/adapters");
          return runAttributeBuildLoop({
            ...loopOptions,
            catalogCandidates: narrowShadcnCatalog({ prompt: loopOptions.prompt }),
            decisionModel: dynamicMockModel(0.99),
          });
        }) as never,
        runOrchestrator: fakeOrchestrator() as never,
      },
    );
    expect(code).toBe(0);
    // The 4 canonical waves fired, in order, on the real compiler.
    const err = io.err();
    for (const wave of [
      "HMR Wave 1/4: theme & shell",
      "HMR Wave 2/4: input form",
      "HMR Wave 3/4: display list & badges",
      "HMR Wave 4/4: filter tabs & stats",
    ]) {
      expect(err).toContain(wave);
    }
    // The app actually assembled on disk.
    expect(existsSync(join(dir, "src", "components", "todo-workspace.tsx"))).toBe(true);
  }, 60_000);

  it("--no-progressive keeps the single atomic flush (zero wave lines)", async () => {
    const dir = scratch();
    writeCanvas(dir);
    seedPristineRecord(dir);
    const { command, io } = commandFor(dir);
    const code = await runBuild(
      "a compact todo tracker",
      {
        json: true,
        spec: JSON.stringify(SPEC),
        progressive: false,
        noInstall: true,
        maxSteps: 1,
      },
      command,
      {
        env: { ...scrubEnv(), GEMINI_API_KEY: "test-only-key" },
        credentialsPath: join(dir, "orion", "credentials.json"),
        fetchFn: fixtureFetch(),
        runGate: (_cwd, gate) => ({ ok: true, output: `${gate} ok` }),
        runLoop: (async (options: unknown) => {
          const loopOptions = options as Parameters<
            typeof import("@orionstack/ai").runAttributeBuildLoop
          >[0];
          const { runAttributeBuildLoop } = await import("@orionstack/ai");
          const { narrowShadcnCatalog } = await import("@orionstack/adapters");
          return runAttributeBuildLoop({
            ...loopOptions,
            catalogCandidates: narrowShadcnCatalog({ prompt: loopOptions.prompt }),
            decisionModel: dynamicMockModel(0.99),
          });
        }) as never,
        runOrchestrator: fakeOrchestrator() as never,
      },
    );
    expect(code).toBe(0);
    expect(io.err()).not.toContain("HMR Wave");
    expect(existsSync(join(dir, "src", "components", "todo-workspace.tsx"))).toBe(true);
  }, 60_000);
});

describe("orion decide", () => {
  it("exits 2 with MISSING_API_KEY when unkeyed", async () => {
    const dir = scratch();
    writeCanvas(dir);
    const { command, io } = commandFor(dir);
    await expect(
      runDecide("a compact dark dashboard", { json: true }, command, {
        env: scrubEnv(),
        credentialsPath: join(dir, "nope", "credentials.json"),
      }),
    ).rejects.toMatchObject({ code: "MISSING_API_KEY", exitCode: 2 });
    expect(io.out()).toBe("");
  });

  it("answers a real narrowed single pass with the injected mock model", async () => {
    const dir = scratch();
    writeCanvas(dir);
    const { command, io } = commandFor(dir);
    const model = dynamicMockModel(0.9);
    const code = await runDecide("a compact dark dashboard", { json: true }, command, {
      env: { ...scrubEnv(), GEMINI_API_KEY: "test-only-key" },
      credentialsPath: join(dir, "orion", "credentials.json"),
      createRegistry: (() => ({
        decisionModel: model,
        extractModel: model as never,
        decisionModelId: "gemini-decision-2",
        extractModelId: "gemini-2.5-flash",
        registry: {} as never,
      })) as never,
    });
    expect(code).toBe(0);
    const parsed = envelope<{
      answers: Record<string, string | number>;
      narrowedCount: number;
      telemetry: { latencyMs: number; questionCount: number };
    }>(io);
    expect(parsed.command).toBe("decide");
    expect(parsed.data.narrowedCount).toBeGreaterThan(0);
    expect(Object.keys(parsed.data.answers).length).toBe(parsed.data.narrowedCount);
    expect(parsed.data.telemetry.questionCount).toBe(parsed.data.narrowedCount);
  });
});
