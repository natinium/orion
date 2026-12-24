import { APICallError, type Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import { Experimental_DecisionRefusalError, experimental_decide } from "ai";
import { EXIT_CODES, OrionError } from "@orionstack/core";

/**
 * Free-Tier rate-limit, error & telemetry shield for real decision calls
 * (Task 10B STEP 2).
 *
 * - Pre-estimates the payload size BEFORE any I/O and aborts with a clear
 *   error when the estimated input exceeds the Google Free Tier 50,000
 *   tokens-per-minute safety ceiling (a 2-Pass build targets < 6,000).
 * - Retries HTTP 429 (honoring `Retry-After`) and 5xx with jittered
 *   exponential backoff; NEVER retries HTTP 400 safety blocks or
 *   `Experimental_DecisionRefusalError`.
 * - Captures normalized telemetry per call:
 *   `{ modelId, questionCount, inputTokens, outputTokens, latencyMs,
 *   minConfidence, estimatedCostUsd }` at the paid reference price
 *   ($0.10 / 1M input tokens; Free Tier bills $0.00).
 * - Flags low-confidence wins (`confidence < 0.55`) for callers to surface.
 */

/** Google Free Tier tokens-per-minute ceiling (safety margin applied by callers). */
export const FREE_TIER_TPM_CEILING = 50_000;

/** Target input-token budget per batched decision pass. */
export const TARGET_INPUT_TOKENS_PER_PASS = 6_000;

/** Paid-tier reference price per 1M input tokens (Free Tier bills $0.00). */
export const PAID_INPUT_PRICE_PER_MTOK = 0.1;

/** Winning decisions below this confidence are flagged for callers. */
export const LOW_CONFIDENCE_THRESHOLD = 0.55;

/** Confidence metadata namespace written by the Google decision provider. */
const CONFIDENCE_NAMESPACE = "google";

/** A conservative chars/4 token heuristic for pre-flight budget estimates. */
const CHARS_PER_TOKEN = 4;

/** Rough estimate of one `DecisionModelV4Input`'s token size. */
function estimateInputTokens(input: unknown): number {
  const text =
    typeof input === "string"
      ? input
      : input === null || input === undefined
        ? ""
        : JSON.stringify(input);
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Pre-flight payload estimate for one batched decision call. */
export interface CallGuardEstimate {
  readonly estimatedInputTokens: number;
  /** Under the Free-Tier 50k TPM safety ceiling. */
  readonly withinFreeTierCeiling: boolean;
  /** Under the per-pass < 6,000 target (advisory, does not block). */
  readonly withinTarget: boolean;
}

/** Estimates the token payload of a decision call before any I/O. */
export function estimateDecisionPayloadTokens(options: {
  readonly state: unknown;
  readonly questions: Readonly<Record<string, unknown>>;
}): CallGuardEstimate {
  let total = estimateInputTokens(options.state);
  for (const question of Object.values(options.questions)) {
    total += estimateInputTokens(question);
  }
  return {
    estimatedInputTokens: total,
    withinFreeTierCeiling: total <= FREE_TIER_TPM_CEILING,
    withinTarget: total <= TARGET_INPUT_TOKENS_PER_PASS,
  };
}

/** Throws before any I/O when the payload would blow the Free-Tier ceiling. */
export function assertWithinTokenBudget(estimate: CallGuardEstimate): void {
  if (!estimate.withinFreeTierCeiling) {
    throw new OrionError(
      `Decision payload estimated at ${estimate.estimatedInputTokens} input tokens exceeds the Google Free Tier ${FREE_TIER_TPM_CEILING} TPM ceiling. Narrow the question set (fewer/smaller criteria) before calling the decision model.`,
      {
        code: "DECISION_TOKEN_BUDGET",
        details: {
          estimatedInputTokens: estimate.estimatedInputTokens,
          ceiling: FREE_TIER_TPM_CEILING,
        },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion decide --max-questions 15",
      },
    );
  }
}

/** Normalized telemetry for one guarded decision call. */
export interface DecisionCallTelemetry {
  readonly modelId: string;
  readonly questionCount: number;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly latencyMs: number;
  readonly minConfidence: number | undefined;
  readonly estimatedCostUsd: number;
  readonly lowConfidenceKeys: readonly string[];
  readonly retries: number;
}

/** The answers + metadata subset of an AI SDK decision result the guard reads. */
export interface GuardedDecideResult {
  readonly answers: Readonly<Record<string, unknown>>;
  readonly usage: {
    readonly inputTokens: number | undefined;
    readonly outputTokens: number | undefined;
  };
  readonly providerMetadata: unknown;
}

export interface GuardedDecideOptions {
  /** Explicit decision model instance (never a bare string id). */
  readonly model: Experimental_DecisionModelV4;
  /** Model id for telemetry. */
  readonly modelId: string;
  /** Shared decision state (prompt text, JSON parts, …). */
  readonly state: string | Readonly<Record<string, unknown>> | readonly unknown[];
  /** Keyed `Experimental_DecisionModelV4Question` map. */
  readonly questions: Readonly<Record<string, unknown>>;
  /** Max backoff attempts for 429/5xx (default 4). */
  readonly maxAttempts?: number;
  /** Sleep override (tests inject a fake clock — default real `setTimeout`). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** PRNG override for deterministic jitter (tests). */
  readonly random?: () => number;
}

export interface GuardedDecideOutcome {
  readonly result: GuardedDecideResult;
  readonly telemetry: DecisionCallTelemetry;
}

/** True when the error is a retryable transport failure (429 / 5xx). */
function retryableStatus(error: unknown): { retry: boolean; retryAfterMs?: number } {
  if (!(error instanceof APICallError)) {
    return { retry: false };
  }
  const status = error.statusCode;
  if (status === 429) {
    const raw = error.responseHeaders?.["retry-after"] ?? error.responseHeaders?.["Retry-After"];
    const seconds = raw === undefined ? undefined : Number.parseFloat(raw);
    return {
      retry: true,
      retryAfterMs: Number.isFinite(seconds) ? Math.ceil((seconds as number) * 1000) : undefined,
    };
  }
  return { retry: status !== undefined && status >= 500 };
}

/** Is the error a model refusal (never retried, never masked)? */
function isRefusal(error: unknown): boolean {
  return Experimental_DecisionRefusalError.isInstance(error);
}

/**
 * Runs one real `experimental_decide` call behind the shield: token budget
 * pre-check → jittered exponential backoff on 429/5xx honoring `Retry-After`
 * → zero retry on 400/refusals → normalized telemetry with low-confidence
 * flags.
 */
export async function guardedDecide(options: GuardedDecideOptions): Promise<GuardedDecideOutcome> {
  const estimate = estimateDecisionPayloadTokens({
    state: options.state,
    questions: options.questions,
  });
  assertWithinTokenBudget(estimate);

  const maxAttempts = options.maxAttempts ?? 4;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const startedAt = Date.now();
  let retries = 0;

  for (;;) {
    try {
      const result = (await experimental_decide({
        model: options.model,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AI SDK v4 question map is structurally our google-contract questions
        questions: options.questions as any,
        state: options.state as never,
        maxRetries: 0,
      })) as unknown as GuardedDecideResult;

      const latencyMs = Date.now() - startedAt;
      const confidenceMap = readConfidenceMap(result.providerMetadata);
      const confidenceValues = Object.values(confidenceMap).filter(
        (value): value is number => typeof value === "number",
      );
      const lowConfidenceKeys = Object.entries(confidenceMap)
        .filter(([, value]) => typeof value === "number" && value < LOW_CONFIDENCE_THRESHOLD)
        .map(([key]) => key);
      const minConfidence = confidenceValues.length > 0 ? Math.min(...confidenceValues) : undefined;

      const inputTokens = result.usage?.inputTokens;
      return {
        result,
        telemetry: {
          modelId: options.modelId,
          questionCount: Object.keys(options.questions).length,
          inputTokens,
          outputTokens: result.usage?.outputTokens ?? 0,
          latencyMs,
          minConfidence,
          estimatedCostUsd:
            inputTokens === undefined ? 0 : (inputTokens / 1_000_000) * PAID_INPUT_PRICE_PER_MTOK,
          lowConfidenceKeys,
          retries,
        },
      };
    } catch (error) {
      if (isRefusal(error)) {
        throw error; // Safety refusal — never retried, never masked.
      }
      const { retry, retryAfterMs } = retryableStatus(error);
      if (!retry || retries + 1 >= maxAttempts) {
        throw error;
      }
      retries += 1;
      // Retry-After is honored verbatim when present; otherwise jittered
      // exponential backoff (500ms base, ×2 per retry, 0..250ms jitter).
      const delay = retryAfterMs ?? 500 * 2 ** (retries - 1) + Math.floor(random() * 250);
      await sleep(delay);
    }
  }
}

/** Reads the provider confidence map from result provider metadata. */
function readConfidenceMap(providerMetadata: unknown): Record<string, unknown> {
  if (typeof providerMetadata !== "object" || providerMetadata === null) {
    return {};
  }
  const namespace = (providerMetadata as Record<string, unknown>)[CONFIDENCE_NAMESPACE];
  if (typeof namespace !== "object" || namespace === null) {
    return {};
  }
  const confidence = (namespace as Record<string, unknown>).confidence;
  return typeof confidence === "object" && confidence !== null
    ? (confidence as Record<string, unknown>)
    : {};
}
