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

// Task 10B — BYOK keystore, real Google engine, call guard, freeform extract.
export {
  defaultCredentialsPath,
  getGoogleKeyStatus,
  removeGoogleApiKey,
  resolveGoogleApiKey,
  setGoogleApiKey,
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  type GoogleKeyResolution,
  type GoogleKeySetResult,
  type GoogleKeySource,
  type GoogleKeyStatus,
  type KeystoreOptions,
} from "./keystore";
export {
  createOrionGoogleRegistry,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_EXTRACT_MODEL_ID,
  GOOGLE_DECISIONS_BASE_URL,
  type OrionGoogleRegistry,
  type OrionGoogleRegistryOptions,
} from "./providers";
export {
  assertWithinTokenBudget,
  estimateDecisionPayloadTokens,
  guardedDecide,
  FREE_TIER_TPM_CEILING,
  LOW_CONFIDENCE_THRESHOLD,
  PAID_INPUT_PRICE_PER_MTOK,
  TARGET_INPUT_TOKENS_PER_PASS,
  type CallGuardEstimate,
  type DecisionCallTelemetry,
  type GuardedDecideOptions,
  type GuardedDecideOutcome,
  type GuardedDecideResult,
} from "./decide/call-guard";
export {
  extractFreeformUiSpec,
  FreeformUiSpecSchema,
  type FreeformUiField,
  type FreeformUiSpec,
} from "./extract/freeform-extractor";
