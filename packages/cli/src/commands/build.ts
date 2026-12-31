import { EXIT_CODES, OrionError, PINNED_VERSIONS, type RichContextPacket } from "@orionstack/core";
import { runOrchestratedBuild } from "@orionstack/harness";
import { narrowShadcnCatalog } from "@orionstack/adapters";
import { compileAttributeTree } from "@orionstack/compiler";
import {
  createOrionGoogleRegistry,
  goalThresholdFor,
  missingApiKeyError,
  resolveGoogleApiKey,
  runAttributeBuildLoop,
  type AttributeLoopResult,
  type AttributeLoopStepTelemetry,
  type AttributeCompileResult,
} from "@orionstack/ai";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@orionstack/compiler";
import { buildProjectGraph } from "@orionstack/graph";
import { runProjectTool } from "@orionstack/exec";
import { ORION_LINT_ARGS } from "@orionstack/security";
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
  /**
   * Task 11B STEP 4: rich context packet (inline JSON or file path) from
   * the calling agent — brand mood, audience, visual direction, domain
   * constraints feed the Wave 0 selection + worker decisions.
   */
  readonly context?: string;
  readonly diff?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly maxSteps?: number;
  readonly noInstall?: boolean;
  /** Task 10H STEP 1: open the app in the browser for the live waves. */
  readonly open?: boolean;
  readonly overwrite?: boolean;
  readonly port?: number;
  /**
   * Progressive live HMR waves (Task 10G STEP 4): `true` forces the 4-wave
   * build, `false` forces the single atomic flush, `undefined` auto-detects
   * (on when `--watch` is set or a detached dev server is alive).
   */
  readonly progressive?: boolean;
  readonly spec?: string;
  /** Task 12A STEP 4 — full probabilities/logs in --json (default: compact). */
  readonly verbose?: boolean;
  /**
   * Task 12A STEP 3 — the multi-page route slice (`/orders` →
   * `<appDir>/orders/page.tsx` + shared nav). Omitted = the homepage slice
   * (guarded by EXISTING_HOMEPAGE_PROTECTED on brownfield repos).
   */
  readonly route?: string;
  /** Task 12A STEP 2 — restyle an EXISTING shadcn theme (default: respect it). */
  readonly restyle?: boolean;
  /** Task 11B STEP 4: explicit specialist-worker override (comma list). */
  readonly workers?: string;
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
  readonly runLoop?: typeof runAttributeBuildLoop;
  /**
   * Task 11B STEP 4: orchestrator runner override — tests inject a fake
   * that simply delegates to hooks.buildUi so the injected fake loop runs
   * without any real Wave 0 decision call.
   */
  readonly runOrchestrator?: typeof runOrchestratedBuild;
  /** Gate runner override (tests avoid real oxlint/tsc). */
  readonly runGate?: (cwd: string, gate: "lint" | "typecheck") => { ok: boolean; output: string };
  /** shadcn registry fetch override (tests stay fully offline). */
  readonly fetchFn?: typeof fetch;
  /** Dev-server supervisor factory override (tests inject a fake). */
  readonly startDevServer?: typeof import("@orionstack/harness").startDevServer;
}

/**
 * Parses `--context <jsonOrFile>` into a RichContextPacket: inline JSON or
 * a file path. The prompt field defaults from the positional prompt when
 * absent, so `orion build "<prompt>" --context ctx.json` reads naturally.
 */
function loadRichContext(raw: string, fallbackPrompt: string): RichContextPacket {
  const trimmed = raw.trim();
  const parsed = (trimmed.startsWith("{")
    ? (JSON.parse(trimmed) as unknown)
    : existsSync(trimmed)
      ? (JSON.parse(readFileSync(trimmed, "utf8")) as unknown)
      : (() => {
          throw new OrionError(`Context file not found: ${trimmed}`, {
            code: "MISSING_REQUIRED_FLAGS",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            fixCommand: 'orion build "<prompt>" --context <ctx.json>',
          });
        })()) as unknown as RichContextPacket;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OrionError("The --context payload must be a JSON object (RichContextPacket).", {
      code: "CONFIG_INVALID",
    });
  }
  const record = parsed as unknown as Record<string, unknown>;
  if (typeof record["prompt"] !== "string" || (record["prompt"] as string).trim() === "") {
    record["prompt"] = fallbackPrompt;
  }
  return record as unknown as RichContextPacket;
}

