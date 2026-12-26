import type {
  Experimental_DecisionModelV4,
  Experimental_ExtractionModelV4,
} from "@ai-sdk/provider";
import { createHash } from "node:crypto";
import type { UnifiedOption } from "@orionstack/adapters";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { guardedDecide, type DecisionCallTelemetry } from "../decide/call-guard";
import {
  enrichDecidedFeatureText,
  extractFreeformUiSpec,
  hasEnrichmentNeeds,
  type EnrichmentNeeds,
  type FeatureTextEnrichment,
  type FreeformUiSpec,
  type FreeformExtractTelemetry,
  type ExtractTelemetrySink,
} from "../extract/freeform-extractor";
import {
  buildPass1Questions,
  buildPass2Questions,
  deriveActiveRegions,
  type PrimaryDisplay,
  type RegionType,
} from "./grammar";
import {
  buildDecidedUiTree,
  optionBool,
  synthesizeUiSpecFields,
  type DecidedUiTree,
  type Pass1Answers,
  type Pass2Answers,
} from "./ui-tree";

/**
 * The Bounded Decision Loop (Task 10B STEP 3, revised Task 10F STEP 2).
 *
 * Hard invariants:
 * - Strictly decision-model driven: every choice comes from a real
 *   `experimental_decide` call; there is no offline fallback and no
 *   flag-only assembly.
 * - Bounded: at most `maxSteps` iterations (default 8, hard cap 10).
 * - Terminates `{ done: true }` ONLY when oxlint AND tsc AND (when a probe
 *   URL is configured) HTTP 200-without-Next-error-overlay ALL pass AND the
 *   completion check (`is_goal_complete` noul probability) clears the
 *   calibrated threshold: `0.70` when every deterministic gate is green
 *   (0.85 empirically over-rejected single-pass clean builds on
 *   `gemini-decision-2` — live Round 2 scored 0.7593 on an all-green step),
 *   `0.85` otherwise; an identical-repeat step with green gates and
 *   confidence >= 0.65 also converges cleanly (borderline acceptance).
 * - Full step-by-step telemetry is returned for `--json` consumers.
 */

/** Default iteration bound. */
export const DEFAULT_MAX_STEPS = 8;

/** Hard iteration ceiling (clamped, never exceeded). */
export const MAX_LOOP_STEPS = 10;

/**
 * Completion-check probability required when every deterministic gate
 * (compile + oxlint + tsc + probe) already passed (Task 10F STEP 2).
 */
export const GOAL_COMPLETE_THRESHOLD_GATES_GREEN = 0.7;

/**
 * Completion-check probability required while any deterministic gate is
 * still red (kept strict — a failing build must not declare victory).
 */
export const GOAL_COMPLETE_THRESHOLD = 0.85;

/**
 * Identical-repeat acceptance floor (Task 10F STEP 2): when step N repeats
 * step N-1's exact decided tree AND gate status with ALL gates green, a
 * completion confidence >= this value converges cleanly instead of burning
 * identical retries.
 */
export const STALE_REPEAT_ACCEPT_THRESHOLD = 0.65;

/** Calibrated completion threshold for the current gate status. */
export function goalThresholdFor(allGatesGreen: boolean): number {
  return allGatesGreen ? GOAL_COMPLETE_THRESHOLD_GATES_GREEN : GOAL_COMPLETE_THRESHOLD;
}

/** Result of one compiler callback invocation. */
export interface LoopCompileResult {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly output?: string;
  /** Stage timings the compiler measured internally (Task 10E STEP 4c). */
  readonly timings?: CompileStageTimings;
}

/** Compiler-side stage timings (mirrors CompileDecidedTreeResult.timingsMs). */
export interface CompileStageTimings {
  readonly shadcnMs: number;
  readonly emitMs: number;
  readonly flushMs: number;
  readonly oxfmtMs: number;
  readonly pnpmInstallMs: number;
}

/** Result of one verification callback (lint / tsc). */
export interface LoopVerifyResult {
  readonly ok: boolean;
  readonly output: string;
}

/** One loop step's measured wall-clock timings (Task 10E STEP 4c). */
export interface LoopStepTimings {
  /** The full compile callback (shadcn → emit → flush → oxfmt → install). */
  readonly compileMs: number;
  readonly lintMs: number;
  readonly tscMs: number;
  /** Compiler-internals when the compile callback reports them. */
  readonly shadcnMs?: number;
  readonly pnpmInstallMs?: number;
  readonly emitMs?: number;
  readonly oxfmtMs?: number;
  readonly flushMs?: number;
}

