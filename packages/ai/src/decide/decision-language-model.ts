import { generateText } from "ai";
import type { Experimental_DecisionModelV4, LanguageModelV4 } from "@ai-sdk/provider";
import type { LanguageModel } from "ai";

/**
 * `DecisionLanguageModel` — the tier-2 adapter: wraps any V4 language model
 * (e.g. ollama) into the `Experimental_DecisionModelV4` contract via a
 * strict JSON round-trip.
 *
 * Supported question types are deliberately limited to choice/score/boolean:
 * callers MUST pass `@orionstack/core`'s
 * `assertAdapterQuestionSupported(tier, questions)` BEFORE invoking
 * `experimental_decide()` — the adapter never receives `box` questions, so
 * no malformed free-form decision can be produced.
 */

/** Result payload one answer takes inside the JSON contract. */
type AdapterAnswer =
  | {
      readonly choice: string;
      readonly probabilities?: Readonly<Record<string, number>>;
      readonly type: "choice";
    }
  | {
      readonly probabilities?: Readonly<Record<string, number>>;
      readonly score: number;
      readonly type: "score";
    }
  | {
      readonly probability: number;
      readonly type: "boolean";
    }
  | {
      readonly type: "refusal";
    };

const ADAPTER_SUPPORTED_TYPES = ["choice", "score", "boolean"] as const;

/** Extracts the first JSON object embedded in model output text. */
function extractJsonObject(text: string): Record<string, unknown> {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new TypeError("adapter output contained no JSON object");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

/** Parses + validates one answer payload from the model's JSON. */
function parseAnswer(id: string, value: unknown): AdapterAnswer {
  if (value !== null && typeof value === "object" && "type" in (value as Record<string, unknown>)) {
    const answer = value as AdapterAnswer;
    if (answer.type === "choice" && typeof answer.choice === "string") {
      return answer;
    }
    if (answer.type === "score" && typeof answer.score === "number") {
      return answer;
    }
    if (answer.type === "boolean" && typeof answer.probability === "number") {
      return answer;
    }
    if (answer.type === "refusal") {
      return answer;
    }
  }
  throw new TypeError(`answer "${id}" does not match the adapter JSON contract`);
}

/**
 * Builds a decision model over a language model. Every `doDecide` call is
 * ONE `generateText` round-trip with a strict JSON contract prompt.
 */
export function createDecisionLanguageModel(
  model: LanguageModel,
  options: {
    readonly maxOutputTokens?: number;
  } = {},
): Experimental_DecisionModelV4 {
  const v4 = model as LanguageModelV4;
  return {
    specificationVersion: "v4",
    provider: `decision-adapter:${v4.provider}`,
    modelId: v4.modelId,
    supportedQuestionTypes: [...ADAPTER_SUPPORTED_TYPES],
    async doDecide(callOptions) {
      const questionLines = Object.entries(callOptions.questions).map(([id, question]) => {
        const criteria =
          "criteria" in question && question.criteria !== null && question.criteria !== undefined
            ? JSON.stringify(question.criteria)
            : "{}";
        return `- id=${id} type=${question.type} instructions=${JSON.stringify(
          question.instructions ?? null,
        )} criteria=${criteria}`;
      });
      const stateParts = callOptions.state.map((part) =>
        part.type === "json" ? JSON.stringify(part.value) : JSON.stringify(part),
      );
      const prompt = [
        "You are a decision engine. Answer EVERY question against the shared state.",
        "Respond with ONLY a JSON object mapping each question id to:",
        '{"type":"choice","choice":"<option>"} | {"type":"score","score":<fractional index>} | {"type":"boolean","probability":<0..1>} | {"type":"refusal"}',
        "",
        "STATE:",
        ...stateParts.map((part) => `- ${part}`),
        "",
        "QUESTIONS:",
        ...questionLines,
      ].join("\n");

      const result = await generateText({
        abortSignal: callOptions.abortSignal,
        headers: callOptions.headers,
        maxOutputTokens: options.maxOutputTokens,
        maxRetries: 2,
        model,
        prompt,
      });

      const parsed = extractJsonObject(result.text);
      const answers: Record<string, AdapterAnswer> = {};
      for (const [id] of Object.entries(callOptions.questions)) {
        answers[id] = id in parsed ? parseAnswer(id, parsed[id]) : { type: "refusal" };
      }
      return {
        answers,
        usage: {
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
        },
        warnings: [],
      };
    },
  };
}
