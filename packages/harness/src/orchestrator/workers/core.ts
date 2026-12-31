import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { EXIT_CODES, OrionError, type WorkerSpec } from "@orionstack/core";
import { getGoogleKeyStatus } from "@orionstack/ai";
import {
  detectPackageManager,
  runPathToolAsync,
  runProjectToolAsync,
  type ToolRunResult,
} from "@orionstack/exec";
import { orderRecipes } from "@orionstack/recipes";
import { ORION_LINT_ARGS } from "@orionstack/security";
import { buildProjectGraph } from "@orionstack/graph";
import { probeHealthUrl } from "../../dev-server";
import type { OrionBlackboard } from "../blackboard";

/**
 * The 4 MANDATORY core workers (Task 11B STEP 3) — they run on EVERY
 * project: `env-preflight`, `workflow-coordinator`, `tool-setup`, and
 * `verify-gate`. Their helper functions are exported for the DAG runner,
 * which owns the actual stage orchestration.
 */

/** Records whether a TCP bind succeeds on a port (free-port probe). */
async function isPortFree(port: number): Promise<boolean> {
  // Task 11F BUG 1b: dual-stack probe matching dev-server's resolveDevPort —
  // a port bound on :: (IPv6) or 0.0.0.0 is BUSY even if 127.0.0.1 is free.
  const tryBind = (host: string): Promise<boolean> =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(false));
      server.once("listening", () => {
        server.close(() => resolve(true));
      });
      server.listen(port, host);
    });
  const boundOnV4 = await tryBind("0.0.0.0");
  if (!boundOnV4) return false;
  const boundOnV6 = await tryBind("::");
  return boundOnV6;
}

/** One parallel verification check outcome. */
export interface VerifyCheckResult {
  readonly id: string;
  readonly ok: boolean;
  readonly status: number | null;
  readonly durationMs: number;
  readonly outputTail: string;
}

/** Single check runner lifted for tests. */
async function timedCheck(
  id: string,
  fn: () => Promise<ToolRunResult>,
): Promise<VerifyCheckResult> {
  const startedAt = performance.now();
  const result = await fn();
  const durationMs = performance.now() - startedAt;
  return {
    id,
    ok: result.status === 0,
    status: result.status,
    durationMs,
    outputTail: `${result.stdout}\n${result.stderr}`.trimEnd().slice(-800),
  };
}

/**
 * TRUE-PARALLEL verification (Task 11B STEP 3 — the Task 10E serial gate
 * made concurrent): oxlint, tsc, oxfmt --check, vitest (optional), and the
 * dev-server HTTP probe all run via `Promise.all`, each timed individually.
 */
export async function runParallelVerification(options: {
  readonly projectRoot: string;
  readonly lint?: boolean;
  readonly typecheck?: boolean;
  readonly formatCheck?: boolean;
  readonly tests?: boolean;
  readonly probeUrl?: string;
}): Promise<{
  readonly ok: boolean;
  readonly checks: readonly VerifyCheckResult[];
  readonly totalMs: number;
}> {
  const startedAt = performance.now();
  const requested: Promise<VerifyCheckResult>[] = [];
  const runners: Record<string, () => Promise<ToolRunResult>> = {
    ...(options.lint === false
      ? {}
      : {
          lint: () => {
            // Task 12A STEP 2 — brownfield linter respect: Orion runs the
            // REPO'S own linter. With an .oxlintrc.json (or oxlint dep) the
            // shared `oxlint .` gate runs; otherwise the repo's own
            // `scripts.lint` (eslint/biome/…) runs through the detected
            // package manager. No linter at all → a clean pass, never a
            // false failure.
            const manifest = existsSync(join(options.projectRoot, "package.json"))
              ? (JSON.parse(readFileSync(join(options.projectRoot, "package.json"), "utf8")) as {
                  scripts?: Record<string, string>;
                  devDependencies?: Record<string, string>;
                })
              : {};
            const hasOxlint =
              existsSync(join(options.projectRoot, ".oxlintrc.json")) ||
              manifest.devDependencies?.["oxlint"] !== undefined;
            if (hasOxlint) {
              return runProjectToolAsync(options.projectRoot, "oxlint", "oxlint", ORION_LINT_ARGS, {
                timeoutMs: 120_000,
              });
            }
            const lintScript = manifest.scripts?.["lint"];
            if (typeof lintScript === "string" && lintScript.trim() !== "") {
              // Package managers are GLOBAL executables (runPathToolAsync
              // resolves from PATH — never the project's node_modules).
              const pm = detectPackageManager(options.projectRoot) ?? "npm";
              return runPathToolAsync(pm, ["run", "lint"], {
                timeoutMs: 180_000,
                cwd: options.projectRoot,
              });
            }
            return Promise.resolve({
              status: 0,
              stdout: "no linter configured (oxlint/eslint/biome) — skipped",
              stderr: "",
            });
          },
        }),
    ...(options.typecheck === false
      ? {}
      : {
          tsc: () =>
            runProjectToolAsync(options.projectRoot, "typescript", "tsc", ["--noEmit"], {
              timeoutMs: 120_000,
            }),
        }),
    ...(options.formatCheck === false
      ? {}
      : {
          format: () =>
            runProjectToolAsync(options.projectRoot, "oxfmt", "oxfmt", ["--check", "."], {
              timeoutMs: 60_000,
            }),
        }),
    ...(options.tests === true
      ? {
          vitest: () =>
            runProjectToolAsync(
              options.projectRoot,
              "vitest",
              "vitest",
              ["run", "--passWithNoTests"],
              {
                timeoutMs: 300_000,
              },
            ),
        }
      : {}),
  };
  for (const [id, fn] of Object.entries(runners)) {
    requested.push(timedCheck(id, fn));
  }
  if (options.probeUrl !== undefined) {
    requested.push(
      (async () => {
        const probeStartedAt = performance.now();
        const health = await probeHealthUrl(options.probeUrl as string);
        return {
          id: "http-probe",
          ok: health.ok,
          status: health.status ?? null,
          durationMs: performance.now() - probeStartedAt,
          outputTail: health.ok ? "HTTP 200" : (health.snippet ?? "probe failed"),
        } satisfies VerifyCheckResult;
      })(),
    );
  }
  const checks = await Promise.all(requested);
  return {
    ok: checks.every((check) => check.ok),
    checks,
    totalMs: performance.now() - startedAt,
  };
}

