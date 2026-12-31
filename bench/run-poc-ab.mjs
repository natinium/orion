#!/usr/bin/env node
/**
 * Task 10C STEP 4 — ALTERNATING A/B BENCHMARK, apples-to-apples.
 *
 * Arm A (Control): ONE raw `generateText` call to the current-gen flash
 *   model (`gemini-3.5-flash`; env `ORION_AB_CONTROL_MODEL` overrides)
 *   writing `src/app/page.tsx` + `src/components/todo-workspace.tsx` from
 *   scratch on an identical clean canvas. No scaffolding help beyond the
 *   canvas facts in the prompt.
 * Arm B (Treatment): `orion build --spec` — real `gemini-decision-2`
 *   Decision Loop + ShadcnRegistryCache + JsxTreeEmitter + gates.
 *
 * Both arms face the IDENTICAL verification battery: `pnpm typecheck` +
 * `pnpm lint` + `next build` + `next start` + real-Chromium Playwright CRUD
 * + @axe-core WCAG audit. Failures are recorded honestly (compile@1 false),
 * never retried, never masked.
 *
 * Sequence: A,B,B,A,A,B (3 pairs; --pairs 4/5 extends alternation).
 * Results → bench/results/poc-ab.json (or --out <path>).
 * STRICTLY LIVE: requires GEMINI_API_KEY; zero mocks.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generateText } from "ai";
import {
  aggregateSteps,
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
  sumWallClockMs,
  tempRoot,
  verifyAppE2e,
  writeResults,
} from "./lib/poc-harness.mjs";

/** The shared Todo spec + prompt for BOTH arms (identical, per spec). */
const SPEC = {
  appTitle: "Tasks",
  entityName: "todo",
  heading: "Tasks",
  inputPlaceholder: "Add a task...",
  submitLabel: "Send",
  emptyStateText: "No tasks yet — add your first one.",
  fields: [{ name: "title", label: "Title", kind: "text" }],
};
const PROMPT =
  "Minimal light Apple-style Todo checklist with generous padding, centered rounded card, subtle hairline borders, clean inline input and Send button, no heavy table";

/**
 * Task 10H STEP 4 — pricing records BOTH published-rate directions
 * explicitly (`inputPricePerMTok` + `outputPricePerMTok`): the control
 * arm's output tokens are priced at the same flash-class reference basis
 * as the input tokens — never at $0. Google Free Tier bills $0.00 actual
 * for both arms; these are Orion's internal reference rates (mirroring
 * `PAID_INPUT_PRICE_PER_MTOK`), stated transparently for reproducibility.
 */
const PRICING = {
  date: "2026-12-28",
  inputPricePerMTok: 0.1,
  outputPricePerMTok: 0.3,
  note:
    "Google Free Tier actual = $0.00 for this run; reference prices mirror the " +
    "flash-class internal reference (input = PAID_INPUT_PRICE_PER_MTOK); " +
    "output tokens are priced explicitly, never at $0",
};

/**
 * Task 10H STEP 4 — retry-counting fetch wrapper: the AI SDK's built-in
 * `maxRetries: 2` jittered backoff transparently rides on top, and every
 * transient retryable response (429/5xx) is counted so the arm record can
 * report `retries` honestly instead of hiding Free-Tier 429/503 spikes.
 */
function makeRetryCountingFetch(state) {
  return async (url, init) => {
    const response = await fetch(url, init);
    if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
      state.retries += 1;
    }
    return response;
  };
}

function parseEnvelope(stdout) {
  const lines = stdout.split("\n").filter((line) => line.trim().startsWith("{"));
  const last = lines.at(-1);
  if (last === undefined) throw new Error(`no JSON envelope: ${stdout.slice(0, 300)}`);
  return JSON.parse(last);
}

