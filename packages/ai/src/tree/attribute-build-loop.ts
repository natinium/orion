import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { FreeformUiSpec } from "../extract/freeform-extractor";
import { DecisionBatcher, type DecisionBatcherStats } from "../decide/decision-batcher";
import {
  goalThresholdFor,
  MAX_LOOP_STEPS,
  STALE_REPEAT_ACCEPT_THRESHOLD,
} from "../decide/loop-constants";
import {
  extractFreeformUiSpec,
  type ExtractTelemetrySink,
  type FreeformExtractTelemetry,
} from "../extract/freeform-extractor";
import { expandAttributeUiTree, type AttributeUiTree } from "./attribute-grammar";
import type { NarrowedCatalogCandidate } from "@orionstack/adapters";

/**
 * The bounded ATTRIBUTE-GRAMMAR build loop (Task 11C STEP 2) — the retired
 * POC Todo loop's verification machinery (hard gates, calibrated completion,
 * stale-tree circuit breaker) driving the UNIVERSAL grammar tree through
 * the coalesced DecisionBatcher.
 *
 * Path A (`grammar__path_covered` >= 0.70): compile the full generic UI and
 * verify every gate. Path B: install the decided components, emit the typed
 * slot skeleton, verify the SKELETON is clean, and return
 * `mode: 'path_b_slot'` with `awaitingMasterSlotFill: true`.
 */

/** The compile callback shape (compiler-backed; tests inject fakes). */
export interface AttributeCompileResult {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly mode: "path_a" | "path_b";
}

export interface AttributeLoopCallbacks {
  readonly compile: (tree: AttributeUiTree, step: number) => Promise<AttributeCompileResult>;
  readonly verifyLint: () => Promise<{ ok: boolean; output: string }>;
  readonly verifyTypecheck: () => Promise<{ ok: boolean; output: string }>;
  readonly probeHttp?: (url: string) => Promise<{
    ok: boolean;
    status: number;
    hasNextErrorOverlay: boolean;
    snippet?: string;
  }>;
}

export interface AttributeLoopOptions {
  readonly prompt: string;
  readonly spec?: FreeformUiSpec;
  readonly catalogCandidates: readonly NarrowedCatalogCandidate[];
  readonly decisionModel: ConstructorParameters<typeof DecisionBatcher>[0]["model"];
  readonly decisionModelId: string;
  /** Extraction model (optional — required only when no --spec is given). */
  readonly extractModel?: Parameters<typeof extractFreeformUiSpec>[1];
  readonly extractFallbackModel?: Parameters<typeof extractFreeformUiSpec>[1];
  readonly maxSteps?: number;
  readonly probeUrl?: string;
  readonly darkMode?: "dark" | "light";
  readonly themeTokens?: Readonly<Record<string, string>>;
  readonly entityName?: string;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly onExtractTelemetry?: (telemetry: FreeformExtractTelemetry) => void;
  readonly callbacks: AttributeLoopCallbacks;
}

export interface AttributeLoopStepTelemetry {
  readonly step: number;
  readonly mode: "path_a" | "path_b";
  readonly compileOk: boolean;
  readonly lintOk: boolean;
  readonly tscOk: boolean;
  readonly httpOk?: boolean;
  /** Compact oxlint output tail — present ONLY when `lintOk === false` (11I FIX 2: never an opaque boolean). */
  readonly lintOutputTail?: string;
  /** Compact tsc output tail — present ONLY when `tscOk === false`. */
  readonly tscOutputTail?: string;
  readonly goalComplete?: number;
  readonly goalThreshold: number;
  readonly batcher: DecisionBatcherStats;
}

export interface AttributeLoopResult {
  readonly done: boolean;
  readonly reason: string;
  readonly mode: "path_a" | "path_b";
  readonly files: readonly string[];
  readonly steps: readonly AttributeLoopStepTelemetry[];
  readonly tree: AttributeUiTree;
  readonly timings: {
    readonly extractMs: number;
    readonly decisionMs: number;
    readonly compileMs: number;
    readonly verifyMs: number;
    readonly totalMs: number;
  };
  readonly extractTelemetry?: FreeformExtractTelemetry;
  readonly circuitBroken: boolean;
  readonly slotContract?: {
    readonly slotFile: string;
    readonly importedComponents: readonly string[];
    readonly availableTokens: readonly string[];
    readonly promptSummary: string;
  };
  readonly awaitingMasterSlotFill?: boolean;
}

/** Identical-repeat fingerprint: structure + EXACT gate status. */
function repeatKey(
  tree: AttributeUiTree,
  compileOk: boolean,
  lintOk: boolean,
  tscOk: boolean,
  httpOk: boolean,
): string {
  return JSON.stringify({
    components: [...tree.selectedShadcnComponents].sort(),
    collection: tree.collectionView,
    shell: tree.shell,
    mode: tree.mode,
    gates: { compileOk, lintOk, tscOk, httpOk },
  });
}