/** Aggregate run-level timings (sums across steps + decision-call latencies). */
export interface DecisionRunTimings {
  /** Standalone extraction latency (absent under `--spec`). */
  readonly extractMs?: number;
  /** Mid-loop on-demand Flash enrichment latency (Task 10G STEP 1b). */
  readonly enrichMs?: number;
  readonly decisionPass1Ms: number;
  readonly decisionPass2Ms: number;
  readonly decisionCompleteMs: number;
  readonly shadcnMs: number;
  readonly pnpmInstallMs: number;
  readonly emitMs: number;
  readonly oxfmtMs: number;
  readonly lintMs: number;
  readonly tscMs: number;
  readonly totalMs: number;
}

/** Result of one dev-server health probe. */
export interface LoopHttpProbeResult {
  readonly ok: boolean;
  readonly status: number;
  readonly hasNextErrorOverlay: boolean;
  readonly snippet?: string;
}

/** Injectable callbacks the loop drives per iteration. */
export interface DecisionLoopCallbacks {
  /** Compiles the decided tree into the project (shadcn cache + emitter). */
  readonly compile: (tree: DecidedUiTree, step: number) => Promise<LoopCompileResult>;
  /** Runs the oxlint --type-aware gate. */
  readonly verifyLint: () => Promise<LoopVerifyResult>;
  /** Runs the tsc --noEmit gate. */
  readonly verifyTypecheck: () => Promise<LoopVerifyResult>;
  /** Optional dev-server health probe (--watch mode). */
  readonly probeHttp?: (url: string) => Promise<LoopHttpProbeResult>;
  /** Optional per-step telemetry sink (streams progress to stderr). */
  readonly onStep?: (entry: DecisionLoopStepTelemetry) => void;
}

export interface DecisionLoopOptions {
  /** The natural-language build request. */
  readonly prompt: string;
  /** Pre-supplied spec (--spec) — bypasses the freeform extraction call. */
  readonly spec?: FreeformUiSpec;
  /** The unified option registry (narrowing happens inside the passes). */
  readonly options: readonly UnifiedOption[];
  /** Explicit decision model instance (never a bare string id). */
  readonly decisionModel: Experimental_DecisionModelV4;
  readonly decisionModelId: string;
  /** Explicit extraction model instance (required only without --spec). */
  readonly extractModel?: Experimental_ExtractionModelV4;
  readonly extractModelId?: string;
  /**
   * Automatic fallback extraction model (Task 10F STEP 3): tried after the
   * primary exhausts its retries. Wired by the registry when the caller did
   * not pin an explicit extract model (`gemini-3.5-flash-lite` →
   * `gemini-3.5-flash`).
   */
  readonly extractFallbackModel?: Experimental_ExtractionModelV4;
  readonly extractFallbackModelId?: string;
  /** Iteration bound (default 8, hard cap 10). */
  readonly maxSteps?: number;
  /** Dev-server probe URL (--watch mode). */
  readonly probeUrl?: string;
  /** Optional sink for the standalone extraction call's real usage (Task 10C). */
  readonly onExtractTelemetry?: ExtractTelemetrySink;
  /** Sleep override for deterministic backoff in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** PRNG override for deterministic jitter in tests. */
  readonly random?: () => number;
  readonly callbacks: DecisionLoopCallbacks;
}

/** Telemetry for one loop iteration. */
export interface DecisionLoopStepTelemetry {
  readonly step: number;
  /** Whether a freeform extraction call ran (only step 0 without --spec). */
  readonly extracted: boolean;
  /** Whether the mid-loop Flash enrichment call ran this step (10G STEP 1b). */
  readonly enriched?: boolean;
  /** Telemetry of the enrichment call (only on enriched steps). */
  readonly enrichTelemetry?: FreeformExtractTelemetry;
  readonly pass1?: DecisionCallTelemetry & {
    readonly structuralKeys: readonly string[];
    readonly reflectedKeys: readonly string[];
  };
  readonly pass2?: DecisionCallTelemetry & {
    readonly structuralKeys: readonly string[];
    readonly reflectedKeys: readonly string[];
  };
  /** Telemetry of the `is_goal_complete` completion check (every step). */
  readonly completion?: DecisionCallTelemetry;
  readonly compile: { readonly ok: boolean; readonly files: readonly string[] };
  /** Measured stage timings for this step (Task 10E STEP 4c). */
  readonly timings?: LoopStepTimings;
  readonly lintOk: boolean;
  readonly tscOk: boolean;
  readonly httpOk: boolean | undefined;
  readonly goalComplete: number | undefined;
  /** The calibrated completion threshold this step was judged against. */
  readonly goalThreshold: number;
  readonly done: boolean;
  readonly reason: string;
}

