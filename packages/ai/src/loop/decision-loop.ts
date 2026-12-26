import type {
  Experimental_DecisionModelV4,
  Experimental_ExtractionModelV4,
} from "@ai-sdk/provider";
import { createHash } from "node:crypto";
import type { UnifiedOption } from "@orionstack/adapters";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { guardedDecide, type DecisionCallTelemetry } from "../decide/call-guard";
import {
  extractFreeformUiSpec,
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
  type DecidedUiTree,
  type Pass1Answers,
  type Pass2Answers,
} from "./ui-tree";

/**
 * The Bounded Decision Loop (Task 10B STEP 3).
 *
 * Hard invariants:
 * - Strictly decision-model driven: every choice comes from a real
 *   `experimental_decide` call; there is no offline fallback and no
 *   flag-only assembly.
 * - Bounded: at most `maxSteps` iterations (default 8, hard cap 10).
 * - Terminates `{ done: true }` ONLY when oxlint AND tsc AND (when a probe
 *   URL is configured) HTTP 200-without-Next-error-overlay ALL pass AND the
 *   completion check (`is_goal_complete` noul probability) is >= 0.85.
 * - Full step-by-step telemetry is returned for `--json` consumers.
 */

/** Default iteration bound. */
export const DEFAULT_MAX_STEPS = 8;

/** Hard iteration ceiling (clamped, never exceeded). */
export const MAX_LOOP_STEPS = 10;

/** Completion-check probability required to declare the goal met. */
export const GOAL_COMPLETE_THRESHOLD = 0.85;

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
  /** Real extraction-call usage (present ONLY in standalone mode, no --spec). */
  readonly extractTelemetry?: FreeformExtractTelemetry;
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

/** Canonical hash of (decided tree + diagnostics) for stale detection. */
function iterationHash(tree: DecidedUiTree, diagnostics: LoopDiagnostics): string {
  return createHash("sha256").update(JSON.stringify({ tree, diagnostics })).digest("hex");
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
  return {
    ...(extractMs === undefined ? {} : { extractMs }),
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
  let lastIterationHash: string | undefined;

  // --spec bypasses extraction entirely (zero extract calls).
  let spec: FreeformUiSpec;
  let extracted = false;
  let extractTelemetry: FreeformExtractTelemetry | undefined;
  if (options.spec !== undefined) {
    spec = options.spec;
  } else {
    if (options.extractModel === undefined) {
      throw new OrionError(
        "No --spec provided and no extraction model configured — pass an explicit extractModel (gemini-3.5-flash) or a --spec file.",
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
    spec = await extractFreeformUiSpec(options.prompt, options.extractModel, sink);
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

    // ── Pass 2: child components for ONLY the active regions ───────────
    const pass2Plan = buildPass2Questions(activeRegions, options.options, options.prompt, spec);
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
    const tree = buildDecidedUiTree(spec, pass1Answers, pass2Answers);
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
      state: {
        prompt: options.prompt,
        spec,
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
            "Given the shared state (the user's request and the verification results), judge whether the emitted UI fully satisfies the request with no remaining structural problems.",
          criteria: {
            true: "The emitted UI fully satisfies the request; nothing structural remains broken.",
            false: "Something structural is still missing, wrong, or broken.",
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
    const goalMet = goalProbability !== undefined && goalProbability >= GOAL_COMPLETE_THRESHOLD;
    const done = compileOk && lintOk && tscOk && httpOk && goalMet;
    const reason = done
      ? "all gates green and goal complete"
      : [
          compileOk ? undefined : "compiler reported failure",
          lintOk ? undefined : "oxlint failed",
          tscOk ? undefined : "tsc failed",
          http === undefined ? undefined : httpOk ? undefined : "dev-server probe failed",
          goalMet
            ? undefined
            : `goal complete ${goalProbability ?? "n/a"} < ${GOAL_COMPLETE_THRESHOLD}`,
        ]
          .filter((part) => part !== undefined)
          .join("; ");

    const entry: DecisionLoopStepTelemetry = {
      step,
      extracted: extracted && step === 0,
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
      };
    }

    // Stale-iteration circuit breaker (Task 10D STEP 3): when the decided
    // tree AND the gate diagnostics hash identically to the previous failing
    // iteration, re-asking the same questions is guaranteed to reproduce the
    // same failure — stop instead of burning the remaining API calls.
    const currentHash = iterationHash(tree, structuredDiagnostics);
    const isStale = lastIterationHash !== undefined && currentHash === lastIterationHash;
    lastIterationHash = currentHash;
    if (isStale) {
      return {
        done: false,
        reason: `stale iteration circuit breaker: step ${step + 1} repeated the identical decided tree with failing gates (${reason})`,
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
  };
}
