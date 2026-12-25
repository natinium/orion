import { EXIT_CODES, OrionError, PINNED_VERSIONS } from "@orionstack/core";
import { buildUnifiedOptionRegistry } from "@orionstack/adapters";
import { compileDecidedTree, type CompileDecidedTreeResult } from "@orionstack/compiler";
import {
  createOrionGoogleRegistry,
  GOAL_COMPLETE_THRESHOLD,
  missingApiKeyError,
  resolveGoogleApiKey,
  runDecisionBuildLoop,
  type DecisionLoopResult,
  type DecisionLoopStepTelemetry,
} from "@orionstack/ai";
import { existsSync, readFileSync } from "node:fs";
import { runProjectTool } from "@orionstack/exec";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";
/**
 * `orion build "<prompt>"` — the bounded Decision Loop build surface
 * (Task 10B STEP 5).
 *
 * Strictly decision-model driven: resolves the BYOK key (fails loudly with
 * exit 2 `MISSING_API_KEY` when unkeyed), runs the 2-pass batched loop,
 * compiles the decided tree through the guarded compiler, and verifies with
 * oxlint + tsc (+ a live dev-server probe under `--watch`). Human progress
 * streams on stderr; `--json` puts the structured telemetry envelope on
 * stdout. Zero offline guessing — there is no flag-only generation mode.
 */

export interface BuildCommandOptions {
  readonly diff?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly maxSteps?: number;
  readonly noInstall?: boolean;
  readonly overwrite?: boolean;
  readonly port?: number;
  readonly spec?: string;
  readonly watch?: boolean;
}

/** Injectable dependencies for deterministic tests. */
export interface BuildCommandDeps {
  /** Env map override (defaults to the process env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Credentials-file override for the keystore (tests). */
  readonly credentialsPath?: string;
  /** Registry factory override (tests inject a mock decision model). */
  readonly createRegistry?: typeof createOrionGoogleRegistry;
  /** Loop runner override (tests inject a deterministic fake). */
  readonly runLoop?: typeof runDecisionBuildLoop;
  /** Gate runner override (tests avoid real oxlint/tsc). */
  readonly runGate?: (cwd: string, gate: "lint" | "typecheck") => { ok: boolean; output: string };
  /** shadcn registry fetch override (tests stay fully offline). */
  readonly fetchFn?: typeof fetch;
  /** Dev-server supervisor factory override (tests inject a fake). */
  readonly startDevServer?: typeof import("@orionstack/harness").startDevServer;
}

/** Parses `--spec <jsonOrFile>`: inline JSON object or a file path. */
function loadSpec(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as unknown;
  }
  if (!existsSync(trimmed)) {
    throw new OrionError(`Spec file not found: ${trimmed}`, {
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand: 'orion build "<prompt>" --spec <file.json>',
    });
  }
  return JSON.parse(readFileSync(trimmed, "utf8")) as unknown;
}

/**
 * Runs one project toolchain gate DIRECTLY through the project's own bins
 * (Task 10D STEP 2 — no `pnpm exec`, no `.cmd` shim lookups, no DEP0190):
 * lint = `oxlint --type-aware .`, typecheck = `tsc --noEmit`.
 */
function defaultGate(cwd: string, gate: "lint" | "typecheck"): { ok: boolean; output: string } {
  const result =
    gate === "lint"
      ? runProjectTool(cwd, "oxlint", "oxlint", ["--type-aware", "."], {
          timeoutMs: 240_000,
        })
      : runProjectTool(cwd, "typescript", "tsc", ["--noEmit"], {
          timeoutMs: 240_000,
        });
  return {
    ok: result.status === 0,
    output: `${result.stdout}\n${result.stderr}`.slice(-4000),
  };
}

/** One human progress line per loop step (stderr only). */
function describeStep(entry: DecisionLoopStepTelemetry): string {
  const gates = [
    entry.compile.ok ? "compile ✓" : "compile ✗",
    entry.lintOk ? "lint ✓" : "lint ✗",
    entry.tscOk ? "tsc ✓" : "tsc ✗",
    entry.httpOk === undefined ? null : entry.httpOk ? "http ✓" : "http ✗",
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    `◆ step ${entry.step + 1}: ${gates} · goal=${entry.goalComplete ?? "n/a"} · ` +
    `p1=${entry.pass1?.questionCount ?? 0}q/${entry.pass1?.latencyMs ?? 0}ms` +
    (entry.pass2 === undefined
      ? ""
      : ` · p2=${entry.pass2.questionCount}q/${entry.pass2.latencyMs}ms`) +
    ` — ${entry.reason}`
  );
}

/**
 * Runs `orion build`. Exit codes: 0 done (all gates green + goal ≥ 0.85) ·
 * 2 validation/missing key · 1 loop finished without full verification.
 */