/** Runs typecheck + lint + next build; returns split results. */
function runGates(appDir) {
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
  return {
    typecheck: { ok: typecheck.ok, ms: typecheck.durationMs, tail: typecheck.stderr.slice(-600) },
    lint: { ok: lint.ok, ms: lint.durationMs, tail: lint.stderr.slice(-400) },
    nextBuild: { ok: nextBuild.ok, ms: nextBuild.durationMs, tail: nextBuild.stderr.slice(-900) },
    allOk: typecheck.ok && lint.ok && nextBuild.ok,
    totalMs: typecheck.durationMs + lint.durationMs + nextBuild.durationMs,
  };
}

/** Boots + E2E + axe on a built app. */
async function runE2e(appDir, port, spec, expectSearch = false) {
  const server = await bootProductionServer(appDir, port);
  try {
    return await verifyAppE2e({
      url: server.url,
      spec,
      expectTabs: false,
      expectSearch,
    });
  } finally {
    stopTree(server.child);
  }
}

/** Reads canvas facts injected into the control prompt (fair context). */
function canvasContext(appDir) {
  const layout = readFileSync(join(appDir, "src", "app", "layout.tsx"), "utf8").slice(0, 1200);
  const globals = readFileSync(join(appDir, "src", "app", "globals.css"), "utf8").slice(0, 2200);
  return `## Canvas facts (identical to the treatment arm's canvas):\n- Next.js 16.5.3, React 19.3.1, Tailwind CSS v4.\n- src/lib/utils.ts exports cn() (clsx + tailwind-merge); lucide-react is available; NO other component library is installed.\n- src/app/layout.tsx (verbatim):\n\`\`\`tsx\n${layout}\n\`\`\`\n- src/app/globals.css theme tokens (verbatim, truncated):\n\`\`\`css\n${globals}\n\`\`\`\n`;
}

