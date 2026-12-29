/**
 * Calibrated loop-convergence constants (moved from the retired
 * `loop/decision-loop.ts` in Task 11C STEP 2 — the numbers are LIVE-PROVEN
 * against gemini-decision-2, so they carry over verbatim).
 */

/** Default bounded-loop iterations (the Task 10E telemetry default). */
export const DEFAULT_MAX_STEPS = 8;

/** Hard loop cap — never exceeded regardless of caller input. */
export const MAX_LOOP_STEPS = 10;

/**
 * Calibrated completion threshold when EVERY deterministic gate is green:
 * 0.85 empirically over-rejected all-green single-pass builds on
 * gemini-decision-2 (live Round 2 scored 0.7593), so green gates accept
 * 0.70+.
 */
export const GOAL_COMPLETE_THRESHOLD_GATES_GREEN = 0.7;

/** Completion threshold while any deterministic gate is still red. */
export const GOAL_COMPLETE_THRESHOLD = 0.85;

/**
 * Green-gate identical-repeat acceptance: a repeated tree with green gates
 * and completion confidence >= this converges cleanly (re-deciding cannot
 * change the outcome — immunity to per-call noul probability jitter).
 */
export const STALE_REPEAT_ACCEPT_THRESHOLD = 0.65;

/** The dual-threshold completion rule. */
export function goalThresholdFor(allGatesGreen: boolean): number {
  return allGatesGreen ? GOAL_COMPLETE_THRESHOLD_GATES_GREEN : GOAL_COMPLETE_THRESHOLD;
}
