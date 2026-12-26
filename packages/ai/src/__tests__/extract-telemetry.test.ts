import { describe, expect, it } from "vitest";
import { extractFreeformUiSpec } from "../extract/freeform-extractor";
import { createOrionGoogleRegistry, DEFAULT_EXTRACT_MODEL_ID } from "../providers";

/**
 * Task 10C regression coverage for the freeform extraction path:
 * - the REAL provider wire path (Google `:generateContent` through the
 *   injectable `fetchFn` — zero network, zero transitive imports);
 * - the optional telemetry sink receives the REAL usage + latency reading
 *   so benchmark consumers can account for standalone-mode extraction;
 * - the default extraction model tracks the CURRENT Gemini generation
 *   (Task 10F STEP 3: `gemini-3.5-flash-lite`; `gemini-2.5-flash` is
 *   retired for new Google API users).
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
    candidates: [
      {
        content: { parts: [{ text }], role: "model" },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 34, totalTokenCount: 55 },
  };
}

describe("extractFreeformUiSpec telemetry", () => {
  it("reports real usage + latency through the optional sink (Task 10C)", async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify(googleGenerateBody(JSON.stringify(EXTRACTED_VALUES))), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const seen: unknown[] = [];
    const spec = await extractFreeformUiSpec(
      "a warm rounded personal checklist with filters",
      registry.extractModel,
      (telemetry) => seen.push(telemetry),
    );

    expect(DEFAULT_EXTRACT_MODEL_ID).toBe("gemini-3.5-flash-lite");
    expect(spec.entityName).toBe("todo");
    expect(spec.heading).toBe("My Day");
    expect(spec.fields).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      modelId: "gemini-3.5-flash-lite",
      inputTokens: 21,
      outputTokens: 34,
    });
  });

  it("runs the extraction through the REAL :generateContent wire shape", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> | undefined;
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify(googleGenerateBody(JSON.stringify(EXTRACTED_VALUES))), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    await extractFreeformUiSpec("prompt text", registry.extractModel);
    // The extraction path must hit the chat wire (model id in the URL path +
    // `contents` array), proving `experimental_extract` rides the real
    // generateContent contract end-to-end.
    expect(capturedUrl).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(Array.isArray(capturedBody?.contents)).toBe(true);
  });
});
