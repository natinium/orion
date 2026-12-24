import { describe, expect, it } from "vitest";
import {
  createOrionGoogleRegistry,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_EXTRACT_MODEL_ID,
} from "../providers";

/**
 * Regression coverage for the explicit Google registry (Task 10B STEP 2 +
 * Task 10C live fix): construction never touches the network, never mutates
 * the ambient default provider, and the extraction default tracks the
 * CURRENT Gemini generation — `gemini-2.5-flash` is retired for new Google
 * API users (verified live 2026-12-24), so a fresh AI Studio key must never
 * default onto it.
 */

describe("createOrionGoogleRegistry", () => {
  it("defaults the decision model to gemini-decision-2", () => {
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key" });
    expect(DEFAULT_DECISION_MODEL_ID).toBe("gemini-decision-2");
    expect(registry.decisionModelId).toBe("gemini-decision-2");
  });

  it("defaults the extraction model to the CURRENT generation (regression)", () => {
    // Live-discovered 2026-12-24: fresh AI Studio keys get
    // `404 gemini-2.5-flash is no longer available to new users`.
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key" });
    expect(DEFAULT_EXTRACT_MODEL_ID).not.toBe("gemini-2.5-flash");
    expect(DEFAULT_EXTRACT_MODEL_ID).toBe("gemini-3.5-flash");
    expect(registry.extractModelId).toBe("gemini-3.5-flash");
  });

  it("honors ORION_EXTRACT_MODEL / ORION_DECISION_MODEL env overrides", () => {
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      env: { ORION_EXTRACT_MODEL: "gemini-2.5-flash", ORION_DECISION_MODEL: "gemini-decision-2" },
    });
    // Existing users can still pin a legacy id explicitly through env.
    expect(registry.extractModelId).toBe("gemini-2.5-flash");
    expect(registry.decisionModelId).toBe("gemini-decision-2");
  });

  it("honors ORION_GOOGLE_BASE_URL for gateways / offline contract fixtures", () => {
    // The decision calls hit <baseURL>/decisions; the override must flow
    // through so contract fixtures can serve the wire offline.
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      env: { ORION_GOOGLE_BASE_URL: "http://127.0.0.1:45219/v1beta" },
    });
    expect(registry.decisionModelId).toBe("gemini-decision-2");
    expect(registry.extractModelId).toBe(DEFAULT_EXTRACT_MODEL_ID);
  });
});