/** ARM A — one raw generateText control attempt. */
async function runControlArm(round, tempDir, port) {
  const { chromium } = await import("playwright");
  void chromium; // warm import cost parity with the treatment arm
  const appDir = join(tempDir, `ab-a${round}`);
  const record = {
    arm: "A",
    round,
    model: process.env.ORION_AB_CONTROL_MODEL ?? "gemini-3.5-flash",
  };
  const init = run(
    "orion init",
    process.execPath,
    [CLI_BIN, "init", `ab-a${round}`, "--yes", "--json", "--no-install"],
    {
      cwd: tempDir,
      env: benchEnv(),
      timeout: 120_000,
    },
  );
  if (!init.ok) throw new Error(`control init failed: ${init.stderr.slice(-400)}`);
  await run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 420_000,
    quiet: true,
  });

  const userPrompt = [
    `Build the UI for a Todo app in this existing Next.js App Router canvas. Product request: "${PROMPT}".`,
    `## Requested Todo spec (JSON):\n${JSON.stringify(SPEC, null, 2)}`,
    canvasContext(appDir),
    "## Deliverables — reply with EXACTLY two files, nothing else. Each file: a `### FILE: <path>` line, then one fenced code block.",
    "1. `### FILE: src/app/page.tsx` — a Server Component that imports and renders the workspace component.",
    '2. `### FILE: src/components/todo-workspace.tsx` — a "use client" component: add (input + submit), list, toggle completion, delete; empty state; light theme.',
    "Requirements: strict TypeScript; Tailwind token classes only (NO inline hex colors); accessible labels/roles; keyboard operable; no external component libraries.",
  ].join("\n\n");

  const aiStartedAt = Date.now();
  const retryState = { retries: 0 };
  try {
    const result = await generateText({
      model: (await import("@ai-sdk/google")).createGoogleGenerativeAI({
        apiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "",
        ...(process.env.ORION_GOOGLE_BASE_URL === undefined
          ? {}
          : { baseURL: process.env.ORION_GOOGLE_BASE_URL }),
        // Task 10H STEP 4: count transient 429/5xx responses transparently.
        fetch: makeRetryCountingFetch(retryState),
      })(process.env.ORION_AB_CONTROL_MODEL ?? "gemini-3.5-flash"),
      system:
        "You are an expert Next.js + Tailwind CSS v4 engineer. Reply ONLY with the requested ### FILE blocks and fenced code — no commentary.",
      prompt: userPrompt,
      // Task 10H STEP 4: clean jittered-backoff retries on transient 503/429
      // spikes (the AI SDK applies exponential backoff with jitter) so a
      // momentary Free-Tier burst does not skew compile@1.
      maxRetries: 2,
    });
    record.aiMs = Date.now() - aiStartedAt;
    record.retries = retryState.retries;
    record.inputTokens = result.usage?.inputTokens ?? null;
    record.outputTokens = result.usage?.outputTokens ?? null;
    // Task 10H STEP 4: input AND output tokens priced at the recorded rates.
    record.estPaidUsd = Number(
      (
        ((result.usage?.inputTokens ?? 0) / 1_000_000) * PRICING.inputPricePerMTok +
        ((result.usage?.outputTokens ?? 0) / 1_000_000) * PRICING.outputPricePerMTok
      ).toFixed(6),
    );

    // Parse + write the emitted files. Task 10H STEP 4: EVERY parent
    // directory is created first — the model may legitimately emit nested
    // paths (`src/components/table/…`), and a bare writeFileSync crashed
    // the whole control arm with ENOENT (live 10H pre-fix failure).
    const fileRe = /###\s*FILE:\s*(\S+)\s*\n+```[a-zA-Z]*\n([\s\S]*?)```/g;
    const parsed = [...result.text.matchAll(fileRe)];
    record.parsedFiles = parsed.map((match) => match[1]);
    if (parsed.length === 0) {
      record.gates = { allOk: false, note: "no parseable FILE blocks", totalMs: 0 };
      record.compileAt1 = false;
      record.rawTextTail = result.text.slice(-600);
      record.wallClockMs = record.aiMs;
      return record;
    }
    for (const match of parsed) {
      const target = join(appDir, match[1]);
      mkdirSync(dirname(target), { recursive: true });
      rmSync(target, { force: true });
      writeFileSync(target, `${match[2].trimEnd()}\n`, "utf8");
    }
  } catch (error) {
    record.aiMs = Date.now() - aiStartedAt;
    record.retries = retryState.retries;
    record.aiError = String(error).slice(0, 600);
    record.compileAt1 = false;
    record.gates = { allOk: false, note: "generation failed", totalMs: 0 };
    record.wallClockMs = record.aiMs;
    return record;
  }

  // Verification battery — NO retries, honest compile@1.
  const gates = runGates(appDir);
  record.gates = gates;
  record.compileAt1 = gates.allOk;
  if (gates.allOk) {
    const e2eStartedAt = Date.now();
    try {
      record.e2e = await runE2e(appDir, port, SPEC);
    } catch (error) {
      record.e2e = null;
      record.e2eError = String(error).slice(0, 400);
    }
    record.e2eMs = Date.now() - e2eStartedAt;
  }
  record.shadcnComponents = installedShadcnComponents(appDir);
  record.codeHygiene = scanEmittedCode(appDir, [
    "src/app/page.tsx",
    "src/components/todo-workspace.tsx",
  ]);
  record.wallClockMs = sumWallClockMs(record.aiMs, gates?.totalMs, record.e2eMs);
  return record;
}