/** The loop's final outcome. */
export interface DecisionLoopResult {
  readonly done: boolean;
  readonly reason: string;
  readonly steps: readonly DecisionLoopStepTelemetry[];
  readonly files: readonly string[];
  readonly tree?: DecidedUiTree;
  readonly spec: FreeformUiSpec;
  /** Aggregate wall-clock timings for the whole run (Task 10E STEP 4c). */
  readonly timings: DecisionRunTimings;
  /**
   * True when the stale-repeat circuit breaker stopped the run (Task 10F
   * STEP 2) — the machine-readable signal behind the breaker reason.
   */
  readonly circuitBroken?: boolean;
  /** Real extraction-call usage (present ONLY in standalone mode, no --spec). */
  readonly extractTelemetry?: FreeformExtractTelemetry;
  /** Real mid-loop enrichment-call usage (10G STEP 1b; last enriched step). */
  readonly enrichTelemetry?: FreeformExtractTelemetry;
}

/** Reads a choice answer with a hard default — never guesses silently. */
function choiceAnswer(
  answers: Readonly<Record<string, unknown>>,
  key: string,
  fallback: string,
): string {
  const answer = answers[key] as { readonly choice?: unknown } | undefined;
  const choice = answer?.choice;
  return typeof choice === "string" && choice !== "" ? choice : fallback;
}

/** Reads a boolean answer (noul probability >= 0.5 means true). */
function boolAnswer(
  answers: Readonly<Record<string, unknown>>,
  key: string,
  fallback: boolean,
): boolean {
  const answer = answers[key] as { readonly probability?: unknown } | undefined;
  const probability = answer?.probability;
  return typeof probability === "number" ? probability >= 0.5 : fallback;
}

/** Truncates gate output for the next iteration's diagnostic state. */
function diagnosticsFrom(
  lint: LoopVerifyResult,
  tsc: LoopVerifyResult,
  http: LoopHttpProbeResult | undefined,
): string {
  const parts: string[] = [];
  if (!lint.ok) {
    parts.push(`oxlint failed:\n${lint.output.slice(-1200)}`);
  }
  if (!tsc.ok) {
    parts.push(`tsc failed:\n${tsc.output.slice(-1200)}`);
  }
  if (http !== undefined && !http.ok) {
    parts.push(
      `dev-server probe failed (HTTP ${http.status}${http.hasNextErrorOverlay ? ", Next error overlay" : ""}):\n${(http.snippet ?? "").slice(-600)}`,
    );
  }
  return parts.join("\n\n");
}

/** Compact structured diagnostics passed into subsequent decide calls. */
export interface LoopDiagnostics {
  readonly compileOk: boolean;
  readonly lintOk: boolean;
  readonly tscOk: boolean;
  /** Derived region types of the last emitted tree. */
  readonly regions: readonly string[];
  /** Compact tail of the oxlint failure output (bounded). */
  readonly lintErrors?: string;
  /** Compact tail of the tsc failure output (bounded). */
  readonly tscErrors?: string;
}

/** Extracts only error-bearing lines, bounded to ~900 chars. */
function compactErrors(output: string): string | undefined {
  const errorLines = output
    .split("\n")
    .filter((line) => /error|✖|warning/i.test(line))
    .slice(0, 12)
    .join("\n");
  const tail = (errorLines === "" ? output : errorLines).slice(-900);
  return tail.trim() === "" ? undefined : tail;
}

function structuredDiagnosticsFrom(
  compileOk: boolean,
  lint: LoopVerifyResult,
  tsc: LoopVerifyResult,
  regions: readonly string[],
): LoopDiagnostics {
  return {
    compileOk,
    lintOk: lint.ok,
    tscOk: tsc.ok,
    regions,
    ...(lint.ok ? {} : { lintErrors: compactErrors(lint.output) }),
    ...(tsc.ok ? {} : { tscErrors: compactErrors(tsc.output) }),
  };
}

