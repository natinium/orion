import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  EXIT_CODES,
  OrionError,
  type RichContextPacket,
  type WorkerSelectionResult,
  type WorkerSpec,
  type WorkProposal,
} from "@orionstack/core";
import {
  DecisionBatcher,
  selectSpecialistWorkers,
  type DecisionBatcherStats,
} from "@orionstack/ai";
import { OrionBlackboard } from "./blackboard";
import {
  orderProposalsForCommit,
  partitionProposalWrites,
  withResourceLocks,
} from "./resource-lock";
import { WorkerRegistry } from "./worker-registry";
import {
  executeRecipeProposals,
  runParallelVerification,
  type VerifyCheckResult,
} from "./workers/core";

/**
 * The race-free DAG runner (Task 11B STEP 3) — the 4-stage coordinator:
 *
 * Wave 0 — specialist selection (ONE coalesced decision pass).
 * Stage 1 — every selected worker runs CONCURRENTLY against an immutable
 *           blackboard snapshot, submitting questions to the batcher
 *           (cross-worker questions coalesce into single calls).
 * Stage 2 — workers return pure in-memory WorkProposals.
 * Stage 3 — resource-locked commit: recipe calls execute in DAG order with
 *           mandatory verify[] gates; shared-resource file writes serialize
 *           through canonical lock order; disjoint files flush concurrently.
 * Stage 4 — parallel verification via Promise.all (lint + tsc + format +
 *           optional vitest + dev-server probe, each individually timed).
 */

/** Injectable outside-world callbacks (tool resolution, UI build, dev server). */
export interface OrchestratorHooks {
  /** Resolves per-recipe option payloads (host-owned tool knowledge). */
  readonly recipeOptionsResolver: (recipeId: string) => Promise<Record<string, unknown>>;
  /**
   * The UI build engine (Task 10B decision loop) injected by the CLI —
   * the ui-tree specialist delegates to it; harness stays compiler-free.
   * The ctx carries the SAME coalesced decision bus the orchestrator uses.
   */
  readonly buildUi?: (ctx: {
    readonly richContext: RichContextPacket;
    readonly decisionBus: {
      readonly ask: (question: {
        readonly key: string;
        readonly kind: "boolean" | "choice" | "score";
        readonly instructions: string;
        readonly options?: readonly string[];
        readonly levels?: readonly string[];
      }) => Promise<{
        readonly key: string;
        readonly answer: unknown;
        readonly confidence: number;
      }>;
    };
    readonly options: Readonly<Record<string, unknown>>;
  }) => Promise<{
    readonly ok: boolean;
    readonly files: readonly string[];
    readonly done: boolean;
  }>;
  /** Detached dev-server launcher (harness-internal; CLI passes it through). */
  readonly startDevServer?: (options: {
    projectRoot: string;
    open: boolean;
  }) => Promise<{ url: string; pid?: number; logPath: string }>;
  /** Built-in recipes directory (CLI resolves via the compiler helper). */
  readonly builtinDir: string;
}

/** Orchestrator construction options. */
export interface OrchestratorOptions {
  readonly projectRoot: string;
  readonly richContext: RichContextPacket;
  readonly model: ConstructorParameters<typeof DecisionBatcher>[0]["model"];
  readonly modelId: string;
  readonly registry?: WorkerRegistry;
  /** Explicit `--workers` override (skips Wave 0 scoring when non-empty). */
  readonly explicitWorkers?: readonly string[];
  readonly watch?: boolean;
  readonly open?: boolean;
  readonly dryRun?: boolean;
  /** Stage 4 toggles. */
  readonly verify?: {
    readonly lint?: boolean;
    readonly typecheck?: boolean;
    readonly formatCheck?: boolean;
    readonly tests?: boolean;
    readonly probeUrl?: string;
  };
  readonly hooks: OrchestratorHooks;
}

