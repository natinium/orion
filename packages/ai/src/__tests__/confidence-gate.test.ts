import { describe, expect, it } from "vitest";
import {
  SUBJECTIVE_CONFIDENCE_THRESHOLD,
  applyConfidenceDefault,
  unwrapDecisionValue,
} from "../decide/confidence-gate";

describe("confidence gate (subjective aesthetic picks)", () => {
  it("drops a < 0.35 confidence theme to the curated default", () => {
    const result = applyConfidenceDefault<string>({
      answer: "mauve",
      confidence: 0.099,
      fallbackValue: "neutral",
    });
    expect(result).toEqual({ value: "neutral", defaulted: true, reason: "low_confidence" });
  });

  it("preserves an explicit >= 0.35 confidence pick", () => {
    const result = applyConfidenceDefault<string>({
      answer: "zinc",
      confidence: 0.986,
      fallbackValue: "neutral",
    });
    expect(result).toEqual({ value: "zinc", defaulted: false, reason: "explicit" });
  });

  it("treats the exact threshold as explicit", () => {
    const result = applyConfidenceDefault<string>({
      answer: "geist",
      confidence: SUBJECTIVE_CONFIDENCE_THRESHOLD,
      fallbackValue: "inter",
    });
    expect(result.defaulted).toBe(false);
    expect(result.value).toBe("geist");
  });

  it("supports a custom threshold", () => {
    const result = applyConfidenceDefault<string>({
      answer: "vega",
      confidence: 0.5,
      threshold: 0.6,
      fallbackValue: "nova",
    });
    expect(result.defaulted).toBe(true);
    expect(result.value).toBe("nova");
  });

  it("unwraps raw { choice } / { probability } wrappers before gating", () => {
    expect(unwrapDecisionValue({ choice: "vega" }, "nova")).toBe("vega");
    expect(unwrapDecisionValue({ probability: 0.9 }, 0)).toBe(0.9);
    expect(unwrapDecisionValue("plain", "fallback")).toBe("plain");
    expect(unwrapDecisionValue(undefined, "fallback")).toBe("fallback");
  });

  it("gates the four subjective axes end-to-end", () => {
    const axes = [
      { key: "shadcn__theme", confidence: 0.2, answer: "olive", fallback: "neutral" },
      { key: "shadcn__font", confidence: 0.31, answer: "space-grotesk", fallback: "geist" },
      { key: "shadcn__style", confidence: 0.34, answer: "rhea", fallback: "nova" },
      { key: "shadcn__baseColor", confidence: 0.1, answer: "taupe", fallback: "neutral" },
    ] as const;
    for (const axis of axes) {
      const result = applyConfidenceDefault<string>({
        answer: axis.answer,
        confidence: axis.confidence,
        fallbackValue: axis.fallback,
      });
      expect(result.defaulted).toBe(true);
      expect(result.value).toBe(axis.fallback);
    }
  });
});