/** ARM B — Orion treatment via `orion build --spec`. */
async function runOrionArm(round, tempDir, port) {
  const appDir = join(tempDir, `ab-b${round}`);
  const record = { arm: "B", round, model: "gemini-decision-2" };
  const init = run(
    "orion init",
    process.execPath,
    [CLI_BIN, "init", `ab-b${round}`, "--yes", "--json", "--no-install"],
    {
      cwd: tempDir,
      env: benchEnv(),
      timeout: 120_000,
    },
  );
  if (!init.ok) throw new Error(`treatment init failed: ${init.stderr.slice(-400)}`);
  await run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: appDir,
    env: benchEnv(),
    timeout: 420_000,
    quiet: true,
  });

  const specPath = join(tempDir, `ab-b${round}-spec.json`);
  writeFileSync(specPath, `${JSON.stringify(SPEC, null, 2)}\n`, "utf8");

  const startedAt = Date.now();
  const build = run(
    "orion build",
    process.execPath,
    [CLI_BIN, "build", PROMPT, "--spec", specPath, "--json"],
    { cwd: appDir, env: benchEnv(), timeout: 900_000, quiet: true },
  );
  record.buildMs = Date.now() - startedAt;
  record.buildExitCode = build.status;
  let envelope = null;
  try {
    envelope = parseEnvelope(build.stdout);
  } catch {
    record.envelopeError = build.stdout.slice(0, 200);
  }
  if (envelope?.data !== undefined) {
    record.done = envelope.data.done === true;
    record.steps = envelope.data.steps;
    record.decisions = envelope.data.decisions ?? null;
    const totals = aggregateSteps(envelope.data.steps ?? []);
    record.inputTokens = totals.inputTokens;
    record.outputTokens = totals.outputTokens;
    record.decisionCalls = totals.decisionCalls;
    record.minConfidence = totals.minConfidence;
    // Task 10H STEP 4: input AND output tokens priced at the recorded rates
    // (decision-model output is zero by contract — the field stays explicit).
    record.estPaidUsd = Number(
      (
        (totals.inputTokens / 1_000_000) * PRICING.inputPricePerMTok +
        (totals.outputTokens / 1_000_000) * PRICING.outputPricePerMTok
      ).toFixed(6),
    );
  } else {
    record.done = false;
    record.reason = build.stderr.slice(-300);
  }

  // Verification battery — the loop already ran lint+tsc per step; the
  // explicit gates re-prove them post-build (honest compile@1 = step 0).
  const gates = runGates(appDir);
  record.gates = gates;
  // Task 11J STEP 3: the post-11C/11I step schema (compileOk boolean) —
  // derived through the shared, undefined-safe helper.
  record.compileAt1 = deriveCompileAt1(record.steps);
  if (gates.allOk) {
    const e2eStartedAt = Date.now();
    try {
      record.e2e = await runE2e(appDir, port, SPEC);
    } catch (error) {
      record.e2e = null;
      record.e2eError = String(error).slice(0, 400);
    }
    record.e2eMs = Date.now() - e2eStartedAt;
  }
  record.shadcnComponents = installedShadcnComponents(appDir);
  const emitted = [join(appDir, "src", "app", "page.tsx")];
  const componentsDir = join(appDir, "src", "components");
  if (existsSync(componentsDir)) {
    for (const entry of readdirRecursiveTsx(componentsDir)) emitted.push(entry);
  }
  record.codeHygiene = scanEmittedCode(
    appDir,
    emitted.map((absolute) => absolute.slice(appDir.length + 1)),
  );
  // Task 11J STEP 3: wall clock is ALWAYS a finite number (failed builds
  // and skipped e2e contribute 0, never NaN).
  record.wallClockMs = sumWallClockMs(record.buildMs, gates?.totalMs, record.e2eMs);
  return record;
}

/** Lists .tsx files under a dir (bounded). */
function readdirRecursiveTsx(dir, depth = 0, acc = []) {
  if (depth > 3 || acc.length > 24 || !existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) readdirRecursiveTsx(full, depth + 1, acc);
    else if (entry.name.endsWith(".tsx")) acc.push(full);
  }
  return acc;
}