/** Full orchestrated-build result (surfaced by `orion build --json`). */
export interface OrchestratedBuildResult {
  readonly ok: boolean;
  readonly done: boolean;
  readonly workers: WorkerSelectionResult;
  readonly batcher: DecisionBatcherStats & { readonly coalescedSavingsRatio: number };
  readonly proposals: readonly {
    readonly workerId: string;
    readonly recipeCalls: readonly string[];
    readonly fileWrites: readonly string[];
    readonly notes: readonly string[];
  }[];
  readonly committedRecipes: readonly {
    readonly recipeId: string;
    readonly targetId: string;
    readonly touchedPaths: readonly string[];
  }[];
  readonly files: readonly string[];
  readonly verification: {
    readonly ok: boolean;
    readonly checks: readonly VerifyCheckResult[];
    readonly totalMs: number;
  };
  readonly log: readonly string[];
  readonly boardFacts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/**
 * Runs the full 4-stage orchestration. Deterministic offline under injected
 * fake models/hooks (tests); the CLI wires the real model + hooks.
 */
export async function runOrchestratedBuild(
  options: OrchestratorOptions,
): Promise<OrchestratedBuildResult> {
  const board = new OrionBlackboard();
  const registry = options.registry ?? new WorkerRegistry();
  const batcher = new DecisionBatcher({
    model: options.model,
    modelId: options.modelId,
    state: { prompt: options.richContext.prompt, richContext: options.richContext },
    windowMs: 10,
    maxBatchSize: 50,
  });

  // ── Wave 0: specialist selection (one coalesced decision pass) ────────
  const selection = await selectSpecialistWorkers({
    specs: registry.list(),
    richContext: options.richContext,
    decisionBus: batcher,
    ...(options.explicitWorkers === undefined ? {} : { explicitWorkers: options.explicitWorkers }),
  });
  board.recordFacts("workflow-coordinator", { selection });
  board.logLine(
    "workflow-coordinator",
    `selected=[${selection.selected.join(", ") || "none"}] skipped=[${selection.skipped.join(", ") || "none"}]`,
  );

  // ── Stage 1 + 2: parallel workers → in-memory proposals ───────────────
  const selectedIds = new Set<string>([...selection.core, ...selection.selected]);
  const specs = registry.list().filter((spec: WorkerSpec) => selectedIds.has(spec.id));
  const proposals: WorkProposal[] = [];
  const workerCtx = {
    blackboard: board.snapshot(),
    richContext: options.richContext,
    decisionBus: batcher,
    options: {
      projectRoot: options.projectRoot,
      board,
      watch: options.watch === true,
      open: options.open === true,
      ...(options.hooks.buildUi === undefined ? {} : { buildUi: options.hooks.buildUi }),
      decisionBus: batcher,
      ...(options.hooks.startDevServer === undefined
        ? {}
        : { startDevServer: options.hooks.startDevServer }),
    } as Record<string, unknown>,
  };
  const settled = await Promise.allSettled(
    specs.map(async (spec) => {
      const proposal = await spec.run(workerCtx);
      return proposal === undefined ? undefined : { proposal };
    }),
  );
  const workerFailures: string[] = [];
  for (const [index, outcome] of settled.entries()) {
    const spec = specs[index] as WorkerSpec;
    if (outcome.status === "rejected") {
      const reason = outcome.reason as Error;
      workerFailures.push(
        `${spec.id}: ${reason.message.split("\n")[0]}\n${reason.stack?.split("\n").slice(1, 5).join("\n") ?? ""}`,
      );
      board.logLine(spec.id, `FAILED: ${reason.message.split("\n")[0]}`);
      continue;
    }
    if (outcome.value !== undefined) {
      proposals.push(outcome.value.proposal);
      for (const note of outcome.value.proposal.notes ?? []) {
        board.logLine(spec.id, note);
      }
    }
  }
  if (workerFailures.length > 0 && options.dryRun !== true) {
    // Worker failures are surfaced loudly — the caller decides the flow.
    throw new OrionError(`Worker failures: ${workerFailures.join(" | ")}`, {
      code: "INTERNAL_ERROR",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      details: { workerFailures },
    });
  }

  // ── Stage 3: resource-locked commit ────────────────────────────────────
  const committedFiles: string[] = [];
  let committedRecipes: OrchestratedBuildResult["committedRecipes"] = [];
  if (options.dryRun !== true) {
    // 3a. Recipe calls in DAG order (tool-setup's executor), verify-gated.
    const recipeCalls = proposals.flatMap((proposal) =>
      proposal.recipeCalls.map((call) => ({
        recipeId: call.recipeId,
        options: { ...call.options },
      })),
    );
    const deduped = new Map<string, { recipeId: string; options?: Record<string, unknown> }>();
    for (const call of recipeCalls) {
      if (!deduped.has(call.recipeId)) {
        deduped.set(call.recipeId, call);
      }
    }
    committedRecipes = await executeRecipeProposals({
      projectRoot: options.projectRoot,
      recipeCalls: [...deduped.values()],
      builtinDir: options.hooks.builtinDir,
      recipeOptionsResolver: options.hooks.recipeOptionsResolver,
      board,
    });
    for (const recipe of committedRecipes) {
      for (const path of recipe.touchedPaths) {
        board.markCommitted(path);
        if (!committedFiles.includes(path)) {
          committedFiles.push(path);
        }
      }
    }

    // 3b. File writes: shared-resource commits serialize (canonical lock
    // order); disjoint writes flush concurrently.
    const ordered = orderProposalsForCommit(proposals);
    const commitOne = (path: string, content: string): void => {
      const absolute = join(options.projectRoot, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
      board.markCommitted(path);
      if (!committedFiles.includes(path)) {
        committedFiles.push(path);
      }
    };
    for (const proposal of ordered) {
      const { lockedWrites, disjointWrites } = partitionProposalWrites(proposal);
      // Disjoint files: concurrently.
      await Promise.all(disjointWrites.map(async (write) => commitOne(write.path, write.content)));
      // Shared resources: strictly serialized through the lock manager.
      if (lockedWrites.length > 0) {
        await withResourceLocks(proposal.resourceLocks, () => {
          const canonical = [...lockedWrites].sort((left, right) =>
            left.path.localeCompare(right.path),
          );
          for (const write of canonical) {
            for (const resource of proposal.resourceLocks) {
              board.markLocked(resource);
            }
            commitOne(write.path, write.content);
          }
        });
      }
    }
  }

  // ── Stage 4: parallel verification ─────────────────────────────────────
  const verifyOptions = options.verify ?? {};
  const verification = await runParallelVerification({
    projectRoot: options.projectRoot,
    lint: verifyOptions.lint ?? true,
    typecheck: verifyOptions.typecheck ?? true,
    formatCheck: verifyOptions.formatCheck ?? true,
    tests: verifyOptions.tests ?? false,
    ...(verifyOptions.probeUrl === undefined ? {} : { probeUrl: verifyOptions.probeUrl }),
  });
  board.recordFacts("verify-gate", {
    ok: verification.ok,
    checks: verification.checks.map((check) => ({
      id: check.id,
      ok: check.ok,
      durationMs: check.durationMs,
    })),
    totalMs: verification.totalMs,
  });
  // Task 11J STEP 4: an EMPTY gate set (build.ts disables lint/tsc/format
  // when the loop owns them and no dev server probes) must say so —
  // 'PASSED in 0ms' was the wrong honest message.
  board.logLine(
    "verify-gate",
    verification.checks.length === 0
      ? "parallel verify skipped (no gates requested — the loop's own gates cover lint/tsc)"
      : `parallel verify ${verification.ok ? "PASSED" : "FAILED"} in ${Math.round(verification.totalMs)}ms`,
  );

  const stats = batcher.getStats();
  const totalQuestions = Math.max(1, stats.totalQuestions);
  return {
    ok: workerFailures.length === 0,
    done: verification.ok,
    workers: selection,
    batcher: {
      ...stats,
      coalescedSavingsRatio:
        stats.apiCallsExecuted === 0 ? 0 : 1 - stats.apiCallsExecuted / totalQuestions,
    },
    proposals: proposals.map((proposal) => ({
      workerId: proposal.workerId,
      recipeCalls: proposal.recipeCalls.map((call) => call.recipeId),
      fileWrites: proposal.fileWrites.map((write) => write.path),
      notes: proposal.notes ?? [],
    })),
    committedRecipes,
    files: committedFiles,
    verification,
    log: board.snapshot().log,
    boardFacts: board.snapshot().facts,
    ...(options.dryRun === true ? {} : {}),
  };
}