export async function runBuild(
  prompt: string | undefined,
  options: BuildCommandOptions,
  command: CommandContext,
  deps: BuildCommandDeps = {},
): Promise<number> {
  const { io } = command;
  const projectRoot = command.cwd;
  const promptText = (prompt ?? "").trim();

  if (promptText === "" && options.spec === undefined) {
    throw new OrionError("No build prompt provided.", {
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { required: "a prompt argument or --spec <jsonOrFile>" },
      fixCommand: 'orion build "a compact todo tracker" --json',
    });
  }

  const keystoreOptions = {
    ...(deps.env === undefined ? {} : { env: deps.env }),
    ...(deps.credentialsPath === undefined ? {} : { credentialsPath: deps.credentialsPath }),
  };
  const resolution = await resolveGoogleApiKey(keystoreOptions);
  if (resolution === null) {
    throw missingApiKeyError();
  }
  const registryFactory = deps.createRegistry ?? createOrionGoogleRegistry;
  const registry = registryFactory({ apiKey: resolution.key });

  const registrySnapshot = await buildUnifiedOptionRegistry({ projectRoot });

  // --spec bypasses the extraction call entirely (zero extract tokens).
  let specInput: unknown;
  if (options.spec !== undefined) {
    specInput = loadSpec(options.spec);
  }

  const runLoop = deps.runLoop ?? runDecisionBuildLoop;
  const runGate = deps.runGate ?? defaultGate;

  // --watch boots the dev server FIRST so every iteration paints live.
  let devServer:
    | {
        probeHealth(
          url: string,
        ): Promise<{ ok: boolean; status: number; hasNextErrorOverlay: boolean; snippet?: string }>;
        stop(): Promise<void>;
        url: string;
      }
    | undefined;
  if (options.watch === true) {
    const startServer = deps.startDevServer ?? (await import("@orionstack/harness")).startDevServer;
    devServer = await startServer({
      projectRoot,
      ...(options.port === undefined ? {} : { port: options.port }),
      onLog: (line) => io.stderr(`${line}\n`),
    });
    io.stderr(`◆ dev server live at ${devServer.url} — watch mode\n`);
  }

  try {
    const result: DecisionLoopResult = await runLoop({
      prompt: promptText === "" ? "Build the requested UI." : promptText,
      ...(specInput === undefined
        ? {}
        : {
            spec: specInput as never,
          }),
      options: registrySnapshot.options,
      decisionModel: registry.decisionModel,
      decisionModelId: registry.decisionModelId,
      extractModel: registry.extractModel,
      extractModelId: registry.extractModelId,
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      ...(devServer === undefined ? {} : { probeUrl: devServer.url }),
      callbacks: {
        compile: async (tree, step): Promise<CompileDecidedTreeResult> => {
          io.stderr(
            `◆ step ${step + 1}: compiling decided tree (shadcn cache → JSX emit → theme)\n`,
          );
          return compileDecidedTree({
            projectRoot,
            tree,
            dryRun: options.dryRun === true,
            diff: options.diff === true,
            overwrite: options.overwrite === true,
            noInstall: options.noInstall === true,
            ...(deps.fetchFn === undefined ? {} : { fetchFn: deps.fetchFn }),
          });
        },
        verifyLint: async () => {
          return runGate(projectRoot, "lint");
        },
        verifyTypecheck: async () => {
          return runGate(projectRoot, "typecheck");
        },
        ...(devServer === undefined
          ? {}
          : {
              probeHttp: async (url) => {
                const health = await devServer.probeHealth(
                  url.startsWith("http") ? url.replace(devServer.url, "") : url,
                );
                return health;
              },
            }),
        onStep: (entry) => {
          io.stderr(`${describeStep(entry)}\n`);
        },
      },
    });

    if (isJsonRequested(options)) {
      // Compact decision record for harness/bench consumers: the exact
      // structural choices + every raw reflected-option answer by key.
      const decisions = result.tree
        ? {
            layout: result.tree.layout,
            regions: result.tree.regions,
            themeTokens: result.tree.themeTokens,
            requiredShadcnComponents: result.tree.requiredShadcnComponents,
            requiredNpmDeps: result.tree.requiredNpmDeps,
            answers: result.tree.componentOptions,
          }
        : undefined;
      writeJsonData(
        io,
        "build",
        {
          done: result.done,
          files: result.files,
          ok: result.done,
          reason: result.reason,
          steps: result.steps,
          goalThreshold: GOAL_COMPLETE_THRESHOLD,
          ...(result.extractTelemetry === undefined
            ? {}
            : { extractTelemetry: result.extractTelemetry }),
          ...(decisions === undefined ? {} : { decisions }),
          pinnedVersions: Object.fromEntries(
            Object.entries(PINNED_VERSIONS).filter(([name]) =>
              ["zod", "@tanstack/react-form", "@tanstack/react-table"].includes(name),
            ),
          ),
        },
        // The top-level envelope MUST read ok:false when the loop finished
        // without full verification — `ok:true` alongside exit 1 broke every
        // harness that piped stdout through `jq -e` (Task 10D STEP 5).
        { ok: result.done },
      );
    } else {
      io.stderr(
        result.done
          ? `✔ build complete — ${result.files.length} file(s) verified (lint + tsc + goal ≥ ${GOAL_COMPLETE_THRESHOLD}).\n`
          : `✗ build incomplete after ${result.steps.length} step(s): ${result.reason}\n`,
      );
    }
    return result.done ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
  } finally {
    await devServer?.stop();
  }
}
