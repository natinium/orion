import { describe, expect, it } from "vitest";
import {
  createOrionGoogleRegistry,
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_EXTRACT_MODEL_ID,
  FALLBACK_EXTRACT_MODEL_ID,
} from "../providers";

/**
 * Regression coverage for the explicit Google registry (Task 10B STEP 2 +
 * Task 10C live fix + Task 10F STEP 3): construction never touches the
 * network, never mutates the ambient default provider, the extraction
 * default tracks the CURRENT Gemini generation, and the default tier ships
 * an automatic flash fallback (absent when the caller pins an id).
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
    // Task 10F STEP 3: live Round 2 measured 12.9s + 503 "high demand" on
    // gemini-3.5-flash — the default is now the fast, low-demand lite tier.
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key" });
    expect(DEFAULT_EXTRACT_MODEL_ID).not.toBe("gemini-2.5-flash");
    expect(DEFAULT_EXTRACT_MODEL_ID).toBe("gemini-3.5-flash-lite");
    expect(registry.extractModelId).toBe("gemini-3.5-flash-lite");
  });

  it("Task 10F STEP 3: wires the automatic flash fallback when the id is NOT pinned", () => {
    const registry = createOrionGoogleRegistry({ apiKey: "test-only-key" });
    expect(FALLBACK_EXTRACT_MODEL_ID).toBe("gemini-3.5-flash");
    expect(registry.extractFallbackModelId).toBe("gemini-3.5-flash");
    expect(registry.extractFallbackModel).toBeDefined();
  });

  it("Task 10F STEP 3: explicit extract-model overrides disable the fallback", () => {
    const pinned = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      extractModelId: "gemini-3.5-flash",
    });
    expect(pinned.extractModelId).toBe("gemini-3.5-flash");
    expect(pinned.extractFallbackModel).toBeUndefined();
    expect(pinned.extractFallbackModelId).toBeUndefined();
  });

  it("honors ORION_EXTRACT_MODEL / ORION_DECISION_MODEL env overrides", () => {
    const registry = createOrionGoogleRegistry({
      apiKey: "test-only-key",
      env: { ORION_EXTRACT_MODEL: "gemini-2.5-flash", ORION_DECISION_MODEL: "gemini-decision-2" },
    });
    // Existing users can still pin a legacy id explicitly through env — and
    // pinning disables the automatic fallback (Task 10F STEP 3).
    expect(registry.extractModelId).toBe("gemini-2.5-flash");
    expect(registry.extractFallbackModel).toBeUndefined();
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
