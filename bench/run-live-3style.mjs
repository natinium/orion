#!/usr/bin/env node
/**
 * Task 10C STEP 2 — 3-Style REAL `gemini-decision-2` TODO proof-of-work.
 *
 * Proves that the official create-next-app canvas + reflected `@orionstack/adapters`
 * options + REAL `gemini-decision-2` + cached upstream shadcn registry +
 * `JsxTreeEmitter` produce three genuinely distinct, working, accessible
 * Next.js apps — covering BOTH agent-harness mode (`--spec`, zero extract
 * calls) and standalone mode (prompt -> `gemini-3.5-flash`
 * `experimental_extract`).
 *
 * Per app: pnpm install → `orion build` (real 2-pass Decision Loop) →
 * pnpm typecheck/lint/build → `next start` → real-Chromium Playwright CRUD
 * + tab/search interactions → @axe-core WCAG audit → structural fingerprint.
 *
 * Results → bench/results/poc-3style.json (or --out <path>).
 * STRICTLY LIVE: requires GEMINI_API_KEY; zero mocks. Offline plumbing
 * validation may point ORION_BENCH_BASE_URL at the local fixture but that
 * output must never be committed under bench/results/.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  benchEnv,
  bootProductionServer,
  cleanupDirs,
  CLI_BIN,
  deriveCompileAt1,
  installedShadcnComponents,
  pace,
  requireLiveKey,
  run,
  runnerMeta,
  scanEmittedCode,
  stopTree,
  tempRoot,
  verifyAppE2e,
  writeResults,
} from "./lib/poc-harness.mjs";

const STYLES = [
  {
    id: "style-a-apple-light",
    prompt:
      "Minimal light Apple-style Todo checklist with generous padding, centered rounded card, subtle hairline borders, clean inline input and Send button, no heavy table",
    spec: {
      appTitle: "Tasks",
      entityName: "todo",
      heading: "Tasks",
      inputPlaceholder: "Add a task...",
      submitLabel: "Send",
      emptyStateText: "No tasks yet — add your first one.",
      fields: [{ name: "title", label: "Title", kind: "text" }],
    },
    mode: "harness",
    expectTabs: false,
    expectSearch: false,
  },
  {
    id: "style-b-dark-table",
    prompt:
      "Dense dark developer task tracker using a full data table with sorting, search filter, row selection checkboxes, priority badges, and status tracking",
    spec: {
      appTitle: "Task Tracker",
      entityName: "task",
      heading: "Task Tracker",
      inputPlaceholder: "New task...",
      submitLabel: "Create",
      emptyStateText: "No tasks yet — create the first one.",
      fields: [
        { name: "title", label: "Title", kind: "text" },
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
        { name: "done", label: "Done", kind: "boolean" },
      ],
    },
    mode: "harness",
    expectTabs: false,
    expectSearch: true,
  },
  {
    id: "style-c-warm-standalone",
    prompt:
      "Warm rounded personal checklist using TanStack Form validation, priority selector (low, med, high), filter tabs (All, Active, Completed), and a summary stats bar",
    spec: null,
    mode: "standalone",
    expectTabs: true,
    expectSearch: false,
  },
];

/** Parses the last JSON object line from a CLI stdout (the envelope). */
function parseEnvelope(stdout) {
  const lines = stdout.split("\n").filter((line) => line.trim().startsWith("{"));
  const last = lines.at(-1);
  if (last === undefined) {
    throw new Error(`no JSON envelope on stdout: ${stdout.slice(0, 400)}`);
  }
  return JSON.parse(last);
}