/**
 * Canonical STRUCTURAL fingerprint of a decided tree (Task 10F STEP 2).
 *
 * Deliberately EXCLUDES `componentOptions` — the raw answer record carries
 * per-call noul probabilities (`{ probability: 0.949 }`) that vary between
 * otherwise-identical decide calls, which defeated the Task 10D breaker on
 * live clean passes (Round 2 burned 7 identical retries, ~35s). Two steps
 * that decide the SAME layout/regions/fields/components must fingerprint
 * identically.
 */
function treeFingerprint(tree: DecidedUiTree): string {
  return JSON.stringify({
    appTitle: tree.appTitle,
    entityName: tree.entityName,
    heading: tree.heading,
    subtitle: tree.subtitle ?? null,
    inputPlaceholder: tree.inputPlaceholder,
    submitLabel: tree.submitLabel,
    emptyStateText: tree.emptyStateText,
    fields: tree.fields,
    filterLabels: tree.filterLabels ?? null,
    layout: tree.layout,
    regions: tree.regions,
    themeTokens: tree.themeTokens,
    requiredShadcnComponents: tree.requiredShadcnComponents,
    requiredNpmDeps: tree.requiredNpmDeps,
  });
}

/**
 * Canonical repeat key: structural tree fingerprint + the exact deterministic
 * gate status. Identical across two steps ⇒ re-deciding cannot change the
 * outcome (the decisions and the compiler are deterministic functions of it).
 */
function repeatKey(
  tree: DecidedUiTree,
  compileOk: boolean,
  lintOk: boolean,
  tscOk: boolean,
  httpOk: boolean,
): string {
  return createHash("sha256")
    .update(`${treeFingerprint(tree)}\n${JSON.stringify({ compileOk, lintOk, tscOk, httpOk })}`)
    .digest("hex");
}

/**
 * Computes the mid-loop enrichment needs from the Pass 1 answers (Task 10G
 * STEP 1b): decided features whose domain text the spec does NOT already
 * carry. `--spec`/extraction-provided labels skip the Flash call entirely.
 */
function computeEnrichmentNeeds(
  spec: FreeformUiSpec,
  pass1Answers: Readonly<Record<string, unknown>>,
): EnrichmentNeeds {
  const needsFilterLabels =
    boolAnswer(pass1Answers, "layout__has_filter_tabs", false) &&
    (spec.filterLabels === undefined || spec.filterLabels.length === 0);
  const badgesDecided =
    optionBool(pass1Answers, "list__has_priority_badges") ||
    optionBool(pass1Answers, "list__has_enum_badge");
  const needsEnumField = badgesDecided && !spec.fields.some((field) => field.kind === "enum");
  return { filterLabels: needsFilterLabels, enumField: needsEnumField };
}

/** Applies a successful enrichment to the spec (omitted items keep defaults). */
function applyEnrichment(spec: FreeformUiSpec, enrichment: FeatureTextEnrichment): FreeformUiSpec {
  const filterLabels = enrichment.filterLabels;
  const enumField = enrichment.enumField;
  if (filterLabels === undefined && enumField === undefined) {
    return spec;
  }
  const fields =
    enumField === undefined
      ? spec.fields
      : // A name colliding with an existing spec field is dropped (the
        // reserved-field dedupe would drop it anyway downstream).
        spec.fields.some((field) => field.name.toLowerCase() === enumField.name.toLowerCase())
        ? spec.fields
        : [...spec.fields, enumField];
  return {
    ...spec,
    ...(filterLabels === undefined ? {} : { filterLabels }),
    ...(fields === spec.fields ? {} : { fields }),
  };
}

/** Sums the per-step timings into the aggregate run report. */
function aggregateTimings(
  steps: readonly DecisionLoopStepTelemetry[],
  extractMs: number | undefined,
  totalMs: number,
): DecisionRunTimings {
  const sum = (pick: (timings: LoopStepTimings) => number | undefined): number =>
    steps.reduce((total, step) => total + (pick(step.timings as LoopStepTimings) ?? 0), 0);
  const decisionLatency = (pick: (step: DecisionLoopStepTelemetry) => number | undefined): number =>
    steps.reduce((total, step) => total + (pick(step) ?? 0), 0);
  const enrichMs = steps.reduce((total, step) => total + (step.enrichTelemetry?.latencyMs ?? 0), 0);
  return {
    ...(extractMs === undefined ? {} : { extractMs }),
    ...(enrichMs > 0 ? { enrichMs } : {}),
    decisionPass1Ms: decisionLatency((step) => step.pass1?.latencyMs),
    decisionPass2Ms: decisionLatency((step) => step.pass2?.latencyMs),
    decisionCompleteMs: decisionLatency((step) => step.completion?.latencyMs),
    shadcnMs: sum((timings) => timings.shadcnMs),
    pnpmInstallMs: sum((timings) => timings.pnpmInstallMs),
    emitMs: sum((timings) => timings.emitMs),
    oxfmtMs: sum((timings) => timings.oxfmtMs),
    lintMs: sum((timings) => timings.lintMs),
    tscMs: sum((timings) => timings.tscMs),
    totalMs,
  };
}

