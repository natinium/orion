import { Experimental_DecisionMockModelV4 } from "ai/test";
import type {
  Experimental_DecisionModelV4,
  Experimental_DecisionModelV4Answer,
} from "@ai-sdk/provider";

/**
 * Deterministic decision-model mock for Orion tests.
 *
 * Wraps `ai/test`'s decision mock with a sequential answer queue and a call
 * recorder, so suites can assert both WHAT was asked and WHAT answered —
 * fully offline, zero LLM keys.
 */

/** Queued answer for one question — subset of the SDK decision answer union
 * Orion flows actually emit (no `box`: the adapter tier forbids it). */
export type MockDecisionAnswer =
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
      readonly reason?: string;
      readonly type: "refusal";
    };

/** One queued turn: answers keyed by the question ids of that call. */
export type MockDecisionTurn = Readonly<Record<string, MockDecisionAnswer>>;

/** A recorded `doDecide` invocation (questions asked + answers returned). */
export interface RecordedDecisionCall {
  readonly answers: Readonly<Record<string, unknown>>;
  readonly modelId: string;
  readonly provider: string;
  readonly questionIds: readonly string[];
  readonly questionTypes: Readonly<Record<string, string>>;
  /** The shared state the caller passed (loop diagnostics, prompt, …). */
  readonly state: unknown;
}

export interface MockDecisionModel extends Experimental_DecisionModelV4 {
  /** Every `doDecide` call, in order — assert against this in tests. */
  readonly calls: readonly RecordedDecisionCall[];
}

interface QueuedState {
  cursor: number;
}

const SUPPORTED_QUESTION_TYPES = ["choice", "score", "boolean"] as const;

/**
 * Builds a deterministic `Experimental_DecisionModelV4` mock.
 *
 * - `responses[i]` answers the i-th `doDecide` call; the LAST entry repeats
 *   forever once the queue is exhausted (stable idempotency semantics).
 * - Every call is appended to `.calls` with the asked question ids/types and
 *   the returned answers.
 */
export function createMockDecisionModel(
  responses: readonly MockDecisionTurn[],
  options: {
    readonly modelId?: string;
    readonly provider?: string;
  } = {},
): MockDecisionModel {
  if (responses.length === 0) {
    throw new TypeError("createMockDecisionModel requires at least one response turn.");
  }
  const state: QueuedState = { cursor: 0 };
  const calls: RecordedDecisionCall[] = [];
  const model = new Experimental_DecisionMockModelV4({
    doDecide: async (callOptions) => {
      const queued = responses[Math.min(state.cursor, responses.length - 1)];
      state.cursor += 1;
      // Only answer the questions actually asked: the SDK rejects results
      // that carry answers for questions outside the current call.
      const answers: Record<string, Experimental_DecisionModelV4Answer> = {};
      for (const [id, answer] of Object.entries(queued ?? {})) {
        if (id in callOptions.questions) {
          answers[id] = answer;
        }
      }
      const questionTypes: Record<string, string> = {};
      for (const [id, question] of Object.entries(callOptions.questions)) {
        questionTypes[id] = question.type;
      }
      calls.push({
        answers,
        modelId: model.modelId,
        provider: model.provider,
        questionIds: Object.keys(callOptions.questions),
        questionTypes,
        state: callOptions.state,
      });
      return {
        answers,
        warnings: [],
      };
    },
    modelId: options.modelId ?? "orion-decision-mock",
    provider: options.provider ?? "orion.testing",
    supportedQuestionTypes: [...SUPPORTED_QUESTION_TYPES],
  });
  return Object.assign(model, { calls }) as MockDecisionModel;
}
