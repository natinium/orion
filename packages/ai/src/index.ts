/**
 * `@orionstack/ai` — decision-model plumbing over the Vercel AI SDK.
 *
 * v3 scope: BYOK provider resolution (never a silent fallback), the
 * language-model adapter tier, and the boolean safety gate. The Task 10B
 * Google engine (`gemini-decision-2` via `experimental_decide`) and the
 * bounded decision loop build directly on these primitives.
 */

export * from "./intents/intent-router";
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
  FALLBACK_EXTRACT_MODEL_ID,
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
// Task 11B — DecisionBatcher coalescing, confidence gate, Wave 0 selection.
export {
  DecisionBatcher,
  type CoalescedDecisionAnswer,
  type DecisionBatcherOptions,
  type DecisionBatcherStats,
} from "./decide/decision-batcher";
export {
  applyConfidenceDefault,
  SUBJECTIVE_CONFIDENCE_THRESHOLD,
  unwrapDecisionValue,
  type ConfidenceGateResult,
} from "./decide/confidence-gate";
export {
  hasExplicitWorkerOverride,
  selectSpecialistWorkers,
  SPECIALIST_ACTIVATION_THRESHOLD,
} from "./decide/worker-selector";
export {
  enrichDecidedFeatureText,
  extractFreeformUiSpec,
  defaultHeadingFromEntity,
  hasEnrichmentNeeds,
  EXTRACT_BACKOFF_BASE_MS,
  EXTRACT_BACKOFF_JITTER_MS,
  DEFAULT_EXTRACT_ATTEMPTS,
  isTransientExtractError,
  FreeformUiSpecSchema,
  type EnrichmentNeeds,
  type ExtractRetryOptions,
  type ExtractTelemetrySink,
  type FeatureTextEnrichment,
  type FreeformExtractTelemetry,
  type FreeformUiField,
  type FreeformUiSpec,
} from "./extract/freeform-extractor";

// Task 11C STEP 2 — the universal attribute-grammar tree + bounded loop
// (the POC Todo-domain grammar/ui-tree/decision-loop modules are RETIRED).
export { optionBool, optionChoice } from "./decide/answers";
export {
  DEFAULT_MAX_STEPS,
  GOAL_COMPLETE_THRESHOLD,
  GOAL_COMPLETE_THRESHOLD_GATES_GREEN,
  goalThresholdFor,
  MAX_LOOP_STEPS,
  STALE_REPEAT_ACCEPT_THRESHOLD,
} from "./decide/loop-constants";
export {
  AttributeUiTreeSchema,
  expandAttributeUiTree,
  PATH_A_COVERAGE_THRESHOLD,
  SHELL_LAYOUTS,
  SURFACES,
  COLLECTION_VIEWS,
  FORM_ENGINES,
  FORM_LAYOUTS,
  type AttributeUiTree,
  type InheritedNodeContext,
  type ExpandAttributeUiTreeOptions,
} from "./tree/attribute-grammar";
export {
  runAttributeBuildLoop,
  type AttributeLoopCallbacks,
  type AttributeLoopOptions,
  type AttributeLoopResult,
  type AttributeLoopStepTelemetry,
  type AttributeCompileResult,
} from "./tree/attribute-build-loop";

// Task 10D — scaffold decision grammar (official create-next-app flags).
export {
  buildScaffoldQuestionMap,
  buildScaffoldQuestions,
  scaffoldDecisionsFromAnswers,
  DEFAULT_SCAFFOLD_DECISIONS,
  SCAFFOLD_PACKAGE_MANAGERS,
  type ScaffoldDecisions,
  type ScaffoldPackageManager,
  type ScaffoldQuestion,
} from "./scaffold/scaffold-grammar";
