import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";

/**
 * Deterministic language-model mock for Orion planner tests.
 *
 * Wraps `ai/test`'s `MockLanguageModelV4` with sequential text responses so
 * `generateText`-style planners (System 2 blueprint agent) run fully offline.
 * `MockLanguageModelV4` already records every call in `.doGenerateCalls` /
 * `.doStreamCalls`; this helper only shapes the payload ergonomically.
 */

/** A queued planner turn: raw text, or an explicit tool call. */
export type MockPlannerResponse =
  | string
  | {
      readonly text: string;
    }
  | {
      readonly toolCall: {
        readonly input: unknown;
        readonly toolCallId?: string;
        readonly toolName: string;
      };
    };

export interface MockPlannerModel extends MockLanguageModelV4 {
  /** The ordered assistant texts handed to the model's callers. */
  readonly responses: readonly string[];
}

/** Builds the exact V4 generate result for one text turn. */
function textResult(text: string): LanguageModelV4GenerateResult {
  return {
    content: [
      {
        text,
        type: "text",
      },
    ],
    finishReason: {
      raw: undefined,
      unified: "stop",
    },
    usage: {
      inputTokens: {
        cacheRead: undefined,
        cacheWrite: undefined,
        noCache: undefined,
        total: 16,
      },
      outputTokens: {
        reasoning: undefined,
        text: 24,
        total: 24,
      },
    },
    warnings: [],
  };
}

/** Builds the exact V4 generate result for one tool-call turn. */
function toolCallResult(toolCall: {
  readonly input: unknown;
  readonly toolCallId?: string;
  readonly toolName: string;
}): LanguageModelV4GenerateResult {
  return {
    content: [
      {
        // V4 contract: tool-call input is a JSON-encoded STRING.
        input: JSON.stringify(toolCall.input),
        toolCallId: toolCall.toolCallId ?? "orion-call-1",
        toolName: toolCall.toolName,
        type: "tool-call",
      },
    ],
    finishReason: {
      raw: undefined,
      unified: "tool-calls",
    },
    usage: {
      inputTokens: {
        cacheRead: undefined,
        cacheWrite: undefined,
        noCache: undefined,
        total: 16,
      },
      outputTokens: {
        reasoning: undefined,
        text: 24,
        total: 24,
      },
    },
    warnings: [],
  };
}

/**
 * Builds a deterministic language-model mock.
 *
 * - `responses[i]` is the assistant text of the i-th generation; the LAST
 *   entry repeats forever once exhausted (stable loop-termination semantics
 *   for agent-style callers that poll until a valid tool call appears).
 * - Call recording comes from `MockLanguageModelV4` itself (`doGenerateCalls`).
 */
export function createMockPlannerModel(
  responses: readonly MockPlannerResponse[],
  options: {
    readonly modelId?: string;
    readonly provider?: string;
  } = {},
): MockPlannerModel {
  if (responses.length === 0) {
    throw new TypeError("createMockPlannerModel requires at least one response.");
  }
  const texts = responses.map((response) =>
    typeof response === "string" ? response : "text" in response ? response.text : "",
  );
  const results = responses.map((response) =>
    typeof response === "string"
      ? textResult(response)
      : "text" in response
        ? textResult(response.text)
        : toolCallResult(response.toolCall),
  );
  let served = 0;
  const model = new MockLanguageModelV4({
    // Function form (not an array): the SDK's array form returns `undefined`
    // past exhaustion; clamped indexing repeats the last response instead.
    // Own counter (the SDK pushes to doGenerateCalls BEFORE invoking this
    // function, so its length is already off by one here).
    doGenerate: async () => {
      const index = Math.min(served, results.length - 1);
      served += 1;
      return results[index] as LanguageModelV4GenerateResult;
    },
    modelId: options.modelId ?? "orion-planner-mock",
    provider: options.provider ?? "orion.testing",
  });
  return Object.assign(model, { responses: texts }) as MockPlannerModel;
}
