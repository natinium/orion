import type {
  Experimental_DecisionModelV4,
  Experimental_ExtractionModelV4,
} from "@ai-sdk/provider";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createProviderRegistry, customProvider, type Provider } from "ai";

/**
 * Real Google decision-model plumbing (Task 10B STEP 2).
 *
 * Empirically verified against `@ai-sdk/google@4.0.149` (peer zod
 * `^3.25.76 || ^4.1.8`, no `ai` peer — pairs with `ai@7.1.15`):
 * `createGoogleGenerativeAI({ apiKey })` natively exposes
 * `decisionModel('gemini-decision-2')` (Gemini Decisions API at
 * `<baseURL>/decisions`, `noul` probability in `[0, 1]`, `confidence`,
 * `usage.total_output_tokens`) AND `extractionModel(...)` for
 * `experimental_extract`. The wire contract matches Google's official
 * `v1beta/decisions` spec, so **no `GoogleRestDecisionModelV4` wrapper is
 * required** — the safeguard stays documented here should a future provider
 * version drift.
 *
 * Live-discovered (2026-12-24, real AI Studio key): `gemini-2.5-flash` is
 * retired for NEW API users — fresh keys get `404 ... no longer available
 * to new users` with Google's own guidance to move to the current
 * `gemini-3.5-*` generation. The extraction default therefore tracks the
 * current generation (`gemini-3.5-flash`) and stays env-overridable via
 * `ORION_EXTRACT_MODEL` so existing users can pin any id they like.
 *
 * Only EXPLICIT model instances are ever constructed (bare string ids that
 * silently route through a gateway are forbidden by Orion contract), and
 * `globalThis.AI_SDK_DEFAULT_PROVIDER` is never mutated — safe embedding.
 */

/** Default Gemini Decisions model (0 output tokens, `noul` answers). */
export const DEFAULT_DECISION_MODEL_ID = "gemini-decision-2";

/**
 * Default standalone extraction model for `experimental_extract`.
 *
 * `gemini-3.5-flash-lite` (Task 10F STEP 3): live Round 2 measured 12.9s on
 * `gemini-3.5-flash` (16× the decision model's latency) plus immediate `503
 * "high demand"` refusals under load — the lite tier cuts the latency and
 * the demand pressure dramatically. `FALLBACK_EXTRACT_MODEL_ID` below is
 * wired as the automatic fallback when the caller did not pin a model via
 * `ORION_EXTRACT_MODEL`.
 */
export const DEFAULT_EXTRACT_MODEL_ID = "gemini-3.5-flash-lite";

/**
 * Automatic fallback extraction model (Task 10F STEP 3): tried with a full
 * attempt budget after the default tier exhausts its retries. Only wired
 * when the caller did NOT explicitly override the extract model.
 */
export const FALLBACK_EXTRACT_MODEL_ID = "gemini-3.5-flash";

/** Google Generative Language API base (the provider appends `/decisions`). */
export const GOOGLE_DECISIONS_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export interface OrionGoogleRegistryOptions {
  /** The caller's own API key (BYOK — never embedded, never logged). */
  readonly apiKey: string;
  /** Decision model id (defaults to `ORION_DECISION_MODEL` env or gemini-decision-2). */
  readonly decisionModelId?: string;
  /** Extraction model id (defaults to `ORION_EXTRACT_MODEL` env or gemini-3.5-flash-lite). */
  readonly extractModelId?: string;
  /** Env map for the id defaults (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Base-URL override (tests point this at a local contract server). */
  readonly baseUrl?: string;
  /** Fetch override for fully offline contract tests. */
  readonly fetchFn?: typeof fetch;
}

/** Explicit Google decision + extraction models plus a namespaced registry. */
export interface OrionGoogleRegistry {
  /** Explicit `Experimental_DecisionModelV4` instance (`experimental_decide`). */
  readonly decisionModel: Experimental_DecisionModelV4;
  /** Explicit `Experimental_ExtractionModelV4` instance (`experimental_extract`). */
  readonly extractModel: Experimental_ExtractionModelV4;
  /** Resolved decision model id. */
  readonly decisionModelId: string;
  /** Resolved extraction model id. */
  readonly extractModelId: string;
  /**
   * Automatic fallback extraction model (Task 10F STEP 3) — present ONLY
   * when the caller did not pin an explicit extract model id.
   */
  readonly extractFallbackModel?: Experimental_ExtractionModelV4;
  /** Fallback extraction model id (present exactly with the model above). */
  readonly extractFallbackModelId?: string;
  /** Namespaced AI SDK provider registry (`google:<id>` lookups). */
  readonly registry: Provider;
}

/**
 * Builds the Orion Google registry from the caller's own key. Every model
 * instance is explicit; the ambient default provider is left untouched.
 */
export function createOrionGoogleRegistry(
  options: OrionGoogleRegistryOptions,
): OrionGoogleRegistry {
  const env = options.env ?? process.env;
  const decisionModelId =
    options.decisionModelId ?? env.ORION_DECISION_MODEL ?? DEFAULT_DECISION_MODEL_ID;
  // Task 10F STEP 3: when the caller did NOT pin an explicit extract model
  // (option or env), the default lite tier gets an automatic flash fallback.
  const explicitExtractModelId = options.extractModelId ?? env.ORION_EXTRACT_MODEL;
  const extractModelId = explicitExtractModelId ?? DEFAULT_EXTRACT_MODEL_ID;
  const extractFallbackModelId =
    explicitExtractModelId === undefined ? FALLBACK_EXTRACT_MODEL_ID : undefined;
  // Explicit option wins; else ORION_GOOGLE_BASE_URL (self-hosted gateways /
  // offline contract fixtures); else the official Google endpoint.
  const baseUrl =
    options.baseUrl ?? (env.ORION_GOOGLE_BASE_URL === "" ? undefined : env.ORION_GOOGLE_BASE_URL);

  const google = createGoogleGenerativeAI({
    apiKey: options.apiKey,
    ...(baseUrl === undefined ? {} : { baseURL: baseUrl }),
    ...(options.fetchFn === undefined ? {} : { fetch: options.fetchFn }),
  });

  const decisionModel = google.decisionModel(decisionModelId);
  const extractModel = google.extractionModel(extractModelId);
  const extractFallbackModel =
    extractFallbackModelId === undefined
      ? undefined
      : google.extractionModel(extractFallbackModelId);

  // Namespaced registry for embeddings/agents that resolve by `google:<id>`
  // strings — never used for decisions (those take the explicit instance).
  const registry = createProviderRegistry({
    google: customProvider({
      languageModels: {
        [decisionModelId]: google.chat(decisionModelId),
        [extractModelId]: google.chat(extractModelId),
        ...(extractFallbackModelId === undefined
          ? {}
          : { [extractFallbackModelId]: google.chat(extractFallbackModelId) }),
      },
    }),
  });

  return {
    decisionModel,
    extractModel,
    decisionModelId,
    extractModelId,
    ...(extractFallbackModel === undefined ? {} : { extractFallbackModel, extractFallbackModelId }),
    registry,
  };
}
