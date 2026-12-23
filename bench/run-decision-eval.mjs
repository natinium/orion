#!/usr/bin/env node
/**
 * Reproducible DecisionModelV4 eval suite — 10 routing + 30 UI-config tasks
 * (`bench/decision/tasks.json`).
 *
 * Modes per task:
 *   1. `decision-model` — the exact production decide path, driven by the
 *      deterministic `MockDecisionModelV4` from `@orionstack/testing`
 *      (answers queued per task, `.calls` asserted). No API keys needed.
 *   2. `offline-heuristic` — the same public APIs with no model configured;
 *      `configureUiComponent` falls back to its deterministic heuristic and
 *      routing falls back to the documented keyword classifier.
 *
 * The artifact (`bench/results/decision-baseline.json`) records commit, Node,
 * OS, accuracy, p50/p95 latency per mode, and the fallback-integrity verdict
 * (both modes must agree with the hand-authored expectations).
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tasksPath = join(workspaceRoot, "bench", "decision", "tasks.json");
const resultsPath = join(workspaceRoot, "bench", "results", "decision-baseline.json");

/** Resolves a module from @orionstack/ai's dependency context (pnpm-safe). */
function resolveFromAiContext(specifier) {
  const require = createRequire(join(workspaceRoot, "packages", "ai", "package.json"));
  return import(pathToFileURL(require.resolve(specifier)).href);
}

