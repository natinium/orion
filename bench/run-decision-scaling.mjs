#!/usr/bin/env node
/**
 * Task 10C STEP 3 — Single-pass option-batch SCALING CURVE against the real
 * `gemini-decision-2` Decisions API.
 *
 * Validates Google's claim that `gemini-decision-2` scales smoothly across
 * large reflected option batches in a SINGLE forward pass with ZERO output
 * tokens: batch sizes 10 / 25 / 50 / 69 (the full current reflected
 * registry) / 100 (registry + realistic synthesized options), 5 measured
 * iterations per size after 1 excluded warmup, paced politely (default
 * 1.5s) to stay far under the Free-Tier 50K TPM ceiling.
 *
 * Results → bench/results/poc-scaling.json (or --out <path>).
 * STRICTLY LIVE: requires GEMINI_API_KEY; zero mocks.
 */

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildUnifiedOptionRegistry,
  serializeForAiSdkDecide,
  toGoogleKey,
} from "../packages/adapters/dist/index.mjs";
import {
  createOrionGoogleRegistry,
  guardedDecide,
  resolveGoogleApiKey,
} from "../packages/ai/dist/index.mjs";
import {
  benchBaseUrl,
  pace,
  requireLiveKey,
  runnerMeta,
  stats,
  writeResults,
} from "./lib/poc-harness.mjs";

/** Batch sizes on the curve (100 = full registry + synthesized options). */
const BATCH_SIZES = [10, 25, 50, 69, 100];
/** Measured iterations per batch (1 extra warmup is excluded). */
const ITERATIONS = 5;
const WARMUPS = 1;

const STATE =
  "Task: build a compact personal todo tracker with a warm, rounded look. " +
  "Decide the best value for every reflected library option below, given the " +
  "task. Use the option instructions as the decision context.";