/**
 * Task 11I FIX 2 — compact diagnostics tail for a failed gate: the last
 ~800 characters of combined tool output ride `steps[i]` so lint/type
 mismatches are never opaque booleans.
 */
function compactOutputTail(output: string): string {
  return output.trim().slice(-800);
}

/** Reads a probability out of a raw answer wrapper (with confidence fallback). */
function readProbability(answer: { answer: unknown; confidence: number }): number | undefined {
  const raw = answer.answer as { probability?: unknown } | undefined;
  return typeof raw?.probability === "number" ? raw.probability : answer.confidence;
}

/**
 * Runs the bounded attribute-grammar build loop. Fully deterministic
 * offline under an injected fake model + fake callbacks.
 */
export async function runAttributeBuildLoop(
  options: AttributeLoopOptions,
): Promise<AttributeLoopResult> {
  const maxSteps = Math.min(Math.max(options.maxSteps ?? 8, 1), MAX_LOOP_STEPS);
  const callbacks = options.callbacks;
  const steps: AttributeLoopStepTelemetry[] = [];
  const runStartedAt = performance.now();
  let files: readonly string[] = [];
  let lastTree: AttributeUiTree | undefined;
  let lastRepeatKey: string | undefined;
  let lastDiagnostics = "";

  // --spec bypasses extraction entirely (zero extract calls).
  const extractStartedAt = performance.now();
  let spec: FreeformUiSpec;
  let extractTelemetry: FreeformExtractTelemetry | undefined;
  if (options.spec !== undefined) {
    spec = options.spec;
  } else {
    if (options.extractModel === undefined) {
      throw new OrionError(
        "No --spec provided and no extraction model configured — pass an explicit extractModel or a --spec file.",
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
    spec = await extractFreeformUiSpec(options.prompt, options.extractModel, sink, {
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      ...(options.random === undefined ? {} : { random: options.random }),
      ...(options.extractFallbackModel === undefined
        ? {}
        : { fallbackModel: options.extractFallbackModel }),
    });
  }
  const extractMs = performance.now() - extractStartedAt;

  // The coalesced batcher: Wave 1 + Wave 2 + the completion judge all share
  // ONE batcher (single shared state, single billing context).
  const batcher = new DecisionBatcher({
    model: options.decisionModel,
    modelId: options.decisionModelId,
    // Task 11F BUG 2: the shared state carries the prompt + spec AND is
    // updated with the tree evidence after each step so the completion
    // judge sees dark mode, shell, collection view, components, and files.
    state: { prompt: options.prompt, spec },
    windowMs: 10,
    maxBatchSize: 50,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.random === undefined ? {} : { random: options.random }),
  });

  for (let step = 0; step < maxSteps; step += 1) {
    const decisionStartedAt = performance.now();
    const tree = await expandAttributeUiTree({
      prompt: options.prompt,
      spec,
      catalogCandidates: options.catalogCandidates,
      decisionBus: batcher,
      ...(options.darkMode === undefined ? {} : { darkMode: options.darkMode }),
      ...(options.themeTokens === undefined ? {} : { themeTokens: options.themeTokens }),
      ...(options.entityName === undefined ? {} : { entityName: options.entityName }),
    });
    const decisionMs = performance.now() - decisionStartedAt;
    lastTree = tree;
    lastTree = tree;
    // Task 11F BUG 2: the shared state updates with the tree evidence —
    // the completion judge sees darkMode, shell, collection view, and
    // selected components, not just the bare prompt.
    batcher.updateState({
      prompt: options.prompt,
      spec,
      treeEvidence: {
        mode: tree.mode,
        darkMode: tree.darkMode,
        shell: tree.shell,
        surface: tree.surface,
        collectionView: tree.collectionView,
        hasForm: tree.hasForm,
        hasFilterTabs: tree.hasFilterTabs,
        hasStats: tree.hasStats,
        selectedShadcnComponents: [...tree.selectedShadcnComponents],
        fields: tree.fields.map((f) => f.name),
      },
    });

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

    const lintOk = lint.ok;
    const tscOk = tsc.ok;
    const compileOk = compile.ok;
    const httpOk = http === undefined ? true : http.ok && !http.hasNextErrorOverlay;

    // Path B: the SKELETON is the deliverable — hard gates green means done
    // (the Master Agent fills the slot; no LLM completion judge needed).
    if (tree.mode === "path_b") {
      const allGatesGreen = compileOk && lintOk && tscOk && httpOk;
      const slotFile = files.find((file) => file.includes("-workspace.tsx")) ?? "";
      const entry: AttributeLoopStepTelemetry = {
        step,
        mode: "path_b",
        compileOk,
        lintOk,
        tscOk,
        ...(http === undefined ? {} : { httpOk }),
        ...(lintOk ? {} : { lintOutputTail: compactOutputTail(lint.output) }),
        ...(tscOk ? {} : { tscOutputTail: compactOutputTail(tsc.output) }),
        goalThreshold: goalThresholdFor(allGatesGreen),
        batcher: batcher.getStats(),
      };
      steps.push(entry);
      const done = allGatesGreen;
      const reason = done
        ? "path_b skeleton compiled and verified — awaiting the Master Agent slot fill"
        : [
            compileOk ? undefined : "compile failed",
            lintOk ? undefined : "oxlint failed",
            tscOk ? undefined : "tsc failed",
          ]
            .filter((part) => part !== undefined)
            .join("; ");
      return {
        done,
        reason,
        mode: "path_b",
        files,
        steps,
        tree,
        timings: {
          extractMs,
          decisionMs,
          compileMs,
          verifyMs: lintMs + tscMs,
          totalMs: performance.now() - runStartedAt,
        },
        ...(extractTelemetry === undefined ? {} : { extractTelemetry }),
        circuitBroken: false,
        slotContract: {
          slotFile,
          importedComponents: [...tree.selectedShadcnComponents],
          // Task 11J STEP 4: the FULL decided component list (every one is
          // installed and importable) + the decided design tokens — not a
          // hardcoded four-component subset.
          availableTokens: [...tree.selectedShadcnComponents, ...Object.keys(tree.themeTokens)],
          promptSummary: options.prompt.slice(0, 160),
        },
        awaitingMasterSlotFill: true,
      };
    }

    // Path A: the completion judge rides the SAME batcher (coalesced).
    // Task 11F BUG 2: the judge sees the FULL evidence — decided mode,
    // theme, shell, collection view, selected components, written files,
    // and every gate — so the calibration is accurate.
    const completion = await batcher.ask({
      key: "is_goal_complete",
      kind: "boolean",
      instructions:
        "Judge whether the emitted UI build is COMPLETE and CORRECT for the user's request.",
    });
    const goalProbability = readProbability(completion);

    const allGatesGreen = compileOk && lintOk && tscOk && httpOk;
    const goalThreshold = goalThresholdFor(allGatesGreen);
    const goalMet = goalProbability !== undefined && goalProbability >= goalThreshold;
    const unmetGates = [
      compileOk ? undefined : "compiler reported failure",
      lintOk ? undefined : "oxlint failed",
      tscOk ? undefined : "tsc failed",
      http === undefined ? undefined : httpOk ? undefined : "dev-server probe failed",
      goalMet ? undefined : `goal complete ${goalProbability ?? "n/a"} < ${goalThreshold}`,
    ].filter((part) => part !== undefined);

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
        ? `all gates green; accepted on identical repeat with borderline completion confidence ${goalProbability}`
        : "all gates green and goal complete"
      : circuitBroken
        ? `stale iteration circuit breaker: identical tree repeated with failing gates (${unmetGates.join("; ")})`
        : unmetGates.join("; ");

    const entry: AttributeLoopStepTelemetry = {
      step,
      mode: "path_a",
      compileOk,
      lintOk,
      tscOk,
      ...(http === undefined ? {} : { httpOk }),
      ...(lintOk ? {} : { lintOutputTail: compactOutputTail(lint.output) }),
      ...(tscOk ? {} : { tscOutputTail: compactOutputTail(tsc.output) }),
      ...(goalProbability === undefined ? {} : { goalComplete: goalProbability }),
      goalThreshold,
      batcher: batcher.getStats(),
    };
    steps.push(entry);

    if (done || circuitBroken) {
      return {
        done,
        reason,
        mode: "path_a",
        files,
        steps,
        tree,
        timings: {
          extractMs,
          decisionMs,
          compileMs,
          verifyMs: lintMs + tscMs,
          totalMs: performance.now() - runStartedAt,
        },
        ...(extractTelemetry === undefined ? {} : { extractTelemetry }),
        circuitBroken,
      };
    }
    lastDiagnostics = unmetGates.join("; ");
  }

  if (lastTree === undefined) {
    throw new OrionError("The attribute loop exhausted its steps without deciding a tree.", {
      code: "INTERNAL_ERROR",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
    });
  }
  return {
    done: false,
    reason: `build incomplete after ${maxSteps} step(s): ${lastDiagnostics || "gates never converged"}`,
    mode: lastTree.mode,
    files,
    steps,
    tree: lastTree,
    timings: {
      extractMs,
      decisionMs: 0,
      compileMs: 0,
      verifyMs: 0,
      totalMs: performance.now() - runStartedAt,
    },
    circuitBroken: false,
  };
}