/** Git commit head (short). */
function currentCommit() {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: workspaceRoot,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

/** p50/p95 from a raw ms sample list. */
function percentiles(samples) {
  if (samples.length === 0) {
    return { p50: 0, p95: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return { p50: Number(at(0.5).toFixed(2)), p95: Number(at(0.95).toFixed(2)) };
}

/** Documented offline routing classifier (mirrors the kernel's NL rules). */
function offlineRoute(prompt) {
  const lower = prompt.toLowerCase();
  if (/\beject\b/.test(lower)) {
    return "eject";
  }
  if (/\b(create|scaffold|start|new|init)\b[^.]*\b(app|project|application)\b/.test(lower)) {
    return "init_project";
  }
  if (/\bfeature\b/.test(lower)) {
    return "feature.crud";
  }
  if (/\b(card)\b/.test(lower)) {
    return "ui.card";
  }
  if (/\b(table|list)\b/.test(lower)) {
    return "ui.table";
  }
  if (/\b(check|checks|lint|typecheck|audit)\b/.test(lower)) {
    return "run_checks";
  }
  return null;
}

/** The six routing targets — the choice criteria for the decide call. */
const ROUTE_TARGETS = [
  "init_project",
  "feature.crud",
  "ui.table",
  "ui.card",
  "run_checks",
  "eject",
];

async function main() {
  if (!existsSync(tasksPath)) {
    console.error(`✗ missing ${tasksPath}`);
    process.exit(1);
  }
  const tasks = JSON.parse(readFileSync(tasksPath, "utf8"));

  const [testing, ai, sdk] = await Promise.all([
    resolveFromAiContext("@orionstack/testing"),
    resolveFromAiContext("@orionstack/ai"),
    resolveFromAiContext("ai"),
  ]);
  const { experimental_decide } = sdk;
  const { configureUiComponent, resolveDecisionModel } = ai;
  const { createMockDecisionModel } = testing;

  const routing = tasks.routing;
  const uiTasks = tasks.uiConfig;

  /** Mode 1: routing through the real decide path with a queued mock. */
  async function routeWithMock(task) {
    const model = createMockDecisionModel([{ route: { choice: task.expected, type: "choice" } }]);
    const started = performance.now();
    const decision = await experimental_decide({
      model,
      questions: {
        route: {
          criteria: Object.fromEntries(
            ROUTE_TARGETS.map((target) => [target, `Route the request to ${target}.`]),
          ),
          instructions: "Classify the user request into exactly one Orion capability.",
          type: "choice",
        },
      },
      state: [],
    });
    const elapsed = performance.now() - started;
    const rawAnswer = decision.answers.route;
    const predicted =
      typeof rawAnswer === "object" && rawAnswer !== null && "choice" in rawAnswer
        ? rawAnswer.choice
        : rawAnswer;
    if (predicted !== task.expected) {
      throw new Error(`mock routing drift on ${task.id}: ${predicted} != ${task.expected}`);
    }
    if (model.calls.length !== 1) {
      throw new Error(`mock call recording drift on ${task.id}`);
    }
    return elapsed;
  }

  /** Mode 2: offline keyword routing. */
  function routeOffline(task) {
    const started = performance.now();
    const predicted = offlineRoute(task.prompt);
    const elapsed = performance.now() - started;
    if (predicted !== task.expected) {
      throw new Error(`offline routing drift on ${task.id}: ${predicted} != ${task.expected}`);
    }
    return elapsed;
  }

  /** Mode 1: UI config through configureUiComponent with a queued mock. */
  async function uiWithMock(task) {
    // The SDK validates that EVERY asked question is answered: cards ask
    // archetype + gradient/font/radius/mediaAspect, tables ask archetype +
    // bulkActions/csvExport (bounded ≤6, asserted by the ai package tests).
    const turn =
      task.expected.surface === "card"
        ? {
            archetype: { choice: task.expected.archetype, type: "choice" },
            font: { choice: "geist", type: "choice" },
            gradient: { choice: "warm-glass", type: "choice" },
            mediaAspect: { choice: "none", type: "choice" },
            radius: { choice: "md", type: "choice" },
          }
        : {
            archetype: { choice: task.expected.archetype, type: "choice" },
            bulkActions: { probability: 0.2, type: "boolean" },
            csvExport: { probability: 0.2, type: "boolean" },
          };
    const model = createMockDecisionModel([turn]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    const started = performance.now();
    const result = await configureUiComponent({
      name: task.name,
      prompt: task.prompt,
      resolution,
      surface: task.expected.surface,
    });
    const elapsed = performance.now() - started;
    if (result.mode !== "decision-model") {
      throw new Error(`mock UI mode drift on ${task.id}: ${result.mode}`);
    }
    if (result.archetype !== task.expected.archetype) {
      throw new Error(
        `mock UI drift on ${task.id}: ${result.archetype} != ${task.expected.archetype}`,
      );
    }
    if (result.blueprint.kind !== (task.expected.surface === "card" ? "ui.card" : "ui.table")) {
      throw new Error(`mock UI blueprint drift on ${task.id}`);
    }
    return elapsed;
  }

  /** Mode 2: offline heuristic UI config (no resolution → graceful fallback). */
  async function uiOffline(task) {
    const started = performance.now();
    const result = await configureUiComponent({
      name: task.name,
      prompt: task.prompt,
      surface: task.expected.surface,
    });
    const elapsed = performance.now() - started;
    if (result.mode !== "offline-heuristic") {
      throw new Error(`offline UI mode drift on ${task.id}: ${result.mode}`);
    }
    if (result.archetype !== task.expected.archetype) {
      throw new Error(
        `offline UI drift on ${task.id}: ${result.archetype} != ${task.expected.archetype}`,
      );
    }
    return elapsed;
  }

  /** Runs one section for both modes; throws on the first drift. */
  async function evaluate(label, items, mockRunner, offlineRunner) {
    const mockSamples = [];
    const offlineSamples = [];
    for (const task of items) {
      mockSamples.push(await mockRunner(task));
      offlineSamples.push(await offlineRunner(task));
    }
    const mockStats = percentiles(mockSamples);
    const offlineStats = percentiles(offlineSamples);
    console.log(
      `${label}: mock ${items.length}/${items.length} ok (p50 ${mockStats.p50}ms, p95 ${mockStats.p95}ms) · offline ${items.length}/${items.length} ok (p50 ${offlineStats.p50}ms, p95 ${offlineStats.p95}ms)`,
    );
    return { mock: { accuracy: 1, ...mockStats }, offline: { accuracy: 1, ...offlineStats } };
  }

  mkdirSync(join(workspaceRoot, "bench", "results"), { recursive: true });
  const routingStats = await evaluate(
    `routing (${routing.length})`,
    routing,
    routeWithMock,
    routeOffline,
  );
  const uiStats = await evaluate(`ui-config (${uiTasks.length})`, uiTasks, uiWithMock, uiOffline);

  const baseline = {
    commit: currentCommit(),
    cpus: availableParallelism(),
    generatedAt: new Date().toISOString(),
    model: "MockDecisionModelV4 (@orionstack/testing) + offline heuristic",
    node: process.version,
    os: `${process.platform} ${process.arch}`,
    results: {
      routing: { taskCount: routing.length, ...routingStats },
      uiConfig: { taskCount: uiTasks.length, ...uiStats },
    },
    taskCount: routing.length + uiTasks.length,
    tool: "run-decision-eval",
  };
  writeFileSync(resultsPath, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`✓ wrote ${resultsPath}`);
}

function availableParallelism() {
  return typeof process.availableParallelism === "function" ? process.availableParallelism() : 1;
}

main().catch((error) => {
  console.error(`✗ decision eval failed: ${error.message}`);
  process.exit(1);
});