/** 31 realistic extra options (Tailwind v4 / shadcn axes) for the 100 batch. */
function synthesizedOptions(count) {
  const axes = [
    [
      "tailwind__font_size__scale",
      "choice",
      { sm: "compact small text", base: "default base text", lg: "larger readable text" },
    ],
    [
      "tailwind__font_weight__body",
      "choice",
      {
        normal: "regular body weight",
        medium: "slightly heavier body",
        semibold: "bold body emphasis",
      },
    ],
    [
      "tailwind__tracking__headings",
      "choice",
      { tight: "tight letter spacing", normal: "default spacing", wide: "wide airy spacing" },
    ],
    [
      "tailwind__leading__body",
      "choice",
      {
        tight: "compact line height",
        normal: "default line height",
        relaxed: "relaxed reading rhythm",
      },
    ],
    [
      "tailwind__border_width__cards",
      "choice",
      {
        hairline: "1px hairline borders",
        thin: "2px visible borders",
        none: "borderless surfaces",
      },
    ],
    [
      "tailwind__shadow__elevation",
      "choice",
      {
        none: "flat surfaces",
        subtle: "small soft shadow",
        medium: "medium elevation",
        high: "strong elevation",
      },
    ],
    [
      "tailwind__ring__focus",
      "choice",
      { thin: "thin focus ring", visible: "clear accessible focus ring", none: "no focus ring" },
    ],
    [
      "tailwind__transition__durations",
      "choice",
      { instant: "no transition", fast: "150ms transitions", smooth: "300ms transitions" },
    ],
    [
      "tailwind__opacity__disabled",
      "choice",
      { dim: "dimmed disabled controls", solid: "solid disabled controls" },
    ],
    [
      "tailwind__spacing__section_gap",
      "choice",
      { compact: "small section gaps", normal: "default gaps", roomy: "large breathing gaps" },
    ],
    [
      "tailwind__padding__inputs",
      "choice",
      {
        tight: "compact input padding",
        normal: "default input padding",
        generous: "roomy input padding",
      },
    ],
    [
      "tailwind__gap__toolbar",
      "choice",
      { tight: "tight toolbar gap", normal: "default toolbar gap", loose: "spacious toolbar gap" },
    ],
    [
      "tailwind__min_height__rows",
      "choice",
      { dense: "dense row height", normal: "default row height", comfy: "tall comfortable rows" },
    ],
    [
      "tailwind__columns__form_grid",
      "choice",
      {
        single: "single-column form",
        double: "two-column form grid",
        auto: "responsive auto grid",
      },
    ],
    [
      "tailwind__width__sidebar",
      "choice",
      { narrow: "narrow icon rail", medium: "standard sidebar", wide: "wide navigation pane" },
    ],
    [
      "tailwind__height__header",
      "choice",
      { slim: "slim compact header", normal: "standard header", tall: "hero-scale header" },
    ],
    [
      "tailwind__corner__badges",
      "choice",
      { sharp: "square badge corners", soft: "soft badge corners", pill: "fully pill badges" },
    ],
    [
      "tailwind__divide__lists",
      "choice",
      { none: "no dividers", hairline: "hairline dividers", strong: "strong dividers" },
    ],
    ["tailwind__truncate__long_text", "boolean", undefined],
    [
      "tailwind__underline__links",
      "choice",
      { always: "always underlined links", hover: "underline on hover only", none: "no underline" },
    ],
    ["tailwind__uppercase__labels", "boolean", undefined],
    ["tailwind__italic__quotes", "boolean", undefined],
    [
      "tailwind__scroll__behavior",
      "choice",
      { auto: "default scrolling", smooth: "smooth animated scrolling" },
    ],
    [
      "tailwind__select__appearance",
      "choice",
      { native: "native select control", custom: "fully custom select" },
    ],
    [
      "tailwind__placeholder__tone",
      "choice",
      { subtle: "subtle placeholder tone", visible: "clearly visible placeholder" },
    ],
    [
      "tailwind__caret__color",
      "choice",
      { accent: "accent-colored caret", inherit: "inherit text color" },
    ],
    [
      "tailwind__accent__checkboxes",
      "choice",
      { accent: "accent-filled checkboxes", neutral: "neutral checkboxes" },
    ],
    ["tailwind__indeterminate__progress", "boolean", undefined],
    [
      "tailwind__backdrop__overlays",
      "choice",
      { blur: "blurred backdrop overlays", solid: "solid dimmed overlays" },
    ],
    [
      "tailwind__snap__carousels",
      "choice",
      { none: "free scrolling", mandatory: "snap-point carousels" },
    ],
    [
      "tailwind__aspect__media",
      "choice",
      {
        square: "square media",
        video: "16:9 media",
        portrait: "4:5 media",
        auto: "natural aspect",
      },
    ],
  ];
  return axes.slice(0, count).map(([rawKey, kind, criteria]) => ({
    key: toGoogleKey(rawKey),
    library: "tailwind",
    libraryVersion: "synthetic-10c-curve",
    category: "theme_layout",
    kind,
    instructions:
      kind === "choice"
        ? `Decide the best ${rawKey.split("__").slice(2).join(" ")} treatment for the requested UI.`
        : `Should the UI apply ${rawKey.split("__").slice(2).join(" ")}?`,
    ...(criteria === undefined ? {} : { criteria }),
    defaultValue: kind === "boolean" ? false : criteria ? Object.keys(criteria)[0] : undefined,
    source: { file: "bench/run-decision-scaling.mjs", symbol: toGoogleKey(rawKey) },
  }));
}

