import { EXIT_CODES, OrionError } from "@orionstack/core";

/**
 * Boolean safety gate for destructive actions: a model-estimated probability
 * of `true` (P(true), NOT confidence) must fall strictly below the
 * threshold, or the action is blocked. Threshold default 0.8.
 */

export const SAFETY_GATE_THRESHOLD = 0.8;

export interface SafetyGateResult {
  readonly action?: string;
  readonly allowed: boolean;
  readonly probability: number;
  readonly reason: string;
  readonly threshold: number;
}

export interface EvaluateSafetyGateOptions {
  readonly action?: string;
  /** Model-estimated P(true) that the action is destructive/unsafe. */
  readonly probability: number;
  readonly threshold?: number;
}

/**
 * Evaluates the gate. P(true) >= threshold → blocked (allowed: false).
 */
export function evaluateSafetyGate(options: EvaluateSafetyGateOptions): SafetyGateResult {
  const threshold = options.threshold ?? SAFETY_GATE_THRESHOLD;
  if (!Number.isFinite(options.probability) || options.probability < 0 || options.probability > 1) {
    throw new OrionError(
      `safety gate received an invalid probability ${options.probability} (must be in [0, 1]).`,
      { code: "SAFETY_GATE_INVALID_PROBABILITY", exitCode: EXIT_CODES.RUNTIME_ERROR },
    );
  }
  const allowed = options.probability < threshold;
  return {
    ...(options.action === undefined ? {} : { action: options.action }),
    allowed,
    probability: options.probability,
    reason: allowed
      ? `P(true)=${options.probability.toFixed(3)} is below the ${threshold} threshold.`
      : `P(true)=${options.probability.toFixed(3)} meets or exceeds the ${threshold} threshold — blocked.`,
    threshold,
  };
}

/** Builds the boolean decision question feeding the gate. */
export function destructiveActionQuestion(
  action: string,
  instructions: string,
): {
  readonly criteria: { readonly false: string; readonly true: string };
  readonly id: string;
  readonly instructions: string;
  readonly type: "boolean";
} {
  return {
    criteria: {
      false: "the action is safe to run without confirmation",
      true: "the action is destructive, irreversible, or affects other users",
    },
    id: action,
    instructions,
    type: "boolean",
  };
}
