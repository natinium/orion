import { OrionError, type WorkerSelectionResult, type WorkerSpec } from "@orionstack/core";
import { optionBool } from "./answers";
import type { WorkerDecisionBus } from "@orionstack/core";

/**
 * Wave 0 specialist selection (Task 11B STEP 2).
 *
 * Every `'specialist'` WorkerSpec's `description` becomes ONE keyed `noul`
 * question fired through the coalescing decision bus — the whole selection
 * round-trips in a SINGLE `gemini-decision-2` call no matter how many
 * specialists exist. Specialists scoring >= the activation threshold are
 * selected; an explicit `--workers` override from the caller wins verbatim.
 */

/** Activation threshold for specialist workers (calibrated, 11B STEP 2). */
export const SPECIALIST_ACTIVATION_THRESHOLD = 0.55;

/** Question-key prefix for worker selection (Google key contract compliant). */
const WORKER_KEY_PREFIX = "worker_";

/** True when the caller passed an explicit `--workers` override. */
export function hasExplicitWorkerOverride(
  explicit: readonly string[] | undefined,
): explicit is readonly string[] {
  return explicit !== undefined && explicit.length > 0;
}

/**
 * Selects specialist workers for one orchestration run. Core workers are
 * always active; specialists are scored in one coalesced decision pass.
 */
export async function selectSpecialistWorkers(options: {
  readonly specs: readonly WorkerSpec[];
  readonly richContext: {
    readonly prompt: string;
    readonly brandMood?: string;
    readonly visualDirection?: string;
    readonly projectType?: string;
  };
  readonly decisionBus: WorkerDecisionBus;
  readonly threshold?: number;
  /** Explicit `--workers` override (verbatim selection, scores skipped). */
  readonly explicitWorkers?: readonly string[];
}): Promise<WorkerSelectionResult> {
  const core = options.specs.filter((spec) => spec.tier === "core").map((spec) => spec.id);
  const specialists = options.specs.filter((spec) => spec.tier === "specialist");

  if (hasExplicitWorkerOverride(options.explicitWorkers)) {
    const selected = specialists
      .map((spec) => spec.id)
      .filter((id) => options.explicitWorkers?.includes(id) === true);
    const unknown = options.explicitWorkers.filter(
      (id) => specialists.some((spec) => spec.id === id) === false && core.includes(id) === false,
    );
    if (unknown.length > 0) {
      throw new OrionError(`Unknown --workers entries: ${unknown.join(", ")}.`, {
        code: "CONFIG_INVALID",
        details: { unknown, available: [...core, ...specialists.map((spec) => spec.id)] },
      });
    }
    const scores: Record<string, number> = {};
    for (const id of selected) {
      scores[id] = 1;
    }
    return {
      core,
      selected,
      skipped: specialists.map((spec) => spec.id).filter((id) => !selected.includes(id)),
      scores,
    };
  }

  const threshold = options.threshold ?? SPECIALIST_ACTIVATION_THRESHOLD;
  const prompt = options.richContext.prompt ?? "";
  const contextBits = [
    options.richContext.brandMood,
    options.richContext.visualDirection,
    options.richContext.projectType,
  ].filter((bit): bit is string => typeof bit === "string" && bit.trim().length > 0);
  const instructionsSuffix = contextBits.length > 0 ? ` Context: ${contextBits.join("; ")}.` : "";

  const selections = await Promise.all(
    specialists.map(async (spec) => {
      const answer = await options.decisionBus.ask({
        key: `${WORKER_KEY_PREFIX}${spec.id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`,
        kind: "boolean",
        instructions: `${spec.description} User request: "${prompt}".${instructionsSuffix}`,
      });
      return {
        id: spec.id,
        active: optionBool(
          { [`worker_${spec.id}`]: answer.answer as unknown },
          `worker_${spec.id}`,
        ),
        confidence: answer.confidence,
        // Task 11J STEP 4: the score reported to `workers.scores` is the
        // calibrated PROBABILITY the activation threshold compares against
        // — not the raw model confidence, which made skipped workers
        // misleadingly print 0.937.
        probability:
          typeof (answer.answer as { probability?: unknown } | undefined)?.probability === "number"
            ? (answer.answer as { probability: number }).probability
            : answer.confidence,
      };
    }),
  );

  const selected: string[] = [];
  const skipped: string[] = [];
  const scores: Record<string, number> = {};
  for (const selection of selections) {
    // Task 11J STEP 4: the score is the PROBABILITY the >= 0.55 activation
    // threshold actually compares against.
    scores[selection.id] = selection.probability;
    if (selection.active && selection.probability >= threshold) {
      selected.push(selection.id);
    } else {
      skipped.push(selection.id);
    }
  }
  return { core, selected, skipped, scores };
}
