import type { Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import { type DecisionModelTier, OrionError } from "@orionstack/core";

/**
 * 3-tier `DecisionModelV4` resolver.
 *
 * 1. `native`        — provider-native decision models (explicit instances
 *                      built from `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`).
 * 2. `adapter`       — {@link createDecisionLanguageModel} over any language
 *                      model (`OLLAMA_BASE_URL` + `ORION_OLLAMA_MODEL`).
 * 3. `offline`       — nothing configured; callers fall back to the
 *                      deterministic keyword heuristics (Orion NEVER breaks
 *                      without API keys).
 *
 * Only EXPLICIT model instances are ever constructed — bare string ids that
 * silently route through a gateway are forbidden by contract.
 */

/** A resolved decision model + its capability tier + provenance. */
export interface DecisionModelResolution {
  /** Undefined when nothing is configured → offline heuristic mode. */
  readonly model?: Experimental_DecisionModelV4;
  readonly source: string;
  readonly tier: DecisionModelTier | "offline";
}

export interface ResolveDecisionModelOptions {
  /** Explicitly injected model (tests / advanced embedding) — wins first. */
  readonly explicitModel?: Experimental_DecisionModelV4;
  /** Env map (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Model ids (defaults per provider). */
  readonly anthropicModelId?: string;
  readonly openaiModelId?: string;
}

const DEFAULT_OPENAI_DECISION_MODEL = "gpt-5.1";
const DEFAULT_ANTHROPIC_DECISION_MODEL = "claude-sonnet-4-5";
const DEFAULT_OLLAMA_MODEL = "llama3.2";

/**
 * Resolves the decision model for the current environment.
 * Provider packages load via dynamic import ONLY when their key is present,
 * so the offline path stays dependency-light and CI-safe.
 */
export async function resolveDecisionModel(
  options: ResolveDecisionModelOptions = {},
): Promise<DecisionModelResolution> {
  const env = options.env ?? process.env;

  if (options.explicitModel !== undefined) {
    const isMock = options.explicitModel.provider === "orion.testing";
    return {
      model: options.explicitModel,
      source: `explicit:${options.explicitModel.provider}:${options.explicitModel.modelId}`,
      tier: isMock ? "mock-or-heuristic" : "native",
    };
  }

  if (typeof env.OPENAI_API_KEY === "string" && env.OPENAI_API_KEY.length > 0) {
    const { createOpenAI } = await import("@ai-sdk/openai");
    const provider = createOpenAI({ apiKey: env.OPENAI_API_KEY });
    const modelId = options.openaiModelId ?? DEFAULT_OPENAI_DECISION_MODEL;
    return {
      model: provider.decisionModel(modelId as Parameters<typeof provider.decisionModel>[0]),
      source: `openai:${modelId}`,
      tier: "native",
    };
  }

  if (typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.length > 0) {
    const { createAnthropic } = await import("@ai-sdk/anthropic");
    const provider = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const modelId = options.anthropicModelId ?? DEFAULT_ANTHROPIC_DECISION_MODEL;
    return {
      model: provider.decisionModel(modelId as Parameters<typeof provider.decisionModel>[0]),
      source: `anthropic:${modelId}`,
      tier: "native",
    };
  }

  if (typeof env.OLLAMA_BASE_URL === "string" && env.OLLAMA_BASE_URL.length > 0) {
    const { createOllama } = await import("ai-sdk-ollama");
    const provider = createOllama({ baseURL: env.OLLAMA_BASE_URL });
    const modelId = env.ORION_OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL;
    const { createDecisionLanguageModel } = await import("./decision-language-model");
    return {
      model: createDecisionLanguageModel(provider.languageModel(modelId)),
      source: `ollama:${modelId}`,
      tier: "language-model-adapter",
    };
  }

  return { source: "none", tier: "offline" };
}

/**
 * Asserts the resolved tier supports the question set BEFORE any I/O —
 * the no-`box`-on-adapter-tier contract, enforced at every call site.
 */
export function assertResolvedTierSupports(
  resolution: DecisionModelResolution,
  questions: readonly { readonly type: string }[],
): void {
  if (resolution.model === undefined || resolution.tier !== "language-model-adapter") {
    return;
  }
  const unsupported = questions.filter((question) => question.type === "box");
  if (unsupported.length > 0) {
    throw new OrionError(
      "Decision tier `language-model-adapter` cannot answer box questions — restructure the flow.",
      {
        code: "DECISION_UNSUPPORTED_BOX",
        details: { source: resolution.source, unsupportedTypes: unsupported.length },
      },
    );
  }
}
