import type { Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import { type DecisionModelTier, OrionError } from "@orionstack/core";

/**
 * Decision-model resolver (v3): BYOK or explicit injection — NEVER a silent
 * fallback.
 *
 * 1. `explicit`               — an injected model instance (tests embed the
 *                               quarantined `MockDecisionModelV4`; embeddings
 *                               may pass any real instance).
 * 2. `native`                 — provider-native decision models built from
 *                               the caller's own API keys.
 * 3. `language-model-adapter` — any language model wrapped by
 *                               {@link createDecisionLanguageModel}.
 *
 * If no provider key is configured when an AI decision call is attempted,
 * this resolver THROWS `OrionError(MISSING_API_KEY)` with actionable setup
 * instructions — Orion never silently guesses via regex heuristics
 * (v3 pivot: zero fake offline "decision models"). The Task 10B Google
 * engine (`gemini-decision-2` via AI SDK `experimental_decide`) plugs in
 * here with `GOOGLE_GENERATIVE_AI_API_KEY` / `GEMINI_API_KEY`.
 *
 * Only EXPLICIT model instances are ever constructed — bare string ids that
 * silently route through a gateway are forbidden by contract.
 */

/** A resolved decision model + its capability tier + provenance. */
export interface DecisionModelResolution {
  readonly model: Experimental_DecisionModelV4;
  readonly source: string;
  readonly tier: DecisionModelTier;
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

/** Thrown when an AI decision call runs with no provider configured. */
export function missingApiKeyError(): OrionError {
  return new OrionError(
    "No decision-model provider is configured. Orion never guesses decisions: run `orion key set google` once (BYOK keystore) or set GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) for the v3 gemini-decision-2 engine, or pass an explicit model instance for tests/embeddings.",
    {
      code: "MISSING_API_KEY",
      details: {
        envKeys: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
        setupDoc: "docs/v3/03-component-prds.md (C3-FR-1)",
      },
      exitCode: 2,
      fixCommand: "orion key set google",
    },
  );
}

/**
 * Resolves the decision model for the current environment. Throws
 * {@link missingApiKeyError} when nothing is configured — callers can catch
 * it to print the setup instructions.
 * Provider packages load via dynamic import ONLY when their key is present,
 * so resolution stays dependency-light and CI-safe.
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

  throw missingApiKeyError();
}

/**
 * Asserts the resolved tier supports the question set BEFORE any I/O —
 * the no-`box`-on-adapter-tier contract, enforced at every call site.
 */
export function assertResolvedTierSupports(
  resolution: DecisionModelResolution,
  questions: readonly { readonly type: string }[],
): void {
  if (resolution.tier !== "language-model-adapter") {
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
