/**
 * `@orionstack/ai` — decision-model plumbing over the Vercel AI SDK.
 *
 * v3 scope: BYOK provider resolution (never a silent fallback), the
 * language-model adapter tier, and the boolean safety gate. The Task 10B
 * Google engine (`gemini-decision-2` via `experimental_decide`) and the
 * bounded decision loop build directly on these primitives.
 */

export { createDecisionLanguageModel } from "./decide/decision-language-model";
export {
  missingApiKeyError,
  resolveDecisionModel,
  assertResolvedTierSupports,
  type DecisionModelResolution,
  type ResolveDecisionModelOptions,
} from "./decide/resolve-model";
export {
  evaluateSafetyGate,
  destructiveActionQuestion,
  SAFETY_GATE_THRESHOLD,
  type EvaluateSafetyGateOptions,
  type SafetyGateResult,
} from "./decide/safety-gate";