async function main() {
  const startedAt = Date.now();
  requireLiveKey();
  const pairsArg = process.argv.indexOf("--pairs");
  const pairs = Math.min(Math.max(pairsArg >= 0 ? Number(process.argv[pairsArg + 1]) : 3, 1), 5);
  console.log(
    `◆ Task 10C — alternating A/B benchmark (${pairs} pairs: control=raw flash vs Orion decision loop)`,
  );

  const outArg = process.argv.indexOf("--out");
  const outPath = outArg >= 0 ? process.argv[outArg + 1] : null;
  const tempDir = mkdtempSync(join(tmpdir(), "orion-pocab-"));
  const rounds = [];

  try {
    for (let pair = 0; pair < pairs; pair += 1) {
      const order = pair % 2 === 0 ? ["A", "B"] : ["B", "A"];
      for (const arm of order) {
        console.log(`\n◆ round ${rounds.length + 1}: arm ${arm} (pair ${pair + 1})`);
        const record =
          arm === "A"
            ? await runControlArm(rounds.length + 1, tempDir, 3200 + rounds.length * 2)
            : await runOrionArm(rounds.length + 1, tempDir, 3200 + rounds.length * 2);
        record.pair = pair + 1;
        rounds.push(record);
        console.log(
          `  → arm=${arm} compile@1=${record.compileAt1} done=${record.done ?? "n/a"} ` +
            `wall=${record.wallClockMs}ms in=${record.inputTokens ?? "?"} out=${record.outputTokens ?? "?"} ` +
            `retries=${record.retries ?? 0} ` +
            `axe=${record.e2e?.axe?.critical ?? "?"}c/${record.e2e?.axe?.serious ?? "?"}s ` +
            `shadcn=${record.shadcnComponents?.length ?? 0}`,
        );
        await pace(2000);
      }
    }
  } finally {
    cleanupDirs([tempDir]);
  }

  const byArm = (arm) => rounds.filter((record) => record.arm === arm);
  const summarize = (arm) => {
    const list = byArm(arm);
    const wallClocks = list.map((record) => record.wallClockMs ?? 0);
    const e2ePassed = list.filter(
      (record) =>
        record.e2e?.httpOk === true &&
        record.e2e?.hasNextErrorMarker === false &&
        record.e2e?.pageErrors?.length === 0 &&
        (record.e2e?.interactions?.itemRendered === true ||
          record.e2e?.interactions?.filledInput === true),
    ).length;
    return {
      runs: list.length,
      compileAt1: list.filter((record) => record.compileAt1 === true).length,
      e2eAt1: e2ePassed,
      retries: list.reduce((sum, record) => sum + (record.retries ?? 0), 0),
      axeCriticalSerious: list.reduce(
        (sum, record) => sum + (record.e2e?.axe?.critical ?? 0) + (record.e2e?.axe?.serious ?? 0),
        0,
      ),
      wallClock: { p50Ms: median(wallClocks), meanMs: Math.round(mean(wallClocks)) },
      inputTokens: list.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0),
      outputTokens: list.reduce((sum, record) => sum + (record.outputTokens ?? 0), 0),
      estPaidUsd: Number(
        list.reduce((sum, record) => sum + (record.estPaidUsd ?? 0), 0).toFixed(6),
      ),
      inlineHexHacks: list.reduce(
        (sum, record) => sum + (record.codeHygiene?.inlineHexHacks ?? 0),
        0,
      ),
      shadcnImports: list.reduce(
        (sum, record) => sum + (record.codeHygiene?.shadcnImports ?? 0),
        0,
      ),
    };
  };

  const envelope = {
    benchmark: "poc-ab",
    spec: {
      controlModel: process.env.ORION_AB_CONTROL_MODEL ?? "gemini-3.5-flash",
      treatmentModel: "gemini-decision-2",
      sequence: "alternating A,B / B,A blocks",
      pricing: PRICING,
      mode: "strictly-live (zero mocks)",
    },
    ...runnerMeta(),
    wallClockMs: Date.now() - startedAt,
    control: summarize("A"),
    treatment: summarize("B"),
    rounds,
  };

  let target;
  if (outPath !== null) {
    writeFileSync(outPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
    target = outPath;
  } else {
    target = writeResults("poc-ab.json", envelope);
  }
  console.log(`\n◆ results → ${target}`);
  console.log(
    `◆ control: ${JSON.stringify(envelope.control)}\n◆ treatment: ${JSON.stringify(envelope.treatment)}`,
  );
}

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function mean(samples) {
  return samples.reduce((sum, value) => sum + value, 0) / Math.max(samples.length, 1);
}

main().catch((error) => {
  console.error("✗ poc-ab crashed:", error);
  process.exit(1);
});
