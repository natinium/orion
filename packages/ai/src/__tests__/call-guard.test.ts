import { APICallError } from "@ai-sdk/provider";
import { Experimental_DecisionRefusalError } from "ai";
import { Experimental_DecisionMockModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { createMockDecisionModel } from "@orionstack/testing";
import {
  assertWithinTokenBudget,
  estimateDecisionPayloadTokens,
  FREE_TIER_TPM_CEILING,
  guardedDecide,
  LOW_CONFIDENCE_THRESHOLD,
  PAID_INPUT_PRICE_PER_MTOK,
  TARGET_INPUT_TOKENS_PER_PASS,
} from "../decide/call-guard";

/** Free-Tier call guard: budget pre-check, 429/5xx backoff, 400/refusal zero-retry, telemetry. */

function apiError(status: number, headers: Record<string, string> = {}): APICallError {
  return new APICallError({
    message: `HTTP ${status}`,
    requestBodyValues: {},
    responseHeaders: headers,
    responseBody: "",
    statusCode: status,
    url: "https://generativelanguage.googleapis.com/v1beta/decisions",
    isRetryable: status === 429 || status >= 500,
  });
}

const QUESTIONS = {
  q_one: { type: "choice" as const, instructions: "Pick one.", criteria: { a: "A", b: "B" } },
  q_two: {
    type: "boolean" as const,
    instructions: "Yes or no?",
    criteria: { true: "yes", false: "no" },
  },
};

describe("estimateDecisionPayloadTokens", () => {
  it("estimates state + question sizes with the chars/4 heuristic", () => {
    const estimate = estimateDecisionPayloadTokens({
      state: "x".repeat(400),
      questions: { q: { instructions: "y".repeat(200) } },
    });
    expect(estimate.estimatedInputTokens).toBeGreaterThanOrEqual(150);
    expect(estimate.withinFreeTierCeiling).toBe(true);
    expect(estimate.withinTarget).toBe(true);
  });

  it("aborts before any I/O beyond the Free-Tier ceiling", () => {
    const estimate = estimateDecisionPayloadTokens({
      state: "x".repeat((FREE_TIER_TPM_CEILING + 1) * 4),
      questions: {},
    });
    expect(estimate.withinFreeTierCeiling).toBe(false);
    expect(() => assertWithinTokenBudget(estimate)).toThrowError(/exceeds the Google Free Tier/);
  });

  it("marks above-target but under-ceiling payloads as advisory only", () => {
    const size = TARGET_INPUT_TOKENS_PER_PASS + 500;
    const estimate = estimateDecisionPayloadTokens({
      state: "x".repeat(size * 4),
      questions: {},
    });
    expect(estimate.withinTarget).toBe(false);
    expect(estimate.withinFreeTierCeiling).toBe(true);
    expect(() => assertWithinTokenBudget(estimate)).not.toThrow();
  });
});

describe("guardedDecide", () => {
  const sleeps: number[] = [];
  const instantSleep = async (ms: number): Promise<void> => {
    sleeps.push(ms);
  };
  const fixedRandom = () => 0.5;
  const resetSleeps = (): void => {
    sleeps.length = 0;
  };

  it("passes a real call through with normalized telemetry", async () => {
    resetSleeps();
    const model = createMockDecisionModel([
      {
        q_one: { type: "choice", choice: "a", probabilities: { a: 0.9, b: 0.1 } },
        q_two: { type: "boolean", probability: 0.98 },
      },
    ]);
    const { result, telemetry } = await guardedDecide({
      model,
      modelId: "gemini-decision-2",
      state: "state text",
      questions: QUESTIONS,
      sleep: instantSleep,
      random: fixedRandom,
    });
    expect(Object.keys(result.answers)).toEqual(["q_one", "q_two"]);
    expect(telemetry.modelId).toBe("gemini-decision-2");
    expect(telemetry.questionCount).toBe(2);
    expect(telemetry.retries).toBe(0);
    expect(telemetry.latencyMs).toBeGreaterThanOrEqual(0);
    expect(telemetry.outputTokens).toBe(0); // noul contract bills zero output tokens
    // Paid reference price on estimated/usage input tokens.
    const expected =
      telemetry.inputTokens === undefined
        ? 0
        : (telemetry.inputTokens / 1_000_000) * PAID_INPUT_PRICE_PER_MTOK;
    expect(telemetry.estimatedCostUsd).toBeCloseTo(expected, 12);
  });

  it("retries 429 honoring Retry-After, then succeeds", async () => {
    resetSleeps();
    let attempts = 0;
    const model = createMockDecisionModel([
      { q_one: { type: "choice", choice: "a" }, q_two: { type: "boolean", probability: 0.9 } },
    ]);
    const flaky: typeof model = {
      ...model,
      doDecide: async (callOptions) => {
        attempts += 1;
        if (attempts === 1) {
          throw apiError(429, { "retry-after": "2" });
        }
        return model.doDecide(callOptions);
      },
    } as typeof model;
    const { telemetry } = await guardedDecide({
      model: flaky,
      modelId: "gemini-decision-2",
      state: "s",
      questions: QUESTIONS,
      sleep: instantSleep,
      random: fixedRandom,
    });
    expect(telemetry.retries).toBe(1);
    expect(sleeps).toContain(2000); // Retry-After honored verbatim
  });

  it("retries 5xx with jittered exponential backoff", async () => {
    resetSleeps();
    let attempts = 0;
    const model = createMockDecisionModel([
      { q_one: { type: "choice", choice: "b" }, q_two: { type: "boolean", probability: 0.9 } },
    ]);
    const flaky: typeof model = {
      ...model,
      doDecide: async (callOptions) => {
        attempts += 1;
        if (attempts <= 2) {
          throw apiError(503);
        }
        return model.doDecide(callOptions);
      },
    } as typeof model;
    const { telemetry } = await guardedDecide({
      model: flaky,
      modelId: "gemini-decision-2",
      state: "s",
      questions: QUESTIONS,
      sleep: instantSleep,
      random: fixedRandom,
    });
    expect(telemetry.retries).toBe(2);
    // Backoff ladder 500ms then 1000ms (+ jitter 125ms at random=0.5).
    expect(sleeps).toEqual([625, 1125]);
  });

  it("gives up after maxAttempts and surfaces the last error", async () => {
    resetSleeps();
    const model = createMockDecisionModel([
      { q_one: { type: "choice", choice: "a" }, q_two: { type: "boolean", probability: 0.9 } },
    ]);
    const always: typeof model = {
      ...model,
      doDecide: async () => {
        throw apiError(429);
      },
    } as typeof model;
    await expect(
      guardedDecide({
        model: always,
        modelId: "gemini-decision-2",
        state: "s",
        questions: QUESTIONS,
        maxAttempts: 3,
        sleep: instantSleep,
        random: fixedRandom,
      }),
    ).rejects.toThrowError(/HTTP 429/);
  });

  it("never retries HTTP 400 safety blocks", async () => {
    resetSleeps();
    const model = createMockDecisionModel([
      { q_one: { type: "choice", choice: "a" }, q_two: { type: "boolean", probability: 0.9 } },
    ]);
    const blocked: typeof model = {
      ...model,
      doDecide: async () => {
        throw apiError(400);
      },
    } as typeof model;
    await expect(
      guardedDecide({
        model: blocked,
        modelId: "gemini-decision-2",
        state: "s",
        questions: QUESTIONS,
        sleep: instantSleep,
        random: fixedRandom,
      }),
    ).rejects.toThrowError(/HTTP 400/);
    expect(sleeps).toEqual([]); // zero backoff sleeps — fail fast
  });

  it("never retries decision refusals", async () => {
    resetSleeps();
    const model = createMockDecisionModel([
      { q_one: { type: "choice", choice: "a" }, q_two: { type: "boolean", probability: 0.9 } },
    ]);
    const refusing: typeof model = {
      ...model,
      doDecide: async () => {
        throw new Experimental_DecisionRefusalError({
          message: "refused",
          reason: "policy",
        } as never);
      },
    } as typeof model;
    await expect(
      guardedDecide({
        model: refusing,
        modelId: "gemini-decision-2",
        state: "s",
        questions: QUESTIONS,
        sleep: instantSleep,
        random: fixedRandom,
      }),
    ).rejects.toThrowError(/refused/);
    expect(sleeps).toEqual([]);
  });

  it("flags winning decisions below the confidence threshold", async () => {
    resetSleeps();
    // The Google provider surfaces per-question confidence under
    // providerMetadata.google.confidence — modeled directly here.
    const lowConfidence = new Experimental_DecisionMockModelV4({
      doDecide: async () => ({
        answers: {
          q_one: { type: "choice", choice: "a", probabilities: { a: 0.9, b: 0.1 } },
          q_two: { type: "boolean", probability: 0.9 },
        },
        warnings: [],
        providerMetadata: { google: { confidence: { q_one: 0.3, q_two: 0.4 } } },
      }),
    });
    const { telemetry } = await guardedDecide({
      model: lowConfidence,
      modelId: "gemini-decision-2",
      state: "s",
      questions: QUESTIONS,
      sleep: instantSleep,
      random: fixedRandom,
    });
    expect(telemetry.lowConfidenceKeys).toEqual(["q_one", "q_two"]);
    expect(telemetry.minConfidence).toBe(0.3);
    expect(LOW_CONFIDENCE_THRESHOLD).toBe(0.55);
  });

  it("reports minConfidence when every decision is confident", async () => {
    resetSleeps();
    const confident = new Experimental_DecisionMockModelV4({
      doDecide: async () => ({
        answers: {
          q_one: { type: "choice", choice: "a", probabilities: { a: 0.95, b: 0.05 } },
          q_two: { type: "boolean", probability: 0.97 },
        },
        warnings: [],
        providerMetadata: { google: { confidence: { q_one: 0.91, q_two: 0.97 } } },
      }),
    });
    const { telemetry } = await guardedDecide({
      model: confident,
      modelId: "gemini-decision-2",
      state: "s",
      questions: QUESTIONS,
      sleep: instantSleep,
      random: fixedRandom,
    });
    expect(telemetry.lowConfidenceKeys).toEqual([]);
    expect(telemetry.minConfidence).toBe(0.91);
  });
});