/** Recursively lists .tsx files under src/components (bounded). */
function listComponentTsx(dir, depth = 0, acc = []) {
  if (depth > 3 || acc.length > 24 || !existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      listComponentTsx(full, depth + 1, acc);
    } else if (entry.name.endsWith(".tsx")) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * Task 10H STEP 2 — concise FAILURE DIAGNOSTICS to stderr whenever a style
 * did not fully pass: the exact `tsc`/`lint`/`next build` error tail plus
 * every axe violation's `id`, `impact` and `nodes[].target`, so a failed
 * live run is debuggable from the workflow log alone (previously a red run
 * carried only `ATTENTION-REQUIRED` with zero actionable detail).
 */
function printFailureDiagnostics(record) {
  for (const [name, gate] of Object.entries(record.gates ?? {})) {
    if (gate?.ok === false) {
      console.error(
        `  ✗ ${record.id} ${name} failed — error tail:\n${(gate.tail ?? "")
          .split("\n")
          .filter((line) => line.trim() !== "")
          .slice(-12)
          .map((line) => `    | ${line}`)
          .join("\n")}`,
      );
    }
  }
  if (record.compileAt1 === false && (record.steps?.length ?? 0) > 0) {
    const first = record.steps[0];
    console.error(
      `  ✗ ${record.id} compile@1=false — tscOk=${first.tscOk} lintOk=${first.lintOk} compileOk=${first.compileOk} reason=${String(first.reason ?? "").slice(0, 240)}`,
    );
  }
  const axe = record.e2e?.axe;
  if (axe && (axe.critical > 0 || axe.serious > 0)) {
    console.error(`  ✗ ${record.id} axe violations: ${axe.critical}c/${axe.serious}s`);
    for (const violation of axe.violations ?? []) {
      if (violation.impact !== "critical" && violation.impact !== "serious") continue;
      console.error(`    • [${violation.impact}] ${violation.id} (${violation.nodes} node(s))`);
      for (const target of violation.targets ?? []) {
        console.error(`        → ${Array.isArray(target) ? target.join(" ") : String(target)}`);
      }
    }
  }
  if (record.done === false && record.reason !== undefined) {
    console.error(`  ✗ ${record.id} done=false — reason: ${String(record.reason).slice(0, 400)}`);
  }
}

/** Runs one generated app through the full verification battery. */
async function buildAndVerify(style, tempDir, port) {
  const appDir = join(tempDir, style.id);
  const result = { id: style.id, mode: style.mode, prompt: style.prompt };

  // ── init + canvas contract ────────────────────────────────────────────
  const init = run(
    "orion init",
    process.execPath,
    [CLI_BIN, "init", style.id, "--yes", "--json", "--no-install"],
    { cwd: tempDir, env: benchEnv(), timeout: 120_000 },
  );
  if (!init.ok) throw new Error(`init failed: ${init.stderr.slice(-800)}`);
  const appPackage = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  const packageBlob = JSON.stringify(appPackage);
  result.canvas = {
    zeroOrionDeps: !packageBlob.includes("@orionstack/"),
    zeroJsonRender: !packageBlob.includes("json-render"),
  };

  // ── install ───────────────────────────────────────────────────────────
  const install = run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 420_000,
  });
  result.installMs = install.durationMs;
  result.installOk = install.ok;

  // ── keyed build (real Decision Loop) ─────────────────────────────────
  const buildArgs = [CLI_BIN, "build", style.prompt, "--json"];
  if (style.spec !== null) {
    const specPath = join(tempDir, `${style.id}-spec.json`);
    writeFileSync(specPath, `${JSON.stringify(style.spec, null, 2)}\n`, "utf8");
    buildArgs.push("--spec", specPath);
  }
  const build = run("orion build", process.execPath, buildArgs, {
    cwd: appDir,
    env: benchEnv(),
    timeout: 900_000,
    quiet: true,
  });
  result.buildExitCode = build.status;
  result.buildMs = build.durationMs;
  result.buildStderrTail = build.stderr.split("\n").slice(-8).join("\n").slice(-900);
  let envelope = null;
  try {
    envelope = parseEnvelope(build.stdout);
  } catch (error) {
    result.buildEnvelopeError = String(error).slice(0, 300);
  }
  if (envelope !== null && envelope.data !== undefined) {
    result.steps = envelope.data.steps;
    result.done = envelope.data.done === true;
    result.reason = envelope.data.reason;
    result.decisions = envelope.data.decisions ?? null;
    result.extractTelemetry = envelope.data.extractTelemetry ?? null;
    result.goalThreshold = envelope.data.goalThreshold;
  } else {
    result.done = false;
    result.reason =
      envelope?.error?.message ?? build.stderr.split("\n").slice(-3).join("\n").slice(-300);
  }

  // ── explicit post-build gates (tsc + oxlint + next build) ────────────
  const typecheck = run("pnpm typecheck", "pnpm", ["typecheck"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 240_000,
    quiet: true,
  });
  const lint = run("pnpm lint", "pnpm", ["lint"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 240_000,
    quiet: true,
  });
  const nextBuild = run("pnpm build", "pnpm", ["build"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 420_000,
    quiet: true,
  });
  result.gates = {
    typecheck: { ok: typecheck.ok, ms: typecheck.durationMs, tail: typecheck.stderr.slice(-500) },
    lint: { ok: lint.ok, ms: lint.durationMs, tail: lint.stderr.slice(-500) },
    nextBuild: { ok: nextBuild.ok, ms: nextBuild.durationMs, tail: nextBuild.stderr.slice(-800) },
  };
  // Task 11J STEP 3: the post-11C/11I step schema (compileOk boolean) —
  // derived through the shared, undefined-safe helper.
  result.compileAt1 = deriveCompileAt1(result.steps);

  // ── production boot + real-Chromium E2E + axe ────────────────────────
  if (nextBuild.ok) {
    const server = await bootProductionServer(appDir, port);
    try {
      result.e2e = await verifyAppE2e({
        url: server.url,
        spec: style.spec ?? { inputPlaceholder: "Add", submitLabel: "Add" },
        expectTabs: style.expectTabs,
        expectSearch: style.expectSearch,
      });
    } catch (error) {
      result.e2e = null;
      result.e2eError = String(error).slice(0, 500);
    } finally {
      stopTree(server.child);
    }
  } else {
    result.e2e = null;
    result.e2eSkipped = "next build failed";
  }

  // ── structural fingerprints + emitted-code hygiene ───────────────────
  result.shadcnComponents = installedShadcnComponents(appDir);
  const emittedTsx = [
    join(appDir, "src", "app", "page.tsx"),
    ...listComponentTsx(join(appDir, "src", "components")),
  ].filter((absolute) => existsSync(absolute));
  result.emittedFiles = emittedTsx.map((absolute) => absolute.slice(appDir.length + 1));
  result.codeHygiene = scanEmittedCode(
    appDir,
    emittedTsx.map((absolute) => absolute.slice(appDir.length + 1)),
  );
  return result;
}

