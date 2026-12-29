/**
 * Confidence-gated defaults (Task 11B STEP 2).
 *
 * Subjective aesthetic picks (theme, font, style, base color) occasionally
 * come back with noisy low confidence — a 9.9%-confidence "random accent"
 * must never override a curated default. This gate applies ONLY to such
 * subjective axes: an explicit, confident prompt decision (confidence >=
 * threshold) passes through untouched.
 */

/** Default confidence threshold for subjective aesthetic picks. */
export const SUBJECTIVE_CONFIDENCE_THRESHOLD = 0.35;

/** The outcome of one confidence-gated default application. */
export interface ConfidenceGateResult<T> {
  readonly value: T;
  readonly defaulted: boolean;
  readonly reason: "low_confidence" | "explicit";
}

/** Applies the subjective-pick gate to one answered value. */
export function applyConfidenceDefault<T>(options: {
  answer: T;
  confidence: number;
  threshold?: number;
  fallbackValue: T;
}): ConfidenceGateResult<T> {
  const threshold = options.threshold ?? SUBJECTIVE_CONFIDENCE_THRESHOLD;
  if (options.confidence < threshold) {
    return {
      value: options.fallbackValue,
      defaulted: true,
      reason: "low_confidence",
    };
  }
  return {
    value: options.answer,
    defaulted: false,
    reason: "explicit",
  };
}

/**
 * Extracts the comparable value from a raw decision answer wrapper
 * (`{ choice }` / `{ probability }` / plain scalar) so the gate works with
 * both raw SDK answers and canonicalized values.
 */
export function unwrapDecisionValue<T>(answer: unknown, fallback: T): T {
  if (typeof answer === "object" && answer !== null) {
    const record = answer as Record<string, unknown>;
    if ("choice" in record && typeof record["choice"] === "string") {
      return record["choice"] as unknown as T;
    }
    if ("probability" in record && typeof record["probability"] === "number") {
      return record["probability"] as unknown as T;
    }
  }
  if (typeof answer === "string" || typeof answer === "number" || typeof answer === "boolean") {
    return answer as unknown as T;
  }
  return fallback;
}
