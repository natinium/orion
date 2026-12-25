import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateSteps,
  CLI_BIN,
  RESULTS_DIR,
  runnerMeta,
  stats,
  WORKSPACE_ROOT,
  writeResults,
} from "../lib/poc-harness.mjs";

/**
 * Import-smoke guard for the Task 10C benchmark harness.
 *
 * Regression context: `poc-live-bench.yml` failed all 3 jobs on `main`
 * because `bench/lib/poc-harness.mjs` referenced an undefined
 * `WORKSPACE_ROOT` at module-evaluation time (`ReferenceError` before any
 * script logic ran). These tests make that exact class of bug fail the
 * regular test/lint gates immediately. The runner scripts execute `main()`
 * at import time by design (strictly live), so they are validated via
 * `node --check` here and via oxlint `no-undef` in the lint gate — never
 * imported into this suite.
 */

describe("bench harness import smoke", () => {
  it("imports cleanly and exports the documented API surface", async () => {
    const harness = await import("../lib/poc-harness.mjs");
    for (const name of [
      "CLI_BIN",
      "WORKSPACE_ROOT",
      "RESULTS_DIR",
      "requireLiveKey",
      "run",
      "stats",
      "aggregateSteps",
      "pace",
      "tempRoot",
      "cleanupDirs",
      "runnerMeta",
      "writeResults",
      "benchBaseUrl",
      "benchEnv",
      "installedShadcnComponents",
      "bootProductionServer",
      "stopTree",
      "verifyAppE2e",
      "scanEmittedCode",
    ] as const) {
      expect(harness[name], `export "${name}" must exist`).toBeDefined();
    }
  });

  it("resolves CLI_BIN to the built CLI entry inside the repo", () => {
    expect(join(WORKSPACE_ROOT, "bench", "results")).toBe(RESULTS_DIR);
    expect(CLI_BIN).toBe(join(WORKSPACE_ROOT, "packages", "cli", "dist", "bin.mjs"));
    // CI (build-and-test) always runs `pnpm build` before `pnpm test`.
    expect(existsSync(CLI_BIN), `CLI_BIN must exist on disk: ${CLI_BIN}`).toBe(true);
    expect(existsSync(join(WORKSPACE_ROOT, "packages", "cli", "src", "bin.ts"))).toBe(true);
  });

  it("points RESULTS_DIR at bench/results and writes + cleans envelopes", () => {
    expect(RESULTS_DIR.endsWith("bench/results")).toBe(true);
    const file = writeResults(".__import-smoke__.json", { smoke: true, at: 1 });
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ smoke: true, at: 1 });
    rmSync(file, { force: true });
    expect(existsSync(file)).toBe(false);
  });

  it("derives runner metadata without touching secrets", () => {
    const meta = runnerMeta();
    expect(meta.runner.node).toBe(process.versions.node);
    expect(typeof meta.runner.commit).toBe("string");
    expect(JSON.stringify(meta).toLowerCase()).not.toContain("gemini_api_key");
  });

  it("aggregates loop-step telemetry honestly (counts every call)", () => {
    const totals = aggregateSteps([
      { pass1: { inputTokens: 100, outputTokens: 0, latencyMs: 40, retries: 0 } },
      {
        pass2: { inputTokens: 200, outputTokens: 0, latencyMs: 60, retries: 1, minConfidence: 0.9 },
      },
      { completion: { inputTokens: 50, outputTokens: 0, latencyMs: 10 } },
    ]);
    expect(totals.decisionCalls).toBe(3);
    expect(totals.inputTokens).toBe(350);
    expect(totals.outputTokens).toBe(0);
    expect(totals.latencyMs).toBe(110);
    expect(totals.retries).toBe(1);
    expect(totals.minConfidence).toBe(0.9);
    expect(totals.estPaidCostUsd).toBeCloseTo((350 / 1_000_000) * 0.1, 6);
  });

  it("stats computes honest p50/p95/mean over samples", () => {
    const s = stats([10, 20, 30, 40, 100]);
    expect(s.n).toBe(5);
    expect(s.meanMs).toBe(40);
    expect(s.p50Ms).toBe(30);
    expect(s.p95Ms).toBe(100);
  });
});

describe("bench runner scripts", () => {
  const runners = [
    "run-cli-bench.mjs",
    "run-decision-scaling.mjs",
    "run-live-3style.mjs",
    "run-poc-ab.mjs",
  ];

  it.each(runners)("passes `node --check` syntax validation (%s)", (runner) => {
    const path = `${WORKSPACE_ROOT}/bench/${runner}`;
    expect(existsSync(path)).toBe(true);
    const check = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
    expect(check.status, `node --check ${runner} failed:\n${check.stderr ?? check.stdout}`).toBe(0);
  });
});
