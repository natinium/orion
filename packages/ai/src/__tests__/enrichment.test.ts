import { describe, expect, it } from "vitest";
import {
  defaultHeadingFromEntity,
  enrichDecidedFeatureText,
  extractFreeformUiSpec,
  hasEnrichmentNeeds,
  type EnrichmentNeeds,
} from "../extract/freeform-extractor";
import { createOrionGoogleRegistry } from "../providers";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";

/**
 * Task 10G STEP 1 — resilient extraction defaults + mid-loop on-demand Flash
 * enrichment.
 *
 * Live Round 3 lost a whole build to `EXTRACT_INCOMPLETE` because the
 * extraction model left the cosmetic `appTitle` field null. Cosmetic strings
 * now fall back deterministically, and the decision loop can ask the fast
 * Flash tier mid-loop for EXACTLY the missing feature labels (context-
 * accurate filter tabs / enum badge values) — best-effort, never fatal. All
 * wire traffic rides the injectable `fetchFn` — zero network.
 */

const INSTANT_SLEEP = async (): Promise<void> => undefined;
const ZERO_JITTER = (): number => 0;

/** Builds the Google generateContent body carrying the extracted answers. */
function googleGenerateBody(text: string): unknown {
  return {
    candidates: [{ content: { parts: [{ text }], role: "model" }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 34, totalTokenCount: 55 },
  };
}

function okResponse(text: string): Response {
  return new Response(JSON.stringify(googleGenerateBody(text)), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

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

/** Counts fetch hits and serves canned responses in order (last repeats). */
function recordingFetch(responses: readonly Response[]): {
  fetchFn: typeof fetch;
  count: () => number;
  urls: () => string[];
} {
  const urls: string[] = [];
  let served = 0;
  const fetchFn = (async (url: string | URL | Request) => {
    urls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    const response = responses[Math.min(served, responses.length - 1)] as Response;
    served += 1;
    return response;
  }) as typeof fetch;
  return { fetchFn, count: () => served, urls: () => urls };
}

/** The upfront extraction answers (wire keys f0..f8 in field order). */
function upfrontAnswers(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    f0: "Warm Checklist",
    f1: "todo",
    f2: "My Day",
    f3: "Small wins only",
    f4: "Add a task...",
    f5: "Send",
    f6: "Nothing here yet.",
    f7: ["All", "Active", "Done"],
    f8: JSON.stringify([{ name: "title", label: "Title", kind: "text" }]),
    ...overrides,
  });
}

describe("resilient extraction defaults (Task 10G STEP 1)", () => {
  it("missing appTitle/heading/inputPlaceholder/submitLabel/emptyStateText fall back deterministically", async () => {
    const harness = recordingFetch([
      okResponse(
        upfrontAnswers({
          f0: null, // appTitle missing (the live Round 3 killer)
          f2: null, // heading missing
          f3: null, // subtitle missing
          f4: null, // inputPlaceholder missing
          f5: null, // submitLabel missing
          f6: null, // emptyStateText missing
          f7: null, // filterLabels missing
        }),
      ),
    ]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const spec = await extractFreeformUiSpec(
      "a warm rounded personal checklist",
      registry.extractModel,
      undefined,
      { sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    );
    // heading ← entity-derived; appTitle ← heading.
    expect(spec.heading).toBe("Todo Workspace");
    expect(spec.appTitle).toBe("Todo Workspace");
    expect(spec.entityName).toBe("todo");
    expect(spec.subtitle).toBeUndefined();
    expect(spec.inputPlaceholder).toBe("Add a new item...");
    expect(spec.submitLabel).toBe("Add");
    expect(spec.emptyStateText).toBe("No items yet.");
    expect(spec.filterLabels).toBeUndefined();
  });

  it("appTitle fallback feeds heading when only appTitle was extracted", async () => {
    const harness = recordingFetch([okResponse(upfrontAnswers({ f0: "Invoice Desk", f2: null }))]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const spec = await extractFreeformUiSpec("invoices", registry.extractModel, undefined, {
      sleep: INSTANT_SLEEP,
      random: ZERO_JITTER,
    });
    expect(spec.heading).toBe("Invoice Desk");
    expect(spec.appTitle).toBe("Invoice Desk");
  });

  it("missing entityName stays a hard EXTRACT_INCOMPLETE (structural field)", async () => {
    const harness = recordingFetch([okResponse(upfrontAnswers({ f1: null }))]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    await expect(
      extractFreeformUiSpec("app", registry.extractModel, undefined, {
        sleep: INSTANT_SLEEP,
        random: ZERO_JITTER,
      }),
    ).rejects.toMatchObject({ code: "EXTRACT_INCOMPLETE" });
  });

  it("null fields JSON degrades to an empty field list instead of failing", async () => {
    const harness = recordingFetch([okResponse(upfrontAnswers({ f8: null }))]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const spec = await extractFreeformUiSpec("app", registry.extractModel, undefined, {
      sleep: INSTANT_SLEEP,
      random: ZERO_JITTER,
    });
    expect(spec.fields).toEqual([]);
  });

  it("defaultHeadingFromEntity derives a clean workspace heading", () => {
    expect(defaultHeadingFromEntity("todo")).toBe("Todo Workspace");
    expect(defaultHeadingFromEntity("  invoice  ")).toBe("Invoice Workspace");
    expect(defaultHeadingFromEntity("")).toBe("Workspace");
  });
});

describe("enrichDecidedFeatureText (Task 10G STEP 1b)", () => {
  const baseSpec = FreeformUiSpecSchema.parse({
    appTitle: "Invoice Desk",
    entityName: "invoice",
    heading: "Invoices",
    inputPlaceholder: "Add an invoice",
    submitLabel: "Add",
    emptyStateText: "No invoices yet.",
    fields: [],
  });

  it("asks Flash for EXACTLY the missing needs and returns validated labels", async () => {
    const harness = recordingFetch([
      okResponse(
        JSON.stringify({
          f0: ["All", "Unpaid", "Paid"],
          f1: JSON.stringify({
            name: "status",
            label: "Status",
            kind: "enum",
            enumValues: ["draft", "sent", "paid"],
          }),
        }),
      ),
    ]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const needs: EnrichmentNeeds = { filterLabels: true, enumField: true };
    const seen: unknown[] = [];
    const enrichment = await enrichDecidedFeatureText({
      prompt: "an invoice tracker with statuses and filters",
      spec: baseSpec,
      missing: needs,
      extractModel: registry.extractModel,
      onTelemetry: (telemetry) => seen.push(telemetry),
      retryOptions: { sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    });
    expect(harness.count()).toBe(1);
    expect(enrichment.filterLabels).toEqual(["All", "Unpaid", "Paid"]);
    expect(enrichment.enumField).toEqual({
      name: "status",
      label: "Status",
      kind: "enum",
      enumValues: ["draft", "sent", "paid"],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ modelId: "gemini-3.5-flash-lite" });
  });

  it("makes ZERO Flash calls when no need is flagged (--spec already provided)", async () => {
    const harness = recordingFetch([okResponse(JSON.stringify({ f0: ["All", "Done"] }))]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const enrichment = await enrichDecidedFeatureText({
      prompt: "todo",
      spec: baseSpec,
      missing: { filterLabels: false, enumField: false },
      extractModel: registry.extractModel,
      retryOptions: { sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    });
    expect(enrichment).toEqual({});
    expect(harness.count()).toBe(0);
  });

  it("omits items Flash omitted or answered unusably (clean synthesis fallback)", async () => {
    const harness = recordingFetch([
      okResponse(
        JSON.stringify({
          f0: ["All"], // single label → below the 2-label floor → omitted
          f1: "not json at all", // invalid JSON → omitted
        }),
      ),
    ]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const enrichment = await enrichDecidedFeatureText({
      prompt: "todo",
      spec: baseSpec,
      missing: { filterLabels: true, enumField: true },
      extractModel: registry.extractModel,
      retryOptions: { sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    });
    expect(enrichment.filterLabels).toBeUndefined();
    expect(enrichment.enumField).toBeUndefined();
  });

  it("resolves to {} after a 503 storm instead of failing the build (best-effort)", async () => {
    const harness = recordingFetch([highDemandResponse()]);
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      fetchFn: harness.fetchFn,
    });
    const enrichment = await enrichDecidedFeatureText({
      prompt: "todo",
      spec: baseSpec,
      missing: { filterLabels: true, enumField: false },
      extractModel: registry.extractModel,
      retryOptions: { maxAttempts: 1, sleep: INSTANT_SLEEP, random: ZERO_JITTER },
    });
    expect(enrichment).toEqual({});
  });

  it("hasEnrichmentNeeds reflects the flagged needs", () => {
    expect(hasEnrichmentNeeds({ filterLabels: false, enumField: false })).toBe(false);
    expect(hasEnrichmentNeeds({ filterLabels: true, enumField: false })).toBe(true);
    expect(hasEnrichmentNeeds({ filterLabels: false, enumField: true })).toBe(true);
  });
});
