import { describe, expect, it } from "vitest";
import {
  EXTRACT_BACKOFF_BASE_MS,
  EXTRACT_BACKOFF_JITTER_MS,
  extractFreeformUiSpec,
  isTransientExtractError,
} from "../extract/freeform-extractor";
import { createOrionGoogleRegistry } from "../providers";

/**
 * Task 10F STEP 3 — extraction resilience regression coverage.
 *
 * Live Round 2: Attempt 3a died instantly on `503 ... This model is
 * currently experiencing high demand` (EXTRACT_FAILED, no retry) and
 * Attempt 3b paid 12.9s inside `gemini-3.5-flash`. The extraction call now
 * retries transient 429/5xx with jittered exponential backoff and falls
 * back `gemini-3.5-flash-lite` → `gemini-3.5-flash` (when the caller did
 * not pin a model) before throwing. All wire traffic rides the injectable
 * `fetchFn` — zero network, real `:generateContent` shapes.
 */

const EXTRACTED_VALUES: Record<string, unknown> = {
  f0: "Warm Checklist",
  f1: "todo",
  f2: "My Day",
  f3: "Small wins only",
  f4: "Add a task...",
  f5: "Send",
  f6: "Nothing here yet.",
  f7: ["All", "Active", "Done"],
  f8: JSON.stringify([{ name: "title", label: "Title", kind: "text" }]),
};

/** Builds the Google generateContent body carrying the extracted JSON. */
function googleGenerateBody(text: string): unknown {
  return {
    candidates: [{ content: { parts: [{ text }], role: "model" }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 34, totalTokenCount: 55 },
  };
}

function okResponse(): Response {
  return new Response(JSON.stringify(googleGenerateBody(JSON.stringify(EXTRACTED_VALUES))), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The live Round 2 failure payload (Google 503 high demand). */
function highDemandResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 503,
        message: "The model is overloaded. This model is currently experiencing high demand.",
        status: "UNAVAILABLE",
      },
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );
}

const INSTANT_SLEEP = async (): Promise<void> => undefined;
const ZERO_JITTER = (): number => 0;

/** Records `model:generateContent` hits with canned responses, no real backoff. */
function recordingFetch(responses: readonly Response[]): {
  fetchFn: typeof fetch;
  urls: string[];
  statuses: number[];
} {
  const urls: string[] = [];
  const statuses: number[] = [];
  let served = 0;
  const fetchFn = (async (url: string | URL | Request) => {
    urls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    const response = responses[Math.min(served, responses.length - 1)] as Response;
    served += 1;
    statuses.push(response.status);
    return response;
  }) as typeof fetch;
  return { fetchFn, urls, statuses };
}

describe("isTransientExtractError", () => {
  it("classifies 429/5xx and high-demand payloads as transient", () => {
    expect(
      isTransientExtractError(new Error("503 This model is currently experiencing high demand")),
    ).toBe(true);
    expect(isTransientExtractError(new Error("429 RESOURCE_EXHAUSTED: rate limit"))).toBe(true);
    expect(isTransientExtractError(new Error("500 Internal Server Error"))).toBe(true);
    expect(isTransientExtractError(new Error("Service Unavailable"))).toBe(true);
  });

  it("classifies auth/contract failures as non-transient", () => {
    expect(isTransientExtractError(new Error("401 API key not valid"))).toBe(false);
    expect(isTransientExtractError(new Error("400 Invalid argument: fields"))).toBe(false);
  });
});

describe("extractFreeformUiSpec retry/fallback (Task 10F STEP 3)", () => {
  it("retries a transient 503 high-demand failure and succeeds on attempt 2", async () => {
    const harness = recordingFetch([highDemandResponse(), okResponse()]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const seen: unknown[] = [];
    const spec = await extractFreeformUiSpec(
      "a warm rounded personal checklist with filters",
      registry.extractModel,
      (telemetry) => seen.push(telemetry),
      { sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    );
    expect(spec.entityName).toBe("todo");
    expect(harness.urls).toHaveLength(2);
    expect(harness.urls[0]).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ modelId: "gemini-3.5-flash-lite" });
  });

  it("backs off with jittered exponential delay between transient attempts", async () => {
    const sleeps: number[] = [];
    const harness = recordingFetch([highDemandResponse(), highDemandResponse(), okResponse()]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const spec = await extractFreeformUiSpec("prompt", registry.extractModel, undefined, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });
    expect(spec.entityName).toBe("todo");
    // Attempt 1 → base, attempt 2 → 2× base (+ jitter within the window).
    expect(sleeps).toEqual([
      EXTRACT_BACKOFF_BASE_MS + 0.5 * EXTRACT_BACKOFF_JITTER_MS,
      EXTRACT_BACKOFF_BASE_MS * 2 + 0.5 * EXTRACT_BACKOFF_JITTER_MS,
    ]);
  });

  it("falls back lite → flash when the primary stays 503 (attribution follows the winner)", async () => {
    const harness = recordingFetch([
      highDemandResponse(),
      highDemandResponse(),
      highDemandResponse(),
      okResponse(),
    ]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    expect(registry.extractFallbackModel).toBeDefined();
    const seen: unknown[] = [];
    const spec = await extractFreeformUiSpec(
      "prompt",
      registry.extractModel,
      (telemetry) => seen.push(telemetry),
      {
        sleep: INSTANT_SLEEP,
        random: ZERO_JITTER,
        fallbackModel: registry.extractFallbackModel,
        fallbackModelId: registry.extractFallbackModelId,
      },
    );
    expect(spec.heading).toBe("My Day");
    // 3 failed lite attempts + 1 successful flash attempt.
    expect(harness.urls).toHaveLength(4);
    expect(harness.urls[0]).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(harness.urls[3]).toContain("/models/gemini-3.5-flash:generateContent");
    // Telemetry is attributed to the model that ACTUALLY produced the spec.
    expect(seen[0]).toMatchObject({ modelId: "gemini-3.5-flash", inputTokens: 21 });
  });

  it("skips retries on non-transient failures and fails with EXTRACT_FAILED when no fallback succeeds", async () => {
    const forbidden = new Response(
      JSON.stringify({ error: { code: 401, message: "API key not valid", status: "INVALID" } }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
    const harness = recordingFetch([forbidden, forbidden]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    await expect(
      extractFreeformUiSpec("prompt", registry.extractModel, undefined, {
        sleep: INSTANT_SLEEP,
        random: ZERO_JITTER,
        fallbackModel: registry.extractFallbackModel,
        fallbackModelId: registry.extractFallbackModelId,
      }),
    ).rejects.toMatchObject({ code: "EXTRACT_FAILED" });
    // 401 is non-transient: exactly one attempt per model, no backoff loops.
    expect(harness.urls).toHaveLength(2);
    expect(harness.urls[0]).toContain("/models/gemini-3.5-flash-lite:");
    expect(harness.urls[1]).toContain("/models/gemini-3.5-flash:");
  });
});