// ── env-preflight ────────────────────────────────────────────────────────

/** Node major/minor floor (22.12). */
const NODE_FLOOR_MAJOR = 22;
const NODE_FLOOR_MINOR = 12;

/** Gathers environment facts and writes them onto the blackboard. */
export async function runEnvPreflight(options: {
  readonly projectRoot: string;
  readonly board: OrionBlackboard;
}): Promise<void> {
  const { board, projectRoot } = options;
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const nodeMinor = Number.parseInt(process.versions.node.split(".")[1] ?? "0", 10);
  const nodeOk =
    nodeMajor > NODE_FLOOR_MAJOR ||
    (nodeMajor === NODE_FLOOR_MAJOR && nodeMinor >= NODE_FLOOR_MINOR);
  const packageManager = detectPackageManager(projectRoot);
  const hasPackageJson = existsSync(join(projectRoot, "package.json"));
  const hasTsConfig = existsSync(join(projectRoot, "tsconfig.json"));
  const hasCanvas = existsSync(join(projectRoot, "components.json"));
  const keyStatus = await getGoogleKeyStatus();
  const port3000Free = await isPortFree(3000);

  // Task 12A STEP 2: the ZERO-AI perception pass rides env-preflight —
  // every later worker reads the repo's REAL conventions from the
  // blackboard (package manager, router/appDir, alias, tailwind major,
  // existing shadcn primitives, routes, insertion slots).
  const perception = buildProjectGraph(projectRoot, { save: false });
  board.recordFacts("env-preflight", {
    nodeVersion: process.versions.node,
    nodeOk,
    packageManager: packageManager ?? "pnpm",
    hasPackageJson,
    hasTsConfig,
    hasCanvas,
    keySource: keyStatus.source,
    keyConfigured: keyStatus.configured,
    port3000Free,
    platform: `${process.platform}/${process.arch}`,
    conventions: perception.conventions,
    routes: perception.routes,
    existingComponents: perception.components.map((component) => component.name),
    insertionSlots: perception.insertionSlots,
  });
  board.logLine(
    "env-preflight",
    `node ${process.versions.node} (${nodeOk ? "ok" : "TOO OLD"}), pm=${packageManager ?? "pnpm"}, ` +
      `scaffold=${hasPackageJson ? "initialized" : "empty"}, key=${keyStatus.source}, port3000=${port3000Free ? "free" : "busy"}`,
  );
}

// ── tool-setup ───────────────────────────────────────────────────────────