async function main() {
  const startedAt = Date.now();
  requireLiveKey();
  console.log("◆ Task 10C — decision batch scaling curve (gemini-decision-2)");

  const outArg = process.argv.indexOf("--out");
  const outPath = outArg >= 0 ? process.argv[outArg + 1] : null;

  // Reflect the REAL 69-option registry. `templates/next-web` is the only
  // canvas with the full adapter library set installed (TanStack form +
  // table + next + shadcn + tailwind); reflection is strictly read-only.
  const canvasRoot = resolve(process.cwd(), "templates", "next-web");
  if (!existsSync(join(canvasRoot, "package.json"))) {
    console.error(`✗ reflection canvas not found at ${canvasRoot}`);
    process.exit(2);
  }
  const snapshot = await buildUnifiedOptionRegistry({ projectRoot: canvasRoot });
  const registryOptions = [...snapshot.options].sort((a, b) => a.key.localeCompare(b.key));
  console.log(`  reflected ${registryOptions.length} real options`);

  const baseUrl = benchBaseUrl();
  const resolution = await resolveGoogleApiKey();
  if (resolution === null) {
    console.error("✗ no resolvable Google API key (env/keychain/file)");
    process.exit(3);
  }
  const orionRegistry = createOrionGoogleRegistry({
    apiKey: resolution.key,
    ...(baseUrl === undefined ? {} : { baseUrl }),
  });

  const fullSet = [
    ...registryOptions,
    ...synthesizedOptions(Math.max(BATCH_SIZES.at(-1) - registryOptions.length, 0)),
  ];
  if (fullSet.length < BATCH_SIZES.at(-1)) {
    console.error(
      `✗ only ${fullSet.length} options available — cannot hit the ${BATCH_SIZES.at(-1)} batch`,
    );
    process.exit(1);
  }

  const batches = [];
  for (const size of BATCH_SIZES) {
    const subset = fullSet.slice(0, size);
    const questions = Object.fromEntries(
      subset.map((option) => [option.key, serializeForAiSdkDecide(option)]),
    );

    console.log(`\n◆ batch size ${size} (${Object.keys(questions).length} questions)`);
    for (let warmup = 0; warmup < WARMUPS; warmup += 1) {
      await guardedDecide({
        model: orionRegistry.decisionModel,
        modelId: orionRegistry.decisionModelId,
        state: STATE,
        questions,
      });
      await pace();
      console.log("  · warmup done (excluded)");
    }

    const iterations = [];
    for (let index = 0; index < ITERATIONS; index += 1) {
      const call = await guardedDecide({
        model: orionRegistry.decisionModel,
        modelId: orionRegistry.decisionModelId,
        state: STATE,
        questions,
      });
      const telemetry = call.telemetry;
      iterations.push({
        iteration: index + 1,
        latencyMs: telemetry.latencyMs,
        inputTokens: telemetry.inputTokens ?? null,
        outputTokens: telemetry.outputTokens ?? 0,
        minConfidence: telemetry.minConfidence ?? null,
        lowConfidenceKeys: telemetry.lowConfidenceKeys,
        retries: telemetry.retries,
        estPaidCostUsd: Number((((telemetry.inputTokens ?? 0) / 1_000_000) * 0.1).toFixed(6)),
      });
      console.log(
        `  · run ${index + 1}: ${telemetry.latencyMs}ms in=${telemetry.inputTokens ?? "?"} out=${telemetry.outputTokens ?? 0} conf=${telemetry.minConfidence ?? "?"}`,
      );
      if (index < ITERATIONS - 1) await pace();
    }

    const totalOutput = iterations.reduce((sum, run_) => sum + (run_.outputTokens ?? 0), 0);
    const totalInput = iterations.reduce((sum, run_) => sum + (run_.inputTokens ?? 0), 0);
    const latencies = iterations.map((run_) => run_.latencyMs);
    // Task 10H STEP 4: report BOTH the raw p95 (including Free-Tier 50K TPM
    // 429 backoffs) AND a clean p95 that excludes every run which had to
    // retry — transient quota spikes must not paint the latency curve.
    const cleanLatencies = iterations
      .filter((run_) => (run_.retries ?? 0) === 0)
      .map((run_) => run_.latencyMs);
    const confidences = iterations
      .map((run_) => run_.minConfidence)
      .filter((value) => typeof value === "number");

    batches.push({
      batchSize: size,
      questionKeys: subset.map((option) => option.key),
      iterations,
      latency: {
        ...stats(latencies),
        cleanP95Ms: cleanLatencies.length > 0 ? stats(cleanLatencies).p95Ms : null,
        cleanN: cleanLatencies.length,
      },
      totalInputTokens: totalInput,
      totalOutputTokens: totalOutput,
      zeroOutputTokens: totalOutput === 0,
      avgConfidence:
        confidences.length > 0
          ? Number(
              (confidences.reduce((sum, value) => sum + value, 0) / confidences.length).toFixed(4),
            )
          : null,
      estPaidCostUsd: Number(((totalInput / 1_000_000) * 0.1).toFixed(6)),
    });
    await pace();
  }

  const envelope = {
    benchmark: "poc-scaling",
    spec: {
      decisionModel: orionRegistry.decisionModelId,
      iterationsPerBatch: ITERATIONS,
      warmupsExcluded: WARMUPS,
      pacingMs: process.env.ORION_BENCH_PACING_MS ?? 1500,
      mode: "strictly-live (zero mocks)",
    },
    ...runnerMeta({ registryOptionsCount: registryOptions.length }),
    batches,
    verdict: batches.every((batch) => batch.zeroOutputTokens) ? "GO" : "ATTENTION-REQUIRED",
  };

  let target;
  if (outPath !== null) {
    writeFileSync(outPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
    target = outPath;
  } else {
    target = writeResults("poc-scaling.json", envelope);
  }
  console.log(`\n◆ results → ${target}`);
  console.log(`◆ verdict: ${envelope.verdict} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
}

main().catch((error) => {
  console.error("✗ poc-scaling crashed:", error);
  process.exit(1);
});
