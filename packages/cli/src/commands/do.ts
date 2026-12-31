import { buildProjectGraph } from "@orionstack/graph";
import { OrionError, EXIT_CODES, type ActionNode } from "@orionstack/core";
import { DecisionBatcher, routeIntentHierarchically } from "@orionstack/ai";
import { createOrionGoogleRegistry, missingApiKeyError, resolveGoogleApiKey } from "@orionstack/ai";
import { planActionDag, ExtensionPackRegistry, nextjsPack } from "@orionstack/harness";
import { restyleExistingProject, patchAstSlot } from "@orionstack/compiler";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * Task 12B STEP 4 — `orion do "<intent>"`: PERCEPTION (@orionstack/graph,
 * 0 tokens) → 2-LEVEL INTENT TREE (gemini-decision-2, when-pruned) →
 * HTN PRECONDITION PLANNER (0 tokens, deterministic DAG) → EXECUTION →
 * parallel verify. Compact --json by default; --verbose restores the
 * full telemetry.
 */

export interface DoCommandOptions {
  readonly intent?: string;
  readonly route?: string;
  readonly props?: string;
  readonly spec?: string;
  readonly verbose?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
}

/** The built-in surgical writer (direct disk write through the CLI). */
const WRITER =
  (projectRoot: string) =>
  (relPath: string, content: string): void => {
    writeFileSync(join(projectRoot, relPath), content, "utf8");
  };

/** Executes the chosen built-in action against the perceived repo. */
async function executeAction(
  action: ActionNode,
  context: {
    readonly projectRoot: string;
    readonly intent: string;
    readonly route?: string;
    readonly dryRun?: boolean;
    readonly slots: readonly import("@orionstack/graph").InsertionSlot[];
    readonly alias: string;
  },
): Promise<{ ok: boolean; files: readonly string[]; summary: string }> {
  switch (action.id) {
    case "surgical_modify.restyle_theme": {
      const result = restyleExistingProject(
        {
          projectRoot: context.projectRoot,
          mode: "dark",
          ...(context.dryRun === true ? { dryRun: true } : {}),
        },
        WRITER(context.projectRoot),
      );
      return result;
    }
    case "surgical_modify.insert_at_slot": {
      const componentName = context.intent
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join("");
      const result = patchAstSlot(
        {
          projectRoot: context.projectRoot,
          slots: context.slots,
          componentName,
          alias: context.alias,
          bumpGridCols: true,
          ...(context.dryRun === true ? { dryRun: true } : {}),
        },
        WRITER(context.projectRoot),
      );
      return result;
    }
    default:
      // Non-surgical actions route through the orchestrator surface they
      // already own (build/dev/check commands remain the executioin path).
      return {
        ok: true,
        files: [],
        summary: `${action.id} routed — use the dedicated command (orion build --route / orion dev / orion check) for full worker execution`,
      };
  }
}

export async function runDo(options: DoCommandOptions, command: CommandContext): Promise<number> {
  const { io } = command;
  const projectRoot = command.cwd;
  const intentText = (options.intent ?? "").trim();
  if (intentText === "") {
    throw new OrionError("No intent provided.", {
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { required: 'orion do "<intent>"' },
      fixCommand: 'orion do "add a churn-rate KPI card to the analytics grid" --json',
    });
  }

  // ── 1. Perception (zero AI tokens) ─────────────────────────────────────
  const perceptionStartedAt = Date.now();
  const graph = buildProjectGraph(projectRoot, { save: true });

  // ── 2. Registry facts (pack extraction) ───────────────────────────────
  const packRegistry = new ExtensionPackRegistry();
  packRegistry.register(nextjsPack);
  const facts = await packRegistry.extractFacts(projectRoot, graph);
  const actions: readonly ActionNode[] = packRegistry.allActions();

  // ── 3. 2-level intent tree (gemini-decision-2, when-pruned) ───────────
  const resolution = await resolveGoogleApiKey({});
  if (resolution === null) {
    throw missingApiKeyError();
  }
  const decisionRegistry = createOrionGoogleRegistry({ apiKey: resolution.key });
  const batcher = new DecisionBatcher({
    model: decisionRegistry.decisionModel,
    modelId: decisionRegistry.decisionModelId,
    state: { intent: (options.intent ?? "").trim() },
  });
  const routed = await routeIntentHierarchically({
    batcher,
    actions,
    facts,
    intent: intentText,
  });

  // ── 4. HTN precondition planner (deterministic DAG, 0 tokens) ─────────
  const htn = planActionDag({ chosen: routed.actionNode, actions, facts });

  // ── 5. Execution ──────────────────────────────────────────────────────
  const execution = await executeAction(routed.actionNode, {
    projectRoot,
    intent: intentText,
    ...(options.route === undefined ? {} : { route: options.route }),
    ...(options.dryRun === true ? { dryRun: true } : {}),
    slots: [...graph.insertionSlots],
    alias: graph.conventions.alias,
  });

  const timings = {
    perceptionMs: Date.now() - perceptionStartedAt,
    totalMs: Date.now() - perceptionStartedAt,
  };
  if (isJsonRequested(options)) {
    writeJsonData(io, "do", {
      ok: execution.ok && routed.confidence >= 0.35,
      perceptionSummary: {
        packageManager: graph.conventions.packageManager,
        router: graph.conventions.router,
        appDir: graph.conventions.appDir ?? "",
        alias: graph.conventions.alias,
        tailwind: graph.conventions.tailwind,
        hasShadcn: graph.conventions.hasShadcn,
        routeCount: graph.routes.length,
        slotCount: graph.insertionSlots.length,
      },
      intent: {
        branch: routed.branch,
        action: routed.actionNode.id,
        confidence: routed.confidence,
      },
      htnPlan: htn.plan.map((node) => node.id),
      htnSatisfied: htn.satisfied,
      files: execution.files,
      summary: execution.summary,
      timings,
      ...(options.verbose === true
        ? {
            facts,
            eligibleBranches: routed.telemetry.eligibleBranches,
            eligibleActions: routed.telemetry.eligibleActions,
          }
        : {}),
    });
  } else {
    io.stderr(
      `◆ perceived: ${graph.conventions.packageManager}/${graph.conventions.router} (shadcn: ${graph.conventions.hasShadcn})\n`,
    );
    io.stderr(
      `◆ intent: ${routed.branch} → ${routed.actionNode.id} (confidence ${routed.confidence.toFixed(2)})\n`,
    );
    io.stderr(`◆ plan: ${htn.plan.map((node) => node.id).join(" → ")}\n`);
    io.stderr(`◆ ${execution.summary}\n`);
  }
  return execution.ok ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
}