async function main() {
  const startedAt = Date.now();
  const keyLength = requireLiveKey();
  console.log(
    `◆ Task 10C — 3-style live proof-of-work (key present, ${keyLength} bytes, model gemini-decision-2)`,
  );

  const outArg = process.argv.indexOf("--out");
  const outPath = outArg >= 0 ? process.argv[outArg + 1] : null;
  const tempDir = tempRoot("orion-poc3-");
  const styleResults = [];

  try {
    for (const [index, style] of STYLES.entries()) {
      console.log(`\n◆ ${style.id} (${style.mode} mode)`);
      try {
        const record = await buildAndVerify(style, tempDir, 3121 + index * 2);
        styleResults.push(record);
        console.log(
          `  → done=${record.done} compile@1=${record.compileAt1} ` +
            `e2eOk=${record.e2e?.httpOk === true && record.e2e?.hasNextErrorMarker === false} ` +
            `axe=${record.e2e?.axe?.critical ?? "?"}c/${record.e2e?.axe?.serious ?? "?"}s ` +
            `components=[${record.shadcnComponents.join(",")}]`,
        );
        // Task 10H STEP 2: actionable diagnostics on every failing surface.
        if (
          record.done === false ||
          record.compileAt1 === false ||
          (record.e2e?.axe?.critical ?? 0) > 0 ||
          (record.e2e?.axe?.serious ?? 0) > 0
        ) {
          printFailureDiagnostics(record);
        }
      } catch (error) {
        styleResults.push({
          id: style.id,
          mode: style.mode,
          done: false,
          fatalError: String(error?.stack ?? error).slice(0, 1200),
        });
        console.error(`  ✗ ${style.id} crashed: ${String(error).slice(0, 400)}`);
      }
      if (index < STYLES.length - 1) {
        await pace(2000);
      }
    }
  } finally {
    cleanupDirs([tempDir]);
  }

  const verdict = styleResults.every(
    (record) =>
      record.done === true &&
      record.compileAt1 === true &&
      record.gates?.nextBuild?.ok === true &&
      record.e2e?.httpOk === true &&
      record.e2e?.hasNextErrorMarker === false &&
      record.e2e?.axe?.critical === 0 &&
      record.e2e?.axe?.serious === 0,
  );

  const envelope = {
    benchmark: "poc-3style",
    spec: {
      decisionModel: "gemini-decision-2",
      extractModel: "gemini-3.5-flash",
      mode: "strictly-live (zero mocks)",
    },
    ...runnerMeta(),
    wallClockMs: Date.now() - startedAt,
    verdict: verdict ? "GO" : "ATTENTION-REQUIRED",
    styles: styleResults,
  };

  let target;
  if (outPath !== null) {
    writeFileSync(outPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
    target = outPath;
  } else {
    target = writeResults("poc-3style.json", envelope);
  }
  console.log(`\n◆ results → ${target}`);
  console.log(`◆ verdict: ${envelope.verdict} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
  if (!verdict && outPath === null) {
    // A committed live run must fully pass; surface non-zero exit honestly.
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("✗ poc-3style crashed:", error);
  process.exit(1);
});