/**
 * Runs the bounded Decision Loop. See the module docstring for the hard
 * invariants; the loop never invents output and never bypasses the gates.
 */
export async function runDecisionBuildLoop(
  options: DecisionLoopOptions,
): Promise<DecisionLoopResult> {
  const maxSteps = Math.min(Math.max(options.maxSteps ?? DEFAULT_MAX_STEPS, 1), MAX_LOOP_STEPS);
  const callbacks = options.callbacks;
  const steps: DecisionLoopStepTelemetry[] = [];
  const runStartedAt = performance.now();
  let files: readonly string[] = [];
  let lastTree: DecidedUiTree | undefined;
  let lastDiagnostics = "";
  let lastStructuredDiagnostics: LoopDiagnostics | undefined;
  let lastRepeatKey: string | undefined;

  // --spec bypasses extraction entirely (zero extract calls).
  let spec: FreeformUiSpec;
  let extracted = false;
  let extractTelemetry: FreeformExtractTelemetry | undefined;
  // Task 10G STEP 1b: last successful mid-loop enrichment call telemetry.
  let lastEnrichTelemetry: FreeformExtractTelemetry | undefined;
  if (options.spec !== undefined) {
    spec = options.spec;
  } else {
    if (options.extractModel === undefined) {
      throw new OrionError(
        "No --spec provided and no extraction model configured — pass an explicit extractModel (gemini-3.5-flash-lite) or a --spec file.",
        {
          code: "MISSING_REQUIRED_FLAGS",
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          fixCommand: 'orion build "<prompt>" --spec <file.json>',
        },
      );
    }
    const sink: ExtractTelemetrySink = (telemetry) => {
      extractTelemetry = telemetry;
      options.onExtractTelemetry?.(telemetry);
    };
    // Task 10F STEP 3: the loop forwards its deterministic sleep/random so
    // the extractor's jittered backoff is testable, plus the registry's
    // automatic lite→flash fallback model when the caller did not pin one.
    spec = await extractFreeformUiSpec(options.prompt, options.extractModel, sink, {
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      ...(options.random === undefined ? {} : { random: options.random }),
      ...(options.extractFallbackModel === undefined
        ? {}
        : {
            fallbackModel: options.extractFallbackModel,
            ...(options.extractFallbackModelId === undefined
              ? {}
              : { fallbackModelId: options.extractFallbackModelId }),
          }),
    });
    extracted = true;
  }

  for (let step = 0; step < maxSteps; step += 1) {
    const sharedState = {
      prompt: options.prompt,
      spec,
      step,
      lastDiagnostics: lastDiagnostics === "" ? undefined : lastDiagnostics,
      ...(lastStructuredDiagnostics === undefined ? {} : { lastStep: lastStructuredDiagnostics }),
    };
    // ── Pass 1: macro layout & theme ────────────────────────────────────
    const pass1Plan = buildPass1Questions(options.options, options.prompt);
    const pass1 = await guardedDecide({
      model: options.decisionModel,
      modelId: options.decisionModelId,
      state: sharedState,
      questions: pass1Plan.questions,
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      ...(options.random === undefined ? {} : { random: options.random }),
    });
    const pass1Raw = pass1.result.answers;
    // Independent presence/display answers → deterministic region list. The
    // historical positional-slot collision ("form", "form") is impossible by
    // construction now (Task 10D STEP 3).
    const rawDisplay = choiceAnswer(pass1Raw, "layout__primary_display", "checklist");
    const primaryDisplay = (["checklist", "data_table", "cards", "none"] as const).includes(
      rawDisplay as PrimaryDisplay,
    )
      ? (rawDisplay as PrimaryDisplay)
      : "checklist";
    const activeRegions: readonly RegionType[] = deriveActiveRegions(
      boolAnswer(pass1Raw, "layout__has_input_form", true),
      boolAnswer(pass1Raw, "layout__has_filter_tabs", false),
      boolAnswer(pass1Raw, "layout__has_stats_bar", false),
      primaryDisplay,
    );
    const pass1Answers: Pass1Answers = {
      rootShell: choiceAnswer(
        pass1Raw,
        "layout__root_shell",
        "centered_card",
      ) as Pass1Answers["rootShell"],
      outerSurface: choiceAnswer(
        pass1Raw,
        "layout__outer_surface",
        "card",
      ) as Pass1Answers["outerSurface"],
      maxWidth: choiceAnswer(pass1Raw, "layout__max_width", "lg") as Pass1Answers["maxWidth"],
      hasHeader: boolAnswer(pass1Raw, "layout__has_header", true),
      activeRegions,
      answers: pass1Raw,
    };

    // Task 10G STEP 1b — mid-loop on-demand Flash enrichment: when Pass 1
    // turned a feature ON whose domain labels the spec does NOT already
    // carry (decided filter tabs without filterLabels, decided priority/
    // enum badges without an enum field), the fast Flash tier is asked for
    // EXACTLY those labels (context-accurate: an Invoice app gets
    // ["All","Unpaid","Paid"], a Todo app ["All","Active","Done"]). Skipped
    // ENTIRELY when the spec already provides the fields, and skipped when
    // no extraction model is wired. Best-effort: Flash omissions/failures
    // fall back to the deterministic synthesis below.
    const enrichmentNeeds = computeEnrichmentNeeds(spec, pass1Raw);
    let specForBuild = spec;
    let enrichTelemetry: FreeformExtractTelemetry | undefined;
    if (hasEnrichmentNeeds(enrichmentNeeds) && options.extractModel !== undefined) {
      const enrichmentSink: ExtractTelemetrySink = (telemetry) => {
        enrichTelemetry = telemetry;
        options.onExtractTelemetry?.(telemetry);
      };
      const enrichment = await enrichDecidedFeatureText({
        prompt: options.prompt,
        spec,
        missing: enrichmentNeeds,
        extractModel: options.extractModel,
        ...(options.extractFallbackModel === undefined
          ? {}
          : {
              fallbackModel: options.extractFallbackModel,
              ...(options.extractFallbackModelId === undefined
                ? {}
                : { fallbackModelId: options.extractFallbackModelId }),
            }),
        onTelemetry: enrichmentSink,
        retryOptions: {
          ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
          ...(options.random === undefined ? {} : { random: options.random }),
        },
      });
      specForBuild = applyEnrichment(spec, enrichment);
      if (enrichTelemetry !== undefined) {
        lastEnrichTelemetry = enrichTelemetry;
      }
    }

    // Task 10F STEP 1: a decided priority/enum badge synthesizes the standard
    // `priority` enum field into the effective spec when the extraction left
    // none — Pass 2 can then decide the badge/Select rendering and the built
    // tree ALWAYS matches the decided badges (buildDecidedUiTree applies the
    // same synthesis, so direct --spec calls converge identically). With
    // Task 10G STEP 1b the synthesis runs on the ENRICHED spec, so the
    // context-accurate Flash enum field wins over the generic default.
    const effectiveSpec = synthesizeUiSpecFields(specForBuild, pass1Raw);

    // ── Pass 2: child components for ONLY the active regions ───────────
    const pass2Plan = buildPass2Questions(
      activeRegions,
      options.options,
      options.prompt,
      effectiveSpec,
    );
    let pass2Telemetry: DecisionCallTelemetry | undefined;
    let pass2Raw: Record<string, unknown> = {};
    if (Object.keys(pass2Plan.questions).length > 0) {
      const pass2 = await guardedDecide({
        model: options.decisionModel,
        modelId: options.decisionModelId,
        state: sharedState,
        questions: pass2Plan.questions,
        ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
        ...(options.random === undefined ? {} : { random: options.random }),
      });
      pass2Telemetry = pass2.telemetry;
      pass2Raw = pass2.result.answers;
    }
    const pass2Answers: Pass2Answers = { answers: pass2Raw };

    // ── Merge → compile → verify → completion check ─────────────────────
    const tree = buildDecidedUiTree(specForBuild, pass1Answers, pass2Answers);
    lastTree = tree;
    const compileStartedAt = performance.now();
    const compile = await callbacks.compile(tree, step);
    const compileMs = performance.now() - compileStartedAt;
    files = compile.files.length > 0 ? compile.files : files;

    const lintStartedAt = performance.now();
    const lint = await callbacks.verifyLint();
    const lintMs = performance.now() - lintStartedAt;
    const tscStartedAt = performance.now();
    const tsc = await callbacks.verifyTypecheck();
    const tscMs = performance.now() - tscStartedAt;
    const http =
      options.probeUrl === undefined || callbacks.probeHttp === undefined
        ? undefined
        : await callbacks.probeHttp(options.probeUrl);

    // Compact structured diagnostics ride BOTH the next iteration's shared
    // state and the completion check — the model sees WHAT failed, not just
    // that something did (Task 10D STEP 3).
    const structuredDiagnostics = structuredDiagnosticsFrom(compile.ok, lint, tsc, activeRegions);

    const completion = await guardedDecide({
      model: options.decisionModel,
      modelId: options.decisionModelId,
      // Task 10F STEP 2: the completion judge sees the FULL structured
      // verification evidence — what was decided, what was installed, what
      // was written, and every deterministic gate result — not just the bare
      // lint/tsc booleans. Clear noul criteria make the calibration stable.
      state: {
        prompt: options.prompt,
        spec: specForBuild,
        decidedLayout: {
          rootShell: pass1Answers.rootShell,
          outerSurface: pass1Answers.outerSurface,
          maxWidth: pass1Answers.maxWidth,
          hasHeader: pass1Answers.hasHeader,
          primaryDisplay,
        },
        decidedRegions: activeRegions,
        shadcnComponentsInstalled: tree.requiredShadcnComponents,
        filesWritten: compile.files,
        compileOk: compile.ok,
        lintOk: lint.ok,
        tscOk: tsc.ok,
        httpOk: http === undefined ? "not-probed" : http.ok,
        lastStep: structuredDiagnostics,
        lastDiagnostics: lastDiagnostics === "" ? undefined : lastDiagnostics,
      },
      questions: {
        is_goal_complete: {
          type: "boolean",
          instructions:
            "Judge whether the emitted UI build is COMPLETE and CORRECT for the user's request. " +
            "The shared state carries the decided layout/regions, the installed shadcn components, " +
            "the written files, and every deterministic verification gate.",
          criteria: {
            true:
              "Every deterministic gate passed (compileOk, lintOk, tscOk and, when probed, httpOk) " +
              "AND the written files implement the decided layout, regions and components — the UI " +
              "fully satisfies the request with nothing structural missing, wrong, or broken.",
            false:
              "Any deterministic gate failed, OR the emitted UI is missing a decided region/component, " +
              "OR something structural is still missing, wrong, or broken relative to the request.",
          },
        },
      },
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      ...(options.random === undefined ? {} : { random: options.random }),
    });
    const goalProbability = (() => {
      const answer = completion.result.answers["is_goal_complete"] as
        | { readonly probability?: unknown }
        | undefined;
      return typeof answer?.probability === "number" ? answer.probability : undefined;
    })();

    const lintOk = lint.ok;
    const tscOk = tsc.ok;
    const compileOk = compile.ok;
    const httpOk = http === undefined ? true : http.ok && !http.hasNextErrorOverlay;
    const allGatesGreen = compileOk && lintOk && tscOk && httpOk;
    // Task 10F STEP 2: calibrated completion threshold — 0.70 once every
    // deterministic gate is green (0.85 empirically over-rejected all-green
    // single-pass builds on gemini-decision-2, live Round 2 scored 0.7593),
    // 0.85 while any gate is still red.
    const goalThreshold = goalThresholdFor(allGatesGreen);
    const goalMet = goalProbability !== undefined && goalProbability >= goalThreshold;
    const unmetGates = [
      compileOk ? undefined : "compiler reported failure",
      lintOk ? undefined : "oxlint failed",
      tscOk ? undefined : "tsc failed",
      http === undefined ? undefined : httpOk ? undefined : "dev-server probe failed",
      goalMet ? undefined : `goal complete ${goalProbability ?? "n/a"} < ${goalThreshold}`,
    ].filter((part) => part !== undefined);

    // Canonical identical-repeat detection (Task 10F STEP 2): structural
    // tree fingerprint + EXACT gate status — immune to the per-call noul
    // probability jitter that defeated the Task 10D raw-answer hash on live
    // clean passes (Round 2 burned 7 identical retries, ~35s). When step N
    // repeats step N-1 exactly, re-deciding cannot change the outcome: a
    // green-gate repeat with confidence >= 0.65 converges cleanly
    // (borderline acceptance); anything else fails fast.
    const currentRepeatKey = repeatKey(tree, compileOk, lintOk, tscOk, httpOk);
    const isRepeat = lastRepeatKey !== undefined && currentRepeatKey === lastRepeatKey;
    lastRepeatKey = currentRepeatKey;
    const borderlineAccepted =
      isRepeat &&
      allGatesGreen &&
      goalProbability !== undefined &&
      goalProbability >= STALE_REPEAT_ACCEPT_THRESHOLD;
    const circuitBroken = isRepeat && !borderlineAccepted;

    const done = (allGatesGreen && goalMet) || borderlineAccepted;
    const reason = done
      ? borderlineAccepted
        ? `all gates green; accepted on identical repeat with borderline completion confidence ` +
          `${goalProbability} (>= ${STALE_REPEAT_ACCEPT_THRESHOLD}) — re-deciding cannot change the outcome`
        : "all gates green and goal complete"
      : circuitBroken
        ? `stale iteration circuit breaker: step ${step + 1} repeated the identical decided tree with ` +
          `${allGatesGreen ? "green gates but confidence below acceptance" : "failing"} gates ` +
          `(${unmetGates.join("; ")})`
        : unmetGates.join("; ");

    const entry: DecisionLoopStepTelemetry = {
      step,
      extracted: extracted && step === 0,
      ...(enrichTelemetry === undefined ? {} : { enriched: true, enrichTelemetry }),
      pass1: {
        ...pass1.telemetry,
        structuralKeys: pass1Plan.structuralKeys,
        reflectedKeys: pass1Plan.reflectedKeys,
      },
      ...(pass2Telemetry === undefined
        ? {}
        : {
            pass2: {
              ...pass2Telemetry,
              structuralKeys: pass2Plan.structuralKeys,
              reflectedKeys: pass2Plan.reflectedKeys,
            },
          }),
      compile: { ok: compileOk, files: compile.files },
      timings: {
        compileMs,
        lintMs,
        tscMs,
        ...(compile.timings === undefined
          ? {}
          : {
              shadcnMs: compile.timings.shadcnMs,
              pnpmInstallMs: compile.timings.pnpmInstallMs,
              emitMs: compile.timings.emitMs,
              oxfmtMs: compile.timings.oxfmtMs,
              flushMs: compile.timings.flushMs,
            }),
      },
      completion: completion.telemetry,
      lintOk,
      tscOk,
      httpOk: http === undefined ? undefined : httpOk,
      goalComplete: goalProbability,
      goalThreshold,
      done,
      reason,
    };
    steps.push(entry);
    callbacks.onStep?.(entry);

    if (done) {
      return {
        done: true,
        reason,
        steps,
        files,
        tree: lastTree,
        spec,
        timings: aggregateTimings(
          steps,
          extractTelemetry?.latencyMs,
          performance.now() - runStartedAt,
        ),
        ...(extractTelemetry === undefined ? {} : { extractTelemetry }),
        ...(lastEnrichTelemetry === undefined ? {} : { enrichTelemetry: lastEnrichTelemetry }),
      };
    }

    // Stale-repeat circuit breaker (Task 10F STEP 2, supersedes the Task 10D
    // raw-answer hash): an identical tree + identical gate status means the
    // loop can make no further progress — stop cleanly instead of burning
    // the remaining decide calls on guaranteed-identical outcomes.
    if (circuitBroken) {
      return {
        done: false,
        reason,
        steps,
        files,
        tree: lastTree,
        spec,
        circuitBroken: true,
        timings: aggregateTimings(
          steps,
          extractTelemetry?.latencyMs,
          performance.now() - runStartedAt,
        ),
        ...(extractTelemetry === undefined ? {} : { extractTelemetry }),
        ...(lastEnrichTelemetry === undefined ? {} : { enrichTelemetry: lastEnrichTelemetry }),
      };
    }
    lastDiagnostics = diagnosticsFrom(lint, tsc, http);
    lastStructuredDiagnostics = structuredDiagnostics;
  }

  return {
    done: false,
    reason: `bounded loop exhausted ${maxSteps} step(s): ${steps.at(-1)?.reason ?? "no steps ran"}`,
    steps,
    files,
    tree: lastTree,
    spec,
    timings: aggregateTimings(steps, extractTelemetry?.latencyMs, performance.now() - runStartedAt),
    ...(extractTelemetry === undefined ? {} : { extractTelemetry }),
    ...(lastEnrichTelemetry === undefined ? {} : { enrichTelemetry: lastEnrichTelemetry }),
  };
}
