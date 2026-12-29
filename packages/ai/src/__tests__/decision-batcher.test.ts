import { describe, expect, it } from "vitest";
import { OrionError } from "@orionstack/core";
import { createMockDecisionModel, type MockDecisionAnswer } from "@orionstack/testing";
import { DecisionBatcher } from "../decide/decision-batcher";

/** Boolean answer helper. */
function bool(value: number): MockDecisionAnswer {
  return { probability: value, type: "boolean" };
}

/** Fires `count` concurrent ask() calls for boolean questions. */
async function fireConcurrentAsks(
  batcher: DecisionBatcher,
  count: number,
  keyPrefix = "q",
): Promise<unknown[]> {
  return Promise.all(
    Array.from({ length: count }, (_unused, index) =>
      batcher.ask({
        key: `${keyPrefix}-${index}`,
        kind: "boolean",
        instructions: `Question ${index}: should this worker proceed?`,
      }),
    ),
  );
}

describe("DecisionBatcher (DataLoader coalescing)", () => {
  it("coalesces 18 concurrent ask() calls from 5 async workers into ONE decision call", async () => {
    const responses = [
      Object.fromEntries(
        Array.from({ length: 5 }, (_unused, worker) =>
          Array.from({ length: worker < 4 ? 4 : 2 }, (_unused2, offset) => [
            `q-${worker}-${offset}`,
            bool(0.9),
          ]),
        ).flat(),
      ),
    ];
    const model = createMockDecisionModel(responses);
    const batcher = new DecisionBatcher({
      model,
      modelId: "gemini-decision-2",
      state: { prompt: "build a task tracker" },
      windowMs: 40,
    });

    // 5 independent async "workers": workers 0-3 fire 4 asks each, worker 4
    // fires 2 — 18 concurrent asks total, ALL inside one coalescing window.
    const results = await Promise.all(
      Array.from({ length: 5 }, async (_unused: undefined, worker: number) => {
        const askCount = worker < 4 ? 4 : 2;
        const own = await Promise.all(
          Array.from({ length: askCount }, (_unused, offset) =>
            batcher.ask({
              key: `q-${worker}-${offset}`,
              kind: "boolean",
              instructions: `Worker ${worker}: criterion ${offset}?`,
            }),
          ),
        );
        return { worker, own };
      }),
    );

    expect(model.calls.length).toBe(1);
    expect(model.calls[0]?.questionIds.length).toBe(18);
    expect(results.length).toBe(5);
    const stats = batcher.getStats();
    expect(stats.totalQuestions).toBe(18);
    expect(stats.apiCallsExecuted).toBe(1);
    expect(stats.shards).toBe(1);
    expect(stats.totalOutputTokens).toBe(0);
    // Every caller resolved with ITS exact answer.
    for (const entry of results) {
      for (const [offset, answer] of entry.own.entries()) {
        expect(answer.key).toBe(`q-${entry.worker}-${offset}`);
        expect((answer.answer as { probability: number }).probability).toBe(0.9);
      }
    }
  }, 15_000);

  it("shards 25 questions into 3 guarded calls at maxBatchSize = 10", async () => {
    const responses = [
      Object.fromEntries(Array.from({ length: 25 }, (_unused, index) => [`q-${index}`, bool(0.8)])),
    ];
    const model = createMockDecisionModel(responses);
    const batcher = new DecisionBatcher({
      model,
      modelId: "gemini-decision-2",
      state: "batch",
      windowMs: 40,
      maxBatchSize: 10,
    });
    await fireConcurrentAsks(batcher, 25);
    expect(model.calls.length).toBe(3);
    expect(model.calls[0]?.questionIds.length).toBe(10);
    expect(model.calls[1]?.questionIds.length).toBe(10);
    expect(model.calls[2]?.questionIds.length).toBe(5);
    const stats = batcher.getStats();
    expect(stats.shards).toBe(3);
    expect(stats.apiCallsExecuted).toBe(3);
  }, 15_000);

  it("flushes immediately when the batch reaches maxBatchSize (no window wait)", async () => {
    const responses = [
      Object.fromEntries(Array.from({ length: 3 }, (_unused, index) => [`q-${index}`, bool(1)])),
    ];
    const model = createMockDecisionModel(responses);
    const batcher = new DecisionBatcher({
      model,
      modelId: "gemini-decision-2",
      state: "saturated",
      windowMs: 60_000,
      maxBatchSize: 3,
    });
    const pending = fireConcurrentAsks(batcher, 3);
    // Resolves WITHOUT waiting for the 60s window: saturation flushes now.
    await Promise.race([
      pending,
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error("window wait")), 500)),
    ]);
    await pending;
    expect(model.calls.length).toBe(1);
  }, 15_000);

  it("rejects a duplicate conflicting key inside the same window with DUPLICATE_DECISION_KEY", async () => {
    const model = createMockDecisionModel([{ style_axis: bool(1) }]);
    const batcher = new DecisionBatcher({
      model,
      modelId: "gemini-decision-2",
      state: "dup",
      windowMs: 40,
    });
    const first = batcher.ask({ key: "style_axis", kind: "boolean", instructions: "First ask" });
    // Attach the rejection handler SYNCHRONOUSLY (in the creation tick) via
    // a capture sink — an already-rejected promise whose handler lands on a
    // later microtask trips the unhandled-rejection detector.
    const captured: unknown[] = [];
    void batcher
      .ask({
        key: "style_axis",
        kind: "choice",
        instructions: "Conflicting",
        options: ["x"],
      })
      .catch((error: unknown) => captured.push(error));
    await expect(first).resolves.toMatchObject({ key: "style_axis" });
    expect(captured.length).toBe(1);
    expect(captured[0]).toBeInstanceOf(OrionError);
    expect((captured[0] as OrionError).code).toBe("DUPLICATE_DECISION_KEY");
  }, 15_000);

  it("rejects keys violating the Google key contract", async () => {
    const model = createMockDecisionModel([{ a: bool(1) }]);
    const batcher = new DecisionBatcher({
      model,
      modelId: "gemini-decision-2",
      state: "bad-key",
      windowMs: 40,
    });
    await expect(
      batcher.ask({ key: "bad.key.with.dots", kind: "boolean", instructions: "x" }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  }, 15_000);

  it("propagates transport errors to every affected caller promise", async () => {
    // Spread a REAL mock to inherit every SDK-required model metadata field
    // (specificationVersion etc.), then replace doDecide with a transport
    // failure.
    const failingModel = {
      ...createMockDecisionModel([{ a: bool(1) }]),
      doDecide: async () => {
        throw new Error("transport exploded");
      },
    } as unknown as ConstructorParameters<typeof DecisionBatcher>[0]["model"];
    const batcher = new DecisionBatcher({
      model: failingModel,
      modelId: "gemini-decision-2",
      state: "fail",
      windowMs: 40,
      maxAttempts: 1,
    });
    const results = await Promise.allSettled([
      batcher.ask({ key: "a", kind: "boolean", instructions: "a" }),
      batcher.ask({ key: "b", kind: "boolean", instructions: "b" }),
    ]);
    expect(results.every((entry) => entry.status === "rejected")).toBe(true);
    const reason = (results[0] as PromiseRejectedResult).reason as OrionError;
    expect(reason.message).toContain("transport exploded");
    // Failed calls still count as executed API calls (telemetry honesty).
    expect(batcher.getStats().apiCallsExecuted).toBe(1);
  }, 15_000);
});