/** Parses `--workers "a,b,c"` into a clean id list. */
function parseWorkers(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const ids = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return ids.length === 0 ? undefined : ids;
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
 * lint = `oxlint .` (Task 11I FIX 2: EXACTLY the `orion check` invocation —
 * the old `--type-aware` variant enabled TS-service rules the scaffolded
 * app fails, so build reported lintOk:false while `orion check` passed the
 * identical project), typecheck = `tsc --noEmit`.
 */
export function defaultGate(
  cwd: string,
  gate: "lint" | "typecheck",
): { ok: boolean; output: string } {
  const result =
    gate === "lint"
      ? runProjectTool(cwd, "oxlint", "oxlint", ORION_LINT_ARGS, {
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
function describeStep(entry: AttributeLoopStepTelemetry): string {
  const gates = [
    entry.compileOk ? "compile ✓" : "compile ✗",
    entry.lintOk ? "lint ✓" : "lint ✗",
    entry.tscOk ? "tsc ✓" : "tsc ✗",
    entry.httpOk === undefined ? null : entry.httpOk ? "http ✓" : "http ✗",
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    `◆ step ${entry.step + 1}: ${gates} · goal=${entry.goalComplete ?? "n/a"} · ` +
    `mode=${entry.mode} · batched=${entry.batcher.totalQuestions}q → ${entry.batcher.apiCallsExecuted} call(s)`
  );
}

/** Compact 1-line stage-timing summary (stderr; Task 10E STEP 4c). */
function describeTimings(timings: AttributeLoopResult["timings"]): string {
  const parts: string[] = [];
  const push = (label: string, ms: number | undefined): void => {
    if (ms !== undefined && ms > 0) {
      parts.push(`${label} ${formatMs(ms)}`);
    }
  };
  push("extract", timings.extractMs);
  push("decide", timings.decisionMs);
  push("compile", timings.compileMs);
  push("verify", timings.verifyMs);
  return `◆ timings: ${parts.join(" · ")} · total ${formatMs(timings.totalMs)}`;
}

/** Human milliseconds: under 1s as `312ms`, else seconds `4.9s` / minutes. */
function formatMs(ms: number): string {
  if (ms < 1_000) {
    return `${Math.round(ms)}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1_000).toFixed(1)}s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/**
 * Resolves the Task 10G STEP 4 progressive mode: explicit `--progressive` /
 * `--no-progressive` wins; otherwise ON when `--watch` is set OR a detached
 * dev server (`.orion/dev.pid`) is alive AND this is not a dry-run AND CI
 * is not driving — the user literally watches the app assemble wave-by-wave
 * in the browser their `orion dev start --open` opened.
 */
async function resolveProgressive(
  options: BuildCommandOptions,
  projectRoot: string,
): Promise<boolean> {
  if (options.progressive === false) {
    return false;
  }
  let devServerLive = false;
  if (options.watch !== true) {
    const { readDevServerEndpoint } = await import("@orionstack/harness");
    devServerLive = readDevServerEndpoint(projectRoot) !== undefined;
  }
  const auto =
    (options.watch === true || devServerLive) &&
    options.dryRun !== true &&
    process.env["CI"] !== "true";
  return options.progressive === true || auto;
}

/**
 * Runs `orion build`. Exit codes: 0 done (all gates green + goal ≥ calibrated
 * threshold — 0.70 with every gate green, else 0.85) · 2 validation/missing
 * key · 1 loop finished without full verification.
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

  // Task 12A STEP 3 — brownfield perception + the HOMEPAGE GUARD.
  const conventions = buildProjectGraph(projectRoot, { save: true }).conventions;
  if (options.route === undefined) {
    const homepage = `${conventions.appDir ?? "src/app"}/page.tsx`;
    if (existsSync(join(projectRoot, homepage))) {
      // Pristine = untouched post-init content (the greenfield canvas) —
      // anything else is a REAL user app and Orion must not overwrite it.
      const scaffoldPath = join(projectRoot, ".orion", "scaffold.json");
      let isPristine = false;
      if (existsSync(scaffoldPath)) {
        try {
          const record = JSON.parse(readFileSync(scaffoldPath, "utf8")) as {
            pristineHashes?: Record<string, string>;
          };
          const recorded = record.pristineHashes?.[homepage];
          isPristine =
            recorded !== undefined &&
            recorded === sha256Hex(readFileSync(join(projectRoot, homepage), "utf8"));
        } catch {
          isPristine = false;
        }
      }
      if (!isPristine) {
        throw new OrionError(
          `This project already has a custom ${homepage}. Orion protects existing homepages — build a route slice instead.`,
          {
            code: "EXISTING_HOMEPAGE_PROTECTED",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            details: { homepage, protectedBy: "brownfield homepage guard (Task 12A)" },
            fixCommand:
              'orion build "<prompt>" --route /<feature> (or --route / --overwrite to replace the homepage)',
          },
        );
      }
    }
  }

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

  // Task 11C: the unified registry snapshot was replaced by the narrowed
  // upstream shadcn catalog (MiniSearch + anchors) + the recipe options.

  // --spec bypasses the extraction call entirely (zero extract tokens).
  let specInput: unknown;
  if (options.spec !== undefined) {
    specInput = loadSpec(options.spec);
  }

  const runLoop = deps.runLoop ?? runAttributeBuildLoop;
  // Task 11C STEP 1: the narrowed upstream catalog candidates (MiniSearch
  // + anchors, <= 35) feed Wave 1's coalesced component scan.
  const catalogCandidates = narrowShadcnCatalog({
    prompt: promptText === "" ? "Build the requested UI." : promptText,
  });
  const runGate = deps.runGate ?? defaultGate;
  // Task 10G STEP 4: progressive live HMR waves — auto-on when a dev server
  // is live (or --watch), force-off with --no-progressive, force-on with
  // --progressive, and never under dry-run/CI.
  const progressive = await resolveProgressive(options, projectRoot);
  if (progressive) {
    io.stderr(
      "◆ progressive live build: 4 HMR waves (theme+shell → form → display → tabs/stats)\n",
    );
  }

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

  // Task 10H STEP 1: validate the recorded dev-server endpoint (pid file)
  // — BOTH the pid AND an HTTP 200 on that exact port must hold. A stale
  // record (dead pid, or a pid whose port stopped answering) is warned about
  // loudly instead of silently painting waves at a dead URL.
  const harness = await import("@orionstack/harness");
  const recordedEndpoint = harness.readDevServerEndpoint(projectRoot);
  if (recordedEndpoint !== undefined) {
    const endpointUrl = `http://127.0.0.1:${recordedEndpoint.port}`;
    const endpointHealth = await harness.probeHealthUrl(endpointUrl);
    if (!endpointHealth.ok) {
      io.stderr(
        `⚠ stale dev-server record: pid ${recordedEndpoint.pid} is alive but ${endpointUrl} does not answer a healthy app (status ${endpointHealth.status}) — run \`orion dev start --open\` to reboot; progressive waves will still flush but nothing paints live.\n`,
      );
    }
  }
  // Task 10H STEP 1: `--open` on build — when no dev server is live, boot
  // the supervisor on a free incremental port and open the browser BEFORE
  // Wave 1; when one is live, just (re-)open its verified URL.
  if (options.open === true && options.dryRun !== true && devServer === undefined) {
    if (recordedEndpoint !== undefined) {
      const openResult = await harness.openInBrowser(`http://127.0.0.1:${recordedEndpoint.port}`);
      io.stderr(
        openResult.opened
          ? `◆ opened the live dev server at http://127.0.0.1:${recordedEndpoint.port}\n`
          : `⚠ could not open the browser: ${openResult.error ?? "unknown"}\n`,
      );
    } else {
      const startServer = deps.startDevServer ?? harness.startDevServer;
      devServer = await startServer({
        projectRoot,
        ...(options.port === undefined ? {} : { port: options.port }),
        onLog: (line) => io.stderr(`${line}\n`),
      });
      const openResult = await harness.openInBrowser(devServer.url);
      io.stderr(
        openResult.opened
          ? `◆ dev server live at ${devServer.url} — opened in the browser\n`
          : `◆ dev server live at ${devServer.url} — browser not opened${openResult.error === undefined ? "" : ` (${openResult.error})`}\n`,
      );
    }
  }
  // The exact live URL the waves paint against (selected port, verified).
  const liveWaveUrl =
    devServer?.url ??
    (recordedEndpoint !== undefined ? `http://127.0.0.1:${recordedEndpoint.port}` : undefined);

  // Task 11B STEP 4: the ORCHESTRATOR wraps the proven decision loop —
  // Wave 0 selects the specialist workers, worker questions coalesce
  // through the batcher, shared-resource commits serialize through the
  // lock manager, and verification runs in true parallel.
  const richContext: RichContextPacket =
    options.context === undefined
      ? { prompt: promptText === "" ? "Build the requested UI." : promptText }
      : loadRichContext(
          options.context,
          promptText === "" ? "Build the requested UI." : promptText,
        );
  const explicitWorkers = parseWorkers(options.workers);
  if (explicitWorkers !== undefined) {
    io.stderr(`◆ explicit workers: ${explicitWorkers.join(", ")}\n`);
  }

  // The compiler-backed recipe option resolver (host-owned tool knowledge).
  const compiler = await import("@orionstack/compiler");
  const recipeOptionsResolver = async (recipeId: string): Promise<Record<string, unknown>> => {
    if (recipeId === "nextjs-app") {
      const { DEFAULT_SCAFFOLD_DECISIONS } = await import("@orionstack/ai");
      return {
        cnaBin: compiler.resolveCreateNextAppBin(),
        projectRoot,
        projectName: "",
        flags: compiler.officialCnaFlags(DEFAULT_SCAFFOLD_DECISIONS),
      };
    }
    if (recipeId === "shadcn") {
      return { shadcnBin: compiler.resolveShadcnBin(), projectRoot, style: "nova", base: "radix" };
    }
    return {};
  };
  const builtinRecipesDir = compiler.resolveBuiltinRecipesDir();

  try {
    // Task 10E STEP 2: files the loop itself wrote in earlier steps may be
    // updated again by later steps without tripping the user-owned guard.
    const loopOwnedPaths = new Set<string>();
    let loopResult: AttributeLoopResult | undefined;
    const runOrchestrator = deps.runOrchestrator ?? runOrchestratedBuild;
    const orchestrated = await runOrchestrator({
      projectRoot,
      richContext,
      model: registry.decisionModel,
      modelId: registry.decisionModelId,
      ...(explicitWorkers === undefined ? {} : { explicitWorkers }),
      ...(options.watch === true ? { watch: true } : {}),
      ...(options.open === true ? { open: true } : {}),
      ...(options.dryRun === true ? { dryRun: true } : {}),
      verify: {
        lint: false,
        typecheck: false,
        formatCheck: false,
        // The loop's own gates cover lint/tsc per step; the orchestrator's
        // Stage 4 adds the live HTTP probe when a dev server paints.
        ...(liveWaveUrl === undefined ? {} : { probeUrl: liveWaveUrl }),
      },
      hooks: {
        recipeOptionsResolver,
        builtinDir: builtinRecipesDir,
        startDevServer: async (hookOptions) => {
          const started = await harness.startDetachedDevServer({
            projectRoot,
            open: hookOptions.open,
          });
          return { url: started.url, pid: started.pid, logPath: started.logPath };
        },
        buildUi: async (hookCtx) => {
          const result: AttributeLoopResult = await runLoop({
            prompt: hookCtx.richContext.prompt,
            ...(specInput === undefined
              ? {}
              : {
                  spec: specInput as never,
                }),
            catalogCandidates,
            decisionModel: registry.decisionModel,
            decisionModelId: registry.decisionModelId,
            extractModel: registry.extractModel,
            extractFallbackModel: registry.extractFallbackModel,
            // Task 10F STEP 3: automatic lite→flash fallback (absent when the
            // caller pinned ORION_EXTRACT_MODEL / an explicit id).
            ...(registry.extractFallbackModel === undefined
              ? {}
              : {
                  extractFallbackModel: registry.extractFallbackModel,
                  extractFallbackModelId: registry.extractFallbackModelId,
                }),
            ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
            ...(devServer === undefined ? {} : { probeUrl: devServer.url }),
            callbacks: {
              // Task 10F STEP 4: `CompileDecidedTreeResult` carries `timings` in the
              // exact loop shape — returning it directly propagates shadcn/install/
              // emit/oxfmt/flush stage timings into the run telemetry structurally
              // (the Round 2 mapping gap reported them all as `0`).
              compile: async (tree, step): Promise<AttributeCompileResult> => {
                io.stderr(
                  `◆ step ${step + 1} [${tree.mode}]: compiling attribute tree (shadcn → emit → theme)\n`,
                );
                const compiled = await compileAttributeTree({
                  projectRoot,
                  tree,
                  dryRun: options.dryRun === true,
                  diff: options.diff === true,
                  overwrite: options.overwrite === true,
                  noInstall: options.noInstall === true,
                  ...(deps.fetchFn === undefined ? {} : { fetchFn: deps.fetchFn }),
                  ...(loopOwnedPaths.size === 0 ? {} : { loopOwnedPaths: [...loopOwnedPaths] }),
                  // Task 10G STEP 4: progressive live HMR waves + per-wave stderr.
                  ...(progressive ? { progressive: true } : {}),
                  // Task 11J STEP 2: the HMR-settle wave barrier — wait for
                  // the browser to actually PAINT each wave before the next.
                  ...(progressive && liveWaveUrl !== undefined ? { liveDevUrl: liveWaveUrl } : {}),
                  ...(progressive
                    ? {
                        onWaveFlush: (event) => {
                          io.stderr(
                            `⚡ HMR Wave ${event.wave}/${event.totalWaves}: ${event.label}` +
                              (liveWaveUrl === undefined ? "\n" : ` → ${liveWaveUrl}\n`),
                          );
                        },
                      }
                    : {}),
                });
                // Task 10H STEP 1: Wave 4 completes the workspace — confirm the
                // live URL actually answers a healthy HTTP 200 app render.
                if (progressive && liveWaveUrl !== undefined && recordedEndpoint !== undefined) {
                  const waveHealth = await harness.probeHealthUrl(liveWaveUrl);
                  io.stderr(
                    waveHealth.ok
                      ? `⚡ live check: HTTP ${waveHealth.status} — the app is painting at ${liveWaveUrl}\n`
                      : `⚠ live check failed: ${liveWaveUrl} answered ${waveHealth.status} (error overlay: ${waveHealth.hasNextErrorOverlay ? "yes" : "no"})\n`,
                  );
                }
                for (const path of [
                  ...compiled.flush.written,
                  ...compiled.flush.updated,
                  ...compiled.flush.merged.map((entry) => entry.path),
                ]) {
                  loopOwnedPaths.add(path);
                }
                return {
                  ok: compiled.ok,
                  files: [...compiled.files],
                  mode: compiled.ok ? tree.mode : tree.mode,
                };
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
            },
          });
          loopResult = result;
          return { ok: result.done, files: [...result.files], done: result.done };
        },
      },
    });
    const result: AttributeLoopResult = await (async () => {
      if (loopResult !== undefined) {
        return loopResult;
      }
      // Non-UI orchestration (ui-tree skipped): the loop never ran — surface
      // an honest no-UI-built result with the orchestrator's verification.
      return {
        done: orchestrated.done,
        reason: orchestrated.done
          ? "orchestration verified (no UI build requested)"
          : "orchestration verification failed",
        mode: "path_a",
        files: [...orchestrated.files],
        steps: [],
        tree: {
          mode: "path_a",
          entityName: "app",
          heading: "App",
          inputPlaceholder: "",
          submitLabel: "Add",
          emptyStateText: "No items yet.",
          fields: [],
          filterLabels: [],
          shell: "centered_container",
          surface: "plain",
          maxWidth: "lg",
          hasHeader: true,
          hasForm: false,
          hasFilterTabs: false,
          hasStats: false,
          collectionView: "none",
          selectedShadcnComponents: [],
          requiredNpmDeps: [],
          darkMode: "dark",
          themeTokens: {},
          answers: {},
        } as never,
        timings: {
          totalMs: 0,
          extractMs: 0,
          decisionMs: 0,
          compileMs: 0,
          verifyMs: orchestrated.verification.totalMs,
        },
        extractTelemetry: undefined,
        circuitBroken: false,
      } as unknown as AttributeLoopResult;
    })();

    if (isJsonRequested(options)) {
      // Task 12A STEP 4 — COMPACT by default: the raw probability maps and
      // orchestrator logs waste ~2,200 tokens inside agent contexts on
      // every turn. `--verbose` restores the full telemetry.
      const verbose = options.verbose === true;
      const decisions = result.tree
        ? {
            mode: result.tree.mode,
            shell: result.tree.shell,
            surface: result.tree.surface,
            collectionView: result.tree.collectionView,
            hasForm: result.tree.hasForm,
            hasFilterTabs: result.tree.hasFilterTabs,
            hasStats: result.tree.hasStats,
            fields: result.tree.fields,
            filterLabels: result.tree.filterLabels,
            themeTokens: result.tree.themeTokens,
            selectedShadcnComponents: result.tree.selectedShadcnComponents,
            requiredNpmDeps: result.tree.requiredNpmDeps,
            ...(verbose ? { answers: result.tree.answers } : {}),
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
          circuitBroken: result.circuitBroken === true,
          steps: verbose
            ? result.steps
            : result.steps.map((step) => ({
                step: step.step,
                mode: step.mode,
                compileOk: step.compileOk,
                lintOk: step.lintOk,
                tscOk: step.tscOk,
                ...(step.lintOutputTail === undefined
                  ? {}
                  : { lintOutputTail: step.lintOutputTail }),
                ...(step.tscOutputTail === undefined ? {} : { tscOutputTail: step.tscOutputTail }),
                ...(step.httpOk === undefined ? {} : { httpOk: step.httpOk }),
                goalComplete: step.goalComplete,
                goalThreshold: step.goalThreshold,
                // Task 11C consumers (bench/run-poc-ab) read the batcher
                // stats per step — compact keeps them, drops only the raw
                // probability ANSWER maps and orchestrator logs.
                batcher: step.batcher,
              })),
          timings: result.timings,
          goalThreshold: result.steps.at(-1)?.goalThreshold ?? goalThresholdFor(true),
          // Task 11B STEP 4: worker selection + batcher coalescing telemetry.
          ...(verbose
            ? { workers: orchestrated.workers }
            : { workerSummary: orchestrated.workers.selected }),
          batcher: orchestrated.batcher,
          ...(verbose ? { orchestratorLog: orchestrated.log } : {}),
          ...(result.extractTelemetry === undefined
            ? {}
            : { extractTelemetry: result.extractTelemetry }),
          mode: result.mode,
          ...(result.slotContract === undefined ? {} : { slotContract: result.slotContract }),
          ...(result.awaitingMasterSlotFill === undefined
            ? {}
            : { awaitingMasterSlotFill: result.awaitingMasterSlotFill }),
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
      const lastThreshold = result.steps.at(-1)?.goalThreshold ?? goalThresholdFor(true);
      io.stderr(
        `◆ workers: core=[${orchestrated.workers.core.join(", ")}] selected=[${orchestrated.workers.selected.join(", ") || "none"}] skipped=[${orchestrated.workers.skipped.join(", ") || "none"}]\n`,
      );
      io.stderr(
        `◆ batcher: ${orchestrated.batcher.totalQuestions} questions → ${orchestrated.batcher.apiCallsExecuted} API call(s) (${orchestrated.batcher.shards} shard(s))\n`,
      );
      io.stderr(
        result.done
          ? `✔ build complete — ${result.files.length} file(s) verified (lint + tsc + goal ≥ ${lastThreshold}).\n`
          : `✗ build incomplete after ${result.steps.length} step(s): ${result.reason}\n`,
      );
    }
    // Task 10E STEP 4c: one compact human-readable timing line on stderr.
    const lastStep = result.steps.at(-1);
    if (lastStep !== undefined) {
      io.stderr(`${describeStep(lastStep)}\n`);
    }
    io.stderr(`${describeTimings(result.timings)}\n`);
    return result.done ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
  } finally {
    await devServer?.stop();
  }
}