/** Executes proposed recipe calls in DAG order, enforcing verify[] gates. */
export async function executeRecipeProposals(options: {
  readonly projectRoot: string;
  readonly recipeCalls: readonly { recipeId: string; options?: Record<string, unknown> }[];
  readonly builtinDir: string;
  readonly recipeOptionsResolver: (recipeId: string) => Promise<Record<string, unknown>>;
  readonly ownedPaths?: ReadonlySet<string>;
  readonly board?: OrionBlackboard;
  readonly dryRun?: boolean;
}): Promise<readonly { recipeId: string; targetId: string; touchedPaths: readonly string[] }[]> {
  const { projectRoot, recipeCalls, builtinDir, recipeOptionsResolver } = options;
  if (recipeCalls.length === 0) {
    return [];
  }
  const { discoverRecipes, executeRecipe } = await import("@orionstack/recipes");
  const library = await discoverRecipes(projectRoot, builtinDir);
  const byId = new Map(library.map((entry) => [entry.recipe.id, entry] as const));
  const missing = recipeCalls.filter((call) => !byId.has(call.recipeId));
  if (missing.length > 0) {
    throw new OrionError(
      `Proposed recipes not found in the library: ${missing.map((call) => call.recipeId).join(", ")}.`,
      { code: "CONFIG_INVALID", exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS },
    );
  }
  const resolved = orderRecipes(recipeCalls.map((call) => byId.get(call.recipeId)!.recipe));
  const executed: { recipeId: string; targetId: string; touchedPaths: readonly string[] }[] = [];
  for (const recipe of resolved) {
    const entry = byId.get(recipe.id)!;
    const result = await executeRecipe(recipe, {
      projectRoot,
      options: {
        ...(await recipeOptionsResolver(recipe.id)),
        ...recipeCalls.find((call) => call.recipeId === recipe.id)?.options,
      },
      recipeBaseDir: entry.baseDir,
      ...(options.ownedPaths === undefined ? {} : { ownedPaths: options.ownedPaths }),
      ...(options.dryRun === true ? { dryRun: true } : {}),
    });
    executed.push({
      recipeId: recipe.id,
      targetId: result.targetId,
      touchedPaths: result.touchedPaths,
    });
    options.board?.recordFacts("tool-setup", {
      [`recipe_${recipe.id}`]: { targetId: result.targetId, touchedPaths: result.touchedPaths },
    });
    options.board?.logLine("tool-setup", `recipe ${recipe.id}@${result.targetId} committed`);
  }
  return executed;
}

// ── worker specs ─────────────────────────────────────────────────────────

/** The 4 mandatory core worker specs (phase-ordered). */
export const CORE_WORKER_SPECS: readonly WorkerSpec[] = [
  {
    id: "env-preflight",
    tier: "core",
    phase: "preflight",
    description:
      "Preflight that inspects the environment, toolchain, project state, and credentials.",
    provides: ["nodeVersion", "packageManager", "hasPackageJson", "keySource"],
    run: async (ctx) => {
      const board = ctx.options["board"] as OrionBlackboard;
      await runEnvPreflight({ projectRoot: ctx.options["projectRoot"] as string, board });
      return undefined;
    },
  },
  {
    id: "workflow-coordinator",
    tier: "core",
    phase: "preflight",
    description: "Coordinator that plans the orchestration waves and the completion gate.",
    requires: ["env-preflight"],
    provides: ["orchestrationPlan"],
    run: async (ctx) => {
      const board = ctx.options["board"] as OrionBlackboard;
      const hasPackageJson = board.readFact<boolean>("hasPackageJson") === true;
      board.recordFacts("workflow-coordinator", {
        orchestrationPlan: {
          initializing: !hasPackageJson,
          maxSteps: 8,
          ...(ctx.options["watch"] === true ? { watch: true } : {}),
        },
      });
      return undefined;
    },
  },
  {
    id: "tool-setup",
    tier: "core",
    phase: "tool_setup",
    description: "Tooling stage that commits proposed recipe calls in DAG order with verify gates.",
    requires: ["workflow-coordinator"],
    resourceLocks: ["package.json"],
    provides: ["committedRecipes"],
    run: async () => undefined,
  },
  {
    id: "verify-gate",
    tier: "core",
    phase: "verify",
    description: "Verification stage that runs every quality gate concurrently.",
    requires: ["tool-setup"],
    provides: ["verification"],
    run: async () => undefined,
  },
];

/** Facade used by the DAG runner's Stage 4 (kept near the spec for cohesion). */
export function readProjectManifestInfo(projectRoot: string): {
  readonly dependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
} {
  const manifestPath = join(projectRoot, "package.json");
  if (!existsSync(manifestPath)) {
    return { dependencies: {}, devDependencies: {} };
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      dependencies: manifest.dependencies ?? {},
      devDependencies: manifest.devDependencies ?? {},
    };
  } catch {
    return { dependencies: {}, devDependencies: {} };
  }
}
