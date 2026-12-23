import { describe, expect, it } from "vitest";
import {
  destructiveActionQuestion,
  evaluateSafetyGate,
  SAFETY_GATE_THRESHOLD,
} from "../decide/safety-gate";

/** Boolean safety gate: P(true) >= threshold blocks the destructive action. */

describe("evaluateSafetyGate", () => {
  it("blocks at or above the 0.8 threshold", () => {
    expect(SAFETY_GATE_THRESHOLD).toBe(0.8);
    const blocked = evaluateSafetyGate({ action: "drop-table", probability: 0.8 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("meets or exceeds");

    const allowed = evaluateSafetyGate({ action: "drop-table", probability: 0.79 });
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toContain("below the 0.8");
  });

  it("supports custom thresholds and echoes the action", () => {
    const result = evaluateSafetyGate({ action: "delete-all", probability: 0.5, threshold: 0.3 });
    expect(result.allowed).toBe(false);
    expect(result.threshold).toBe(0.3);
    expect(result.action).toBe("delete-all");
  });

  it("rejects probabilities outside [0, 1]", () => {
    expect(() => evaluateSafetyGate({ probability: -0.1 })).toThrow(/invalid probability/);
    expect(() => evaluateSafetyGate({ probability: 1.4 })).toThrow(/invalid probability/);
    expect(() => evaluateSafetyGate({ probability: Number.NaN })).toThrow(/invalid probability/);
  });

  it("destructiveActionQuestion builds the gated boolean question", () => {
    const question = destructiveActionQuestion("drop-table", "About to drop table todos.");
    expect(question.type).toBe("boolean");
    expect(question.id).toBe("drop-table");
    expect(question.criteria.true).toContain("destructive");
    expect(question.criteria.false).toContain("safe to run");
  });
});
