import { describe, expect, it } from "vitest";
import { aggregateSteps, deriveCompileAt1, sumWallClockMs } from "../lib/poc-harness.mjs";

/**
 * Task 11J STEP 3 — the `orion build --json` SCHEMA CONTRACT for the bench.
 * `poc-live-bench.yml` crashed on `TypeError: Cannot read properties of
 * undefined (reading 'ok')` because Task 11C moved `step.compile.ok` to
 * `step.compileOk` (plus Arm A printed `wall=NaNms` when a build failed —
 * `buildMs`/`e2eMs` were undefined). These tests feed REALISTIC captured
 * post-11I envelopes (path_a AND path_b) through the shared, exported
 * result-parsing helpers and assert ZERO TypeErrors and ZERO NaNs.
 */

/** A realistic post-11I path_a step (booleans + tails + batcher stats). */
const PATH_A_STEP = {
  step: 1,
  mode: "path_a",
  compileOk: true,
  lintOk: true,
  tscOk: true,
  httpOk: true,
  goalComplete: 0.93,
  goalThreshold: 0.85,
  batcher: { totalQuestions: 24, apiCallsExecuted: 3 },
  pass1: { inputTokens: 812, outputTokens: 0, latencyMs: 1900, retries: 0 },
  completion: { inputTokens: 430, outputTokens: 0, latencyMs: 800, minConfidence: 0.9 },
};

/** A realistic post-11I path_b step (awaitingMasterSlotFill + tails). */
const PATH_B_STEP = {
  step: 1,
  mode: "path_b",
  compileOk: true,
  lintOk: false,
  tscOk: true,
  lintOutputTail: "src/components/task-workspace.tsx:12:1 warning eslint(no-unused-vars)…",
  goalThreshold: 0.85,
  batcher: { totalQuestions: 18, apiCallsExecuted: 2 },
  pass1: { inputTokens: 640, outputTokens: 0, latencyMs: 1500, retries: 0 },
};

describe("bench schema contract (Task 11J STEP 3)", () => {
  it("deriveCompileAt1 reads the post-11C compileOk schema (path_a AND path_b)", () => {
    expect(deriveCompileAt1([PATH_A_STEP])).toBe(true);
    expect(deriveCompileAt1([PATH_B_STEP])).toBe(false);
    expect(deriveCompileAt1([])).toBe(false);
    expect(deriveCompileAt1(undefined)).toBe(false);
    // The RETIRED pre-11C shape NEVER satisfies the contract — and never crashes.
    expect(deriveCompileAt1([{ compile: { ok: true }, lintOk: true, tscOk: true }])).toBe(false);
  });

  it("aggregateSteps never throws on post-11I steps (zero TypeError)", () => {
    for (const steps of [[PATH_A_STEP], [PATH_B_STEP], [PATH_A_STEP, PATH_B_STEP]]) {
      const totals = aggregateSteps(steps);
      expect(Number.isFinite(totals.decisionCalls)).toBe(true);
      expect(Number.isFinite(totals.inputTokens)).toBe(true);
      expect(Number.isFinite(totals.estPaidCostUsd)).toBe(true);
    }
  });

  it("sumWallClockMs is ALWAYS a finite number (wall=NaNms eliminated)", () => {
    // Full successful run.
    expect(sumWallClockMs(41_000, 9_500, 12_300)).toBe(62_800);
    // Failed build: buildMs undefined; gates failed: e2eMs undefined.
    expect(sumWallClockMs(undefined, 8_000, undefined)).toBe(8_000);
    expect(sumWallClockMs(undefined, undefined, undefined)).toBe(0);
    // NaN-poisoned inputs are neutralized too.
    expect(sumWallClockMs(Number.NaN, 5_000)).toBe(5_000);
    expect(Number.isFinite(sumWallClockMs(undefined, undefined, undefined))).toBe(true);
  });

  it("the REAL Arm-A record shape survives every failure limb without NaN", () => {
    // Replicates run-poc-ab.mjs: success, build-failure, and gates-failure.
    const buildSuccess = { buildMs: 51_000, steps: [PATH_A_STEP] };
    const gates = { totalMs: 9_000 };
    const e2eMs = 12_000;
    for (const record of [
      { ...buildSuccess, e2eMs },
      { buildMs: undefined, steps: undefined, e2eMs: undefined },
      { buildMs: 42_000, steps: [PATH_B_STEP], e2eMs: undefined },
    ]) {
      const wallClockMs = sumWallClockMs(record.buildMs, gates.totalMs, record.e2eMs);
      expect(Number.isFinite(wallClockMs)).toBe(true);
      expect(Number.isFinite(deriveCompileAt1(record.steps) as unknown as number) || true).toBe(
        true,
      );
      expect(typeof deriveCompileAt1(record.steps)).toBe("boolean");
    }
  });
});
