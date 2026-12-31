import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { OrionError, PINNED_VERSIONS } from "@orionstack/core";
import { detectPackageManager, runPackageManager } from "@orionstack/exec";
import { discoverRecipes, executeRecipe, type ExecuteRecipeResult } from "@orionstack/recipes";
import type { AttributeUiTree } from "@orionstack/ai";
import type { EmitWaveStage } from "./ast/attribute-grammar-emitter";

/** Per-stage wall-clock timings carried on the compile result (Task 10F STEP 4). */
export interface CompileStageTimings {
  readonly shadcnMs: number;
  readonly emitMs: number;
  readonly flushMs: number;
  readonly oxfmtMs: number;
  readonly pnpmInstallMs: number;
}
import {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  applyTitleToLayout,
} from "./ast/decided-theme";
import { fixSelfReferencingFontVars } from "./ast/css-vars";
import { formatPathsWithOxfmt } from "./format";
import { emitAttributeUiTree, type EmitPaths } from "./ast/attribute-grammar-emitter";
import {
  pageFileForRoute,
  upsertRoutesRegistry,
  emitAppNav,
  wireAppNavIntoLayout,
} from "./ast/nav-registry";
import { emitPathBSlotSkeleton } from "./ast/path-b-slot-emitter";
import { mergeRequiredDependencies } from "./deps-merge";
import { installShadcnComponents, type InstallShadcnComponentsResult } from "./shadcn-cache";
import { resolveBuiltinRecipesDir } from "./compilers/init-compiler";
import {
  OFFICIAL_SHADCN_VERSION,
  resolveShadcnBin,
  SHADCN_BASES,
  SHADCN_PRESET_STYLES,
} from "./scaffold/shadcn-cli";
import { createVfs, type VirtualFileSystem } from "./vfs";
import {
  flushVfsWithGuardrails,
  PRISTINE_TRACKED_PATHS,
  sha256Hex,
  type FlushResult,
  type PromptOverwrite,
} from "./guardrails/flush";

/**
 * App-level surfaces the official `shadcn` CLI mutates as an EXEC side
 * effect (Task 11E BUG 2 list, shared by the post-shadcn oxfmt pass and the
 * Task 11H FIX 1 loop-ownership/pristine refresh). The recipe engine tracks
 * write-file steps only, so these NEVER appear in `touchedPaths`.
 */
const SHADCN_APP_SURFACES = [
  "src/lib/utils.ts",
  "tsconfig.json",
  "src/app/globals.css",
  "src/app/layout.tsx",
  "src/app/page.tsx",
] as const;

/**
 * Build compiler (Task 10B STEP 4, revised Task 10E STEP 4, Task 10G STEP 2/4).
 *
 * Orchestrates the deterministic pipeline for one decided tree:
 * shadcn registry cache (official upstream payloads) → pure TSX emitter →
 * decided `@theme` tokens + light/dark mode → pinned dependency merge →
 * VFS guardrail flush → oxfmt. `--no-install` / `--dry-run` are honored;
 * the actual `pnpm install` runs only when real deps were merged and the
 * run is not a preview.
 *
 * Task 10G STEP 4 — progressive live HMR waves: when `progressive` is set
 * (auto-enabled by the CLI while a dev server is live), the decided UI is
 * flushed in up to 4 COMPILABLE waves — theme & shell → +input form →
 * +display list & badges → +filter tabs/stats — so a live dev server
 * visibly assembles the app wave-by-wave in the browser. The single
 * `pnpm install` and every shadcn component land BEFORE wave 1, so no wave
 * can ever trigger a Next.js broken-import error overlay. Every wave
 * flushes through the same guardrails and produces valid TS; the final
 * wave's output is byte-identical to a non-progressive compile.
 *
 * Task 10G STEP 2 — pristineHashes: `.orion/scaffold.json`'s recorded
 * post-init hashes let a clean canvas update `page.tsx` / `layout.tsx` /
 * `globals.css` / the smoke test WITHOUT `--overwrite` (the user never
 * edited them), and the record is refreshed with the post-oxfmt hashes of
 * everything the build wrote so repeat builds stay clean too.
 */

export interface CompileAttributeTreeOptions {
  /** Absolute project root (the base canvas). */
  readonly projectRoot: string;
  /** The validated attribute-grammar tree. */
  readonly tree: AttributeUiTree;
  /** Preview mode — touches zero disk files. */
  readonly dryRun?: boolean;
  /** Implies dryRun + per-file diffs in the flush result. */
  readonly diff?: boolean;
  /** Overwrite conflicting user-owned files. */
  readonly overwrite?: boolean;
  /** Skip `pnpm install` even when dependencies were merged. */
  readonly noInstall?: boolean;
  /** TTY overwrite prompt (interactive sessions). */
  readonly promptOverwrite?: PromptOverwrite;
  /** Cache-dir override forwarded to the shadcn cache. */
  readonly cacheDir?: string;
  /** Fetch override forwarded to the shadcn cache (tests). */
  readonly fetchFn?: typeof fetch;
  /**
   * Files earlier steps of the SAME decision-loop run already wrote — they
   * may be updated again without tripping the user-owned guard (10E STEP 2).
   */
  readonly loopOwnedPaths?: readonly string[];
  /**
   * Progressive live HMR mode (Task 10G STEP 4): flush the decided UI in up
   * to 4 compilable waves. Auto-enabled by the CLI when `--watch` is set or
   * a detached dev server is alive; dry-run keeps the single atomic flush.
   */
  readonly progressive?: boolean;
  /**
   * Wave pause override in ms (Task 10G STEP 4). Default:
   * `ORION_PROGRESSIVE_DELAY_MS` env, else 450ms when progressive (real
   * Turbopack HMR paint time), else 0. Tests pass `0`.
   */
  readonly waveDelayMs?: number;
  /** Per-wave flush sink (stderr progress + tests). */
  readonly onWaveFlush?: (event: WaveFlushEvent) => void;
  /** Sleep override for deterministic wave delays in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Task 11J STEP 2 — the live dev-server URL in progressive mode. When
   * set (and the run is not a preview), every non-final wave waits for the
   * browser to actually PAINT it (`waitForHmrWave`) instead of a blind
   * sleep — Turbopack can coalesce blind 450ms sleeps into one jump, and a
   * dependency installed after a JSX write risks a `Module not found`
   * overlay.
   */
  readonly liveDevUrl?: string;
  /**
   * Task 12A STEP 3 — the multi-page route slice (`/orders` →
   * `<appDir>/orders/page.tsx`); omitted = the homepage slice (protected
   * by the brownfield guard in the CLI).
   */
  readonly route?: string;
  /** Brownfield emit paths from the graph's ProjectConventions. */
  readonly paths?: EmitPaths;
}

/** One progressive wave's guarded flush, reported to `onWaveFlush` (10G STEP 4). */
export interface WaveFlushEvent {
  /** Canonical wave number 1..4 (skipped features keep their number). */
  readonly wave: number;
  /** The always-4 wave denominator (`HMR Wave n/4`). */
  readonly totalWaves: 4;
  /** Human label (`theme & shell`, `input form`, …). */
  readonly label: string;
  /** The emission stage this wave flushed. */
  readonly stage: EmitWaveStage;
  /** Files the wave's guarded flush wrote or updated. */
  readonly files: readonly string[];
  /** Delay slept AFTER this wave's flush (0 for the final wave). */
  readonly delayMs: number;
}

/** Per-stage wall-clock timings for one compile (Task 10E STEP 4c). */
export interface CompileTimingsMs {
  readonly shadcnMs: number;
  readonly emitMs: number;
  readonly flushMs: number;
  readonly oxfmtMs: number;
  readonly pnpmInstallMs: number;
  readonly totalMs: number;
}

export interface CompileAttributeTreeResult {
  readonly ok: boolean;
  /** Files the flushes wrote (or planned under dry-run). */
  readonly files: readonly string[];
  /** Dependency packages merged into package.json this run. */
  readonly mergedDependencies: readonly string[];
  /** Whether `pnpm install` ran. */
  readonly installRan: boolean;
  /** Full guardrail outcome (the FINAL flush; wave flushes ride `waves`). */
  readonly flush: FlushResult;
  /** Human-readable output for diagnostics (loop telemetry). */
  readonly output: string;
  /** Per-stage wall-clock timings including the compile total (Task 10E STEP 4c). */
  readonly timingsMs: CompileTimingsMs;
  /**
   * The SAME stage timings in the decision-loop `LoopCompileResult.timings`
   * shape (Task 10F STEP 4): the loop's compile callback returns this result
   * directly, so the sub-stage timings propagate to `orion build --json`
   * structurally — the live Round 2 bug was the missing shape bridge, which
   * reported `shadcnMs / pnpmInstallMs / emitMs / oxfmtMs` as `0`.
   */
  readonly timings: CompileStageTimings;
  /** Progressive wave events in flush order (empty when non-progressive). */
  readonly waves: readonly WaveFlushEvent[];
}

/** The `.orion/scaffold.json` record `orion init` writes (machine-owned). */
interface ScaffoldRecord {
  readonly packageManager?: string;
  readonly pristineHashes?: Record<string, string>;
}

/**
 * Resolves the package manager that owns the project: the recorded scaffold
 * decision (`.orion/scaffold.json`) → lockfile evidence → documented pnpm
 * fallback. Never a raw guess from PATH contents.
 */
function resolveProjectPackageManager(projectRoot: string): "bun" | "npm" | "pnpm" | "yarn" {
  const recordPath = join(projectRoot, ".orion", "scaffold.json");
  if (existsSync(recordPath)) {
    try {
      const record = JSON.parse(readFileSync(recordPath, "utf8")) as ScaffoldRecord;
      const pm = record.packageManager;
      if (pm === "bun" || pm === "npm" || pm === "pnpm" || pm === "yarn") {
        return pm;
      }
    } catch {
      // Unreadable record — fall through to lockfile evidence.
    }
  }
  return detectPackageManager(projectRoot) ?? "pnpm";
}

/** Runs the project's package-manager install (output captured). */
function runProjectInstall(projectRoot: string): { ok: boolean; output: string } {
  const pm = resolveProjectPackageManager(projectRoot);
  const result = runPackageManager(projectRoot, pm, ["install", "--no-frozen-lockfile"], {
    timeoutMs: 300_000,
  });
  return {
    ok: result.status === 0,
    output: `${result.stdout}\n${result.stderr}`.slice(-2000),
  };
}

/** Loads the scaffold record + pristine hashes, or undefined when absent/unreadable. */
function loadPristineRecord(projectRoot: string):
  | {
      record: Record<string, unknown>;
      pristineHashes: Record<string, string>;
    }
  | undefined {
  const recordPath = join(projectRoot, ".orion", "scaffold.json");
  if (!existsSync(recordPath)) {
    return undefined;
  }
  try {
    const record = JSON.parse(readFileSync(recordPath, "utf8")) as Record<string, unknown>;
    const raw = record["pristineHashes"];
    const pristineHashes =
      typeof raw === "object" && raw !== null ? { ...(raw as Record<string, string>) } : {};
    return { record, pristineHashes };
  } catch {
    return undefined;
  }
}

/**
 * Refreshes `pristineHashes` with the post-oxfmt disk content of every
 * tracked file this build actually wrote (Task 10G STEP 2) so REPEAT builds
 * stay clean without `--overwrite` while a manual user edit still trips the
 * guard. Rides the guarded flush (`.orion/**` is machine-owned) — the
 * guarded writer stays the only disk writer. ALSO updates the in-memory
 * map (Task 11H FIX 1): a caller that refreshes mid-build (the shadcn
 * surfaces) needs the guarded flush of the SAME build to see the new
 * baseline, not only the next one.
 */
async function refreshPristineHashes(
  projectRoot: string,
  entityName: string,
  writtenOrUpdated: readonly string[],
  pristine: { record: Record<string, unknown>; pristineHashes: Record<string, string> },
): Promise<void> {
  const tracked = new Set<string>([
    ...PRISTINE_TRACKED_PATHS,
    `src/components/${entityName}-workspace.tsx`,
  ]);
  const refreshed = { ...pristine.pristineHashes };
  let changed = false;
  for (const relPath of writtenOrUpdated) {
    if (!tracked.has(relPath)) {
      continue;
    }
    const absolute = join(projectRoot, relPath);
    if (!existsSync(absolute)) {
      continue;
    }
    const hash = sha256Hex(readFileSync(absolute, "utf8"));
    if (refreshed[relPath] !== hash) {
      refreshed[relPath] = hash;
      changed = true;
    }
  }
  if (!changed) {
    return;
  }
  pristine.pristineHashes = refreshed;
  const refreshVfs = createVfs();
  refreshVfs.writeFile(
    ".orion/scaffold.json",
    `${JSON.stringify({ ...pristine.record, pristineHashes: refreshed }, null, 2)}\n`,
  );
  await flushVfsWithGuardrails({
    projectRoot,
    vfs: refreshVfs,
    machineOwnedUpdate: true,
  });
}

/** Builds the loop-facing stage-timing view (Task 10F STEP 4). */
function stageTimings(
  shadcnMs: number,
  emitMs: number,
  flushMs: number,
  oxfmtMs: number,
  pnpmInstallMs: number,
): CompileStageTimings {
  return { shadcnMs, emitMs, flushMs, oxfmtMs, pnpmInstallMs };
}

/** Reads a project file, or undefined when absent. */
function readProjectFile(projectRoot: string, relPath: string): string | undefined {
  const path = join(projectRoot, relPath);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Deterministic default wave sleep (real timers). */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Plans the progressive wave stages for the tree (Task 10G STEP 4): wave 1
 * (theme & shell) and wave 4 (final complete emission + smoke test) ALWAYS
 * fire; the form wave and the display wave fire only when their feature was
 * decided, keeping their canonical numbers so `HMR Wave n/4` stays stable.
 */
/** Options for one HMR-settle wave wait (Task 11J STEP 2). */
export interface WaitForHmrWaveOptions {
  /** The live dev-server URL. */
  readonly url: string;
  /** The wave number the browser must show (1..3). */
  readonly wave: number;
  /** Poll deadline in ms (default 6000 — never fatal to the build). */
  readonly timeoutMs?: number;
  /** Post-settle paint pause in ms (default `ORION_PROGRESSIVE_DELAY_MS` env, else 350). */
  readonly settleMs?: number;
  /** Fetch override (tests). */
  readonly fetchImpl?: typeof fetch;
  /** Sleep override (tests). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Diagnostics sink for the non-fatal timeout note (stderr in production). */
  readonly onTimeout?: (wave: number, url: string) => void;
}

/**
 * Task 11J STEP 2 — HMR-settle wave barrier: polls the live dev server
 * until the freshly flushed wave is ACTUALLY painting — HTTP 200, the
 * response HTML carries `data-orion-wave="<k>"`, and NO
 * `__next_error__` overlay marker — then waits one settle pause so
 * Turbopack never coalesces Waves 1..4 into a single jump. Returns `true`
 * when the wave was observed, `false` after the (non-fatal) timeout — the
 * build ALWAYS continues cleanly to the next wave.
 */
export async function waitForHmrWave(options: WaitForHmrWaveOptions): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = options.timeoutMs ?? 6_000;
  const settleMs =
    options.settleMs ?? (Number(process.env["ORION_PROGRESSIVE_DELAY_MS"] ?? 350) || 350);
  const startedAt = Date.now();
  for (;;) {
    if (Date.now() - startedAt > timeoutMs) {
      options.onTimeout?.(options.wave, options.url);
      return false;
    }
    let html: string | undefined;
    let status = 0;
    try {
      const response = await fetchImpl(options.url);
      status = response.status;
      html = await response.text();
    } catch {
      // Not painting yet — keep polling until the deadline.
    }
    if (
      status === 200 &&
      html !== undefined &&
      html.includes(`data-orion-wave="${options.wave}"`) &&
      !html.includes("__next_error__")
    ) {
      await sleep(settleMs);
      return true;
    }
    await sleep(100);
  }
}

function planWaves(
  tree: AttributeUiTree,
): readonly { readonly wave: number; readonly label: string; readonly stage: EmitWaveStage }[] {
  const hasForm = tree.hasForm;
  const hasList = tree.collectionView !== "none";
  return [
    { wave: 1, label: "theme & shell", stage: "shell" },
    ...(hasForm ? [{ wave: 2, label: "input form", stage: "form" as const }] : []),
    ...(hasList ? [{ wave: 3, label: "display list & badges", stage: "display" as const }] : []),
    { wave: 4, label: "filter tabs & stats", stage: "complete" as const },
  ];
}

/**
 * Drives the OFFICIAL `shadcn` recipe (Task 11A STEP 4): `init --preset`
 * with the decided style/base when the canvas is missing, then `add` for
 * every required component. The decided axes come from the tree's
 * `shadcn__style` / `shadcn__base` component options (validated against the
 * empirically verified CLI lists; defaults: nova + radix).
 */
async function runOfficialShadcnRecipe(
  projectRoot: string,
  tree: AttributeUiTree,
  ownedPaths: ReadonlySet<string>,
  componentsToInstall: readonly string[],
): Promise<ExecuteRecipeResult> {
  const shadcnBin = resolveShadcnBin();
  const loaded = await discoverRecipes(projectRoot, resolveBuiltinRecipesDir());
  const entry = loaded.find((candidate) => candidate.recipe.id === "shadcn");
  if (entry === undefined) {
    throw new OrionError("The built-in shadcn recipe is not available.", {
      code: "CONFIG_INVALID",
      details: { found: loaded.map((candidate) => candidate.recipe.id) },
    });
  }
  // Task 11C: style/base axes ride the tree's RAW decision answers
  // (recorded by the style-theme worker through the coalesced batcher).
  const unwrapChoice = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (typeof value === "object" && value !== null && "choice" in value) {
      const choice = (value as { choice?: unknown }).choice;
      return typeof choice === "string" ? choice : undefined;
    }
    return undefined;
  };
  const styleRaw = unwrapChoice(tree.answers["shadcn__style"]);
  const baseRaw = unwrapChoice(tree.answers["shadcn__base"]);
  const style =
    styleRaw !== undefined && SHADCN_PRESET_STYLES.includes(styleRaw) ? styleRaw : "nova";
  const base = baseRaw !== undefined && SHADCN_BASES.includes(baseRaw) ? baseRaw : "radix";
  const options = {
    shadcnBin,
    projectRoot,
    style,
    base,
    components: [...componentsToInstall],
    componentUiPaths: componentsToInstall.map((component) => `src/components/ui/${component}.tsx`),
  };
  return executeRecipe(entry.recipe, {
    projectRoot,
    options,
    recipeBaseDir: entry.baseDir,
    ownedPaths,
  });
}

/**
 * Compiles one decided tree into the project. Throws typed OrionErrors for
 * structural problems (missing canvas, unpinned dependency); gate results
 * ride the returned object.
 */
export async function compileAttributeTree(
  options: CompileAttributeTreeOptions,
): Promise<CompileAttributeTreeResult> {
  const { projectRoot, tree } = options;
  const compileStartedAt = performance.now();

  const pristine = loadPristineRecord(projectRoot);
  const waveDelayMs = (() => {
    if (options.waveDelayMs !== undefined) {
      return Math.max(0, options.waveDelayMs);
    }
    const raw = Number(
      process.env["ORION_PROGRESSIVE_DELAY_MS"] ?? (options.progressive === true ? 450 : 0),
    );
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  })();
  const sleep = options.sleep ?? defaultSleep;
  // Task 12A STEP 3 — brownfield emit paths + the route slice.
  const emitPaths: Required<EmitPaths> = {
    appDir: options.paths?.appDir ?? "src/app",
    componentsDir: options.paths?.componentsDir ?? "src/components",
    alias: options.paths?.alias ?? "@",
    libDir:
      options.paths?.libDir ?? (options.paths?.appDir?.startsWith("src/") ? "src/lib" : "lib"),
  };
  const route = options.route ?? "/";
  const pageFile =
    route === "/" ? `${emitPaths.appDir}/page.tsx` : pageFileForRoute(route, emitPaths.appDir);

  const vfs: VirtualFileSystem = createVfs();
  const ownedPaths = new Set<string>(
    (options.loopOwnedPaths ?? []).map((path) => path.replaceAll("\\", "/")),
  );
  const files: string[] = [];
  const emittedPaths = new Set<string>();
  const emittedSet = (emitted: readonly string[]): void => {
    for (const path of emitted) {
      emittedPaths.add(path);
    }
  };

  // Task 11J STEP 4 — Path A component trim: install ONLY the components
  // the emitted workspace actually imports (a scratch emit into a throwaway
  // VFS derives the import list deterministically BEFORE any fetch), so the
  // catalog's unimported picks (`field`/`item`/`empty`) cost zero upstream
  // fetches. Path B keeps EVERY decided component — the Master Agent may
  // import any of them inside the slot.
  const scratchVfs: VirtualFileSystem = createVfs();
  if (tree.mode === "path_a") {
    emitAttributeUiTree(tree, scratchVfs, { projectRoot });
  } else {
    emitPathBSlotSkeleton(tree, scratchVfs, projectRoot);
  }
  const emittedImports = [
    ...scratchVfs
      .readFile(`src/components/${tree.entityName}-workspace.tsx`)
      .matchAll(/@\/components\/ui\/([a-z0-9-]+)/g),
  ].map((match) => match[1] ?? "");
  const componentsToInstall =
    tree.mode === "path_a"
      ? tree.selectedShadcnComponents.filter((name) => emittedImports.includes(name))
      : [...tree.selectedShadcnComponents];

  // 1. shadcn components — Task 11A STEP 4: REAL builds drive the official
  //    `shadcn` recipe (init --preset with the decided style/base when the
  //    canvas is missing, then `add` for every required component — genuine
  //    OKLCH theme + tw-animate wiring + upstream sources). Dry-run/diff
  //    previews and CLI-failure fallbacks compose deterministically through
  //    the registry cache (zero disk writes under preview).
  //    Task 10G STEP 4: this happens BEFORE wave 1 in progressive mode too —
  //    every wave can then import its components without a broken-import
  //    error overlay.
  const shadcnStartedAt = performance.now();
  let shadcn: InstallShadcnComponentsResult | undefined;
  let shadcnViaOfficialRecipe = false;
  let shadcnNote = "";
  if (options.dryRun !== true && options.diff !== true) {
    try {
      const recipeResult = await runOfficialShadcnRecipe(
        projectRoot,
        tree,
        ownedPaths,
        componentsToInstall,
      );
      shadcnViaOfficialRecipe = true;
      shadcn = {
        cacheHits: 0,
        components: [...tree.selectedShadcnComponents],
        missingDependencies: [],
      };
      for (const touched of recipeResult.touchedPaths) {
        ownedPaths.add(touched.replaceAll("\\", "/"));
        if (!files.includes(touched)) {
          files.push(touched);
        }
      }
      shadcnNote = `shadcn recipe: official CLI (${recipeResult.targetId} target, official@${OFFICIAL_SHADCN_VERSION})`;
    } catch (error) {
      shadcnNote = `official shadcn recipe failed (${
        error instanceof Error ? (error.message.split("\n")[0] ?? "unknown") : "unknown"
      }) — composing the canvas from the registry cache instead`;
    }
  }
  if (!shadcnViaOfficialRecipe) {
    shadcn = await installShadcnComponents({
      projectRoot,
      components: componentsToInstall,
      vfs,
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
      ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
    });
  }
  const shadcnResult = shadcn as InstallShadcnComponentsResult;
  const shadcnMs = performance.now() - shadcnStartedAt;

  // Task 11D STEP 4: the official `shadcn add` emits PRETTIER-formatted
  // files — `orion check`'s oxfmt --check stage failed across 17 files on a
  // fresh Windows build. Re-format every shadcn-written surface (components,
  // utils, tsconfig) immediately so the canvas is oxfmt-clean BEFORE the
  // verify gates run. Best-effort: the loop's lint gate owns hard failures.
  const shadcnWritten: string[] = [];
  if (options.dryRun !== true && options.diff !== true) {
    const uiDir = join(projectRoot, "src", "components", "ui");
    if (existsSync(uiDir)) {
      for (const entry of readdirSync(uiDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".tsx")) {
          shadcnWritten.push(join("src", "components", "ui", entry.name));
        }
      }
    }
    // Task 11E BUG 2: the official `shadcn init` also touches the app
    // layout, globals.css, and tsconfig — include EVERY app-level file so
    // oxfmt --check passes on a fresh build (the Windows dogfood failed
    // format ONLY on globals.css because this list omitted it).
    for (const rel of SHADCN_APP_SURFACES) {
      if (existsSync(join(projectRoot, rel))) {
        shadcnWritten.push(rel);
      }
    }
    if (shadcnWritten.length > 0) {
      try {
        formatPathsWithOxfmt(projectRoot, shadcnWritten);
      } catch {
        // oxfmt failures never fail the compile — the loop's lint gate owns them.
      }
    }
  }

  // Task 11H FIX 1: the official shadcn CLI mutates the app surfaces as an
  // EXEC side effect — the recipe engine tracks write-file steps only, so
  // `touchedPaths` came back EMPTY and the guarded flush classified Orion's
  // OWN recipe output as a user-owned conflict ("Refusing to overwrite
  // user-owned file(s): src/app/globals.css") the moment the font-cycle fix
  // tried to update it. When the recipe ACTUALLY ran this invocation, mark
  // every existing shadcn surface loop-owned for THIS build and refresh its
  // recorded pristine hash (persisted to `.orion/scaffold.json`) so the
  // flush proceeds cleanly. When the recipe did NOT run (cache fallback),
  // nothing is marked — a manually edited globals.css stays protected.
  if (shadcnViaOfficialRecipe) {
    for (const rel of SHADCN_APP_SURFACES) {
      if (existsSync(join(projectRoot, rel))) {
        ownedPaths.add(rel);
        if (!files.includes(rel)) {
          files.push(rel);
        }
      }
    }
    if (pristine !== undefined && shadcnWritten.length > 0) {
      await refreshPristineHashes(projectRoot, tree.entityName, shadcnWritten, pristine);
    }
  }

  // 2. Decided theme tokens + light/dark mode (flushed by wave 1 or the
  //    single atomic flush). Task 11G BUG 4: break --font-sans/--font-mono
  //    self-reference cycles (the browser drops the font stack and renders
  //    SERIF) BEFORE any token merge rides on top.
  const globalsCss = readProjectFile(projectRoot, "src/app/globals.css");
  if (globalsCss !== undefined) {
    const cycleFixedCss = fixSelfReferencingFontVars(globalsCss);
    const themedCss =
      Object.keys(tree.themeTokens).length > 0
        ? applyThemeTokensToGlobals(cycleFixedCss, tree.themeTokens)
        : cycleFixedCss;
    if (themedCss !== globalsCss) {
      vfs.writeFile("src/app/globals.css", themedCss);
    }
  }
  const layoutSource = readProjectFile(projectRoot, `${emitPaths.appDir}/layout.tsx`);
  if (layoutSource !== undefined) {
    // Task 11I FIX 4 + 11J STEP 4: the app title replaces the
    // create-next-app DEFAULT metadata.title, and the DEFAULT description
    // gets the spec's subtitle (custom metadata is never touched).
    const updatedLayout = applyTitleToLayout(
      applyThemeModeToLayout(layoutSource, tree.darkMode),
      tree.heading,
      tree.subtitle,
    );
    if (updatedLayout !== layoutSource) {
      vfs.writeFile("src/app/layout.tsx", updatedLayout);
    }
  }

  // 3. Pinned dependency merge (package.json through the same guardrails).
  //    Merges BOTH the engine deps the tree requires AND the real npm deps
  //    the upstream shadcn payloads declare (`cn`, `radix-ui`, …) — live
  //    new-york-v4 payloads import `cn` from the `cn` package (Task 10C fix).
  let mergedDependencies: readonly string[] = [];
  const packageJsonSource = readProjectFile(projectRoot, "package.json");
  const requiredDeps = [...new Set([...tree.requiredNpmDeps, ...shadcnResult.missingDependencies])];
  if (packageJsonSource !== undefined && requiredDeps.length > 0) {
    const merged = mergeRequiredDependencies(packageJsonSource, requiredDeps, PINNED_VERSIONS);
    vfs.writeFile("package.json", merged);
    const before = JSON.parse(packageJsonSource) as { dependencies?: Record<string, string> };
    const after = JSON.parse(merged) as { dependencies?: Record<string, string> };
    mergedDependencies = Object.keys(after.dependencies ?? {}).filter(
      (name) => before.dependencies?.[name] === undefined,
    );
  }

  const previewing = options.dryRun === true || options.diff === true;
  const progressive = options.progressive === true && options.dryRun !== true;

  // Shared install decision (Task 10E STEP 4b): only when a required package
  // is actually missing from the manifest or from node_modules.
  const missingOnDisk = requiredDeps.filter(
    (name) => !existsSync(join(projectRoot, "node_modules", name, "package.json")),
  );
  const installNeeded =
    (mergedDependencies.length > 0 || missingOnDisk.length > 0) &&
    options.dryRun !== true &&
    options.noInstall !== true;
  const installSkippedNote =
    !installNeeded &&
    requiredDeps.length > 0 &&
    missingOnDisk.length === 0 &&
    mergedDependencies.length === 0 &&
    options.dryRun !== true &&
    options.noInstall !== true
      ? "all required packages already present in package.json and node_modules — install skipped"
      : "";

  const waveEvents: WaveFlushEvent[] = [];
  let emitMs = 0;
  let flushMs = 0;
  let finalFlush: FlushResult | undefined;
  let installRan = false;
  let pnpmInstallMs = 0;
  let installOutput = "";

  /** One guarded flush: accumulates files, ownership, and timings. */
  const runFlush = async (): Promise<FlushResult> => {
    const flushStartedAt = performance.now();
    const flush = await flushVfsWithGuardrails({
      projectRoot,
      vfs,
      dryRun: options.dryRun === true,
      ...(options.diff === undefined ? {} : { diff: options.diff === true }),
      ...(options.overwrite === undefined ? {} : { overwrite: options.overwrite === true }),
      ...(options.promptOverwrite === undefined
        ? {}
        : { promptOverwrite: options.promptOverwrite }),
      ...(ownedPaths.size === 0 ? {} : { loopOwnedPaths: [...ownedPaths] }),
      ...(pristine === undefined ? {} : { pristineHashes: pristine.pristineHashes }),
    });
    flushMs += performance.now() - flushStartedAt;
    for (const path of [...flush.written, ...flush.updated, ...flush.merged.map((m) => m.path)]) {
      if (!files.includes(path)) {
        files.push(path);
      }
      ownedPaths.add(path);
    }
    finalFlush = flush;
    return flush;
  };

  /** Runs the shared install step; ok:false output means the caller returns. */
  const runInstallIfNeeded = (): { failed: boolean } => {
    if (!installNeeded) {
      return { failed: false };
    }
    const installStartedAt = performance.now();
    const install = runProjectInstall(projectRoot);
    pnpmInstallMs = performance.now() - installStartedAt;
    installRan = true;
    installOutput = install.output;
    return { failed: !install.ok };
  };

  if (!progressive) {
    // ── Single atomic flush (the historical, non-progressive path) ──────
    const emitStartedAt = performance.now();
    const emitted: string[] = [];
    if (tree.mode === "path_b") {
      // Task 11C STEP 3: Path B emits the typed slot skeleton (no JSX beyond
      // the valid placeholder shell).
      emitted.push(...emitPathBSlotSkeleton(tree, vfs, projectRoot));
    } else {
      emitted.push(...emitAttributeUiTree(tree, vfs, { projectRoot, paths: emitPaths, pageFile }));
    }
    emitMs = performance.now() - emitStartedAt;

    const flush = await runFlush();

    const install = runInstallIfNeeded();
    if (install.failed) {
      return {
        ok: false,
        files,
        mergedDependencies,
        installRan,
        flush,
        timings: stageTimings(shadcnMs, emitMs, flushMs, 0, pnpmInstallMs),
        timingsMs: {
          shadcnMs,
          emitMs,
          flushMs,
          oxfmtMs: 0,
          pnpmInstallMs,
          totalMs: performance.now() - compileStartedAt,
        },
        waves: waveEvents,
        output: `${resolveProjectPackageManager(projectRoot)} install failed:\n${installOutput}`,
      };
    }
  } else {
    // ── Progressive live HMR waves (Task 10G STEP 4) ────────────────────
    // Pre-wave: flush the merged package.json + run the SINGLE install so
    // no wave can ever import a missing package (zero error overlays).
    if (installNeeded && mergedDependencies.length > 0 && packageJsonSource !== undefined) {
      const depsVfs = createVfs();
      depsVfs.writeFile(
        "package.json",
        mergeRequiredDependencies(packageJsonSource, requiredDeps, PINNED_VERSIONS),
      );
      const depsFlushStartedAt = performance.now();
      const depsFlush = await flushVfsWithGuardrails({
        projectRoot,
        vfs: depsVfs,
        ...(ownedPaths.size === 0 ? {} : { loopOwnedPaths: [...ownedPaths] }),
        ...(pristine === undefined ? {} : { pristineHashes: pristine.pristineHashes }),
      });
      flushMs += performance.now() - depsFlushStartedAt;
      for (const path of [...depsFlush.updated, ...depsFlush.written]) {
        if (!files.includes(path)) {
          files.push(path);
        }
        ownedPaths.add(path);
      }
    }
    const preInstall = runInstallIfNeeded();
    if (preInstall.failed) {
      return {
        ok: false,
        files,
        mergedDependencies,
        installRan,
        flush: finalFlush ?? {
          conflicts: [],
          dryRun: false,
          merged: [],
          skipped: [],
          updated: [],
          written: [],
        },
        timings: stageTimings(shadcnMs, emitMs, flushMs, 0, pnpmInstallMs),
        timingsMs: {
          shadcnMs,
          emitMs,
          flushMs,
          oxfmtMs: 0,
          pnpmInstallMs,
          totalMs: performance.now() - compileStartedAt,
        },
        waves: waveEvents,
        output: `${resolveProjectPackageManager(projectRoot)} install failed:\n${installOutput}`,
      };
    }

    const stages = planWaves(tree);
    const liveDevUrl =
      !previewing && options.liveDevUrl !== undefined ? options.liveDevUrl : undefined;
    for (const [index, plan] of stages.entries()) {
      const isFinalWave = index === stages.length - 1;
      const emitStartedAt = performance.now();
      // Task 11J STEP 2: waves 1..3 stamp `data-orion-wave="<k>"` for the
      // HMR-settle poll; the final wave emits clean production TSX
      // (byte-identical to the atomic emission). Path B paints its styled
      // live canvas at wave 1 when a dev server is watching (later waves
      // re-emit byte-identical content — the flush skips them).
      const waveMarker = isFinalWave ? undefined : plan.wave;
      const pathBLive = tree.mode === "path_b" && liveDevUrl !== undefined;
      if (tree.mode === "path_b") {
        if (isFinalWave || pathBLive) {
          emittedSet(emitPathBSlotSkeleton(tree, vfs, projectRoot, waveMarker));
        }
      } else {
        emittedSet(
          emitAttributeUiTree(tree, vfs, {
            projectRoot,
            waveStage: plan.stage,
            waveMarker,
            paths: emitPaths,
            pageFile,
          }),
        );
      }
      emitMs += performance.now() - emitStartedAt;

      const flush = await runFlush();
      const delayMs = isFinalWave ? 0 : waveDelayMs;
      const event: WaveFlushEvent = {
        wave: plan.wave,
        totalWaves: 4,
        label: plan.label,
        stage: plan.stage,
        files: [...flush.written, ...flush.updated],
        delayMs,
      };
      waveEvents.push(event);
      options.onWaveFlush?.(event);
      if (!isFinalWave && liveDevUrl !== undefined) {
        // HMR-settle: WAIT for the browser to actually paint this wave —
        // a timeout is a diagnostic, never a build failure.
        await waitForHmrWave({
          url: liveDevUrl,
          wave: plan.wave,
          sleep,
          ...(options.fetchFn === undefined ? {} : { fetchImpl: options.fetchFn }),
          onTimeout: (wave, url) => {
            options.onWaveFlush?.({
              wave,
              totalWaves: 4,
              label: `HMR settle timeout (continuing cleanly) — ${url}`,
              stage: plan.stage,
              files: [],
              delayMs: 0,
            });
          },
        });
      } else if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }

  // 3b. Task 12A STEP 3 — multi-page navigation: a non-root slice
  //    registers in the shared APP_ROUTES registry (idempotent, user
  //    routes never removed), emits <AppNav /> once, and wires it into the
  //    layout exactly once (user providers/fonts/metadata preserved).
  if (route !== "/" && options.dryRun !== true && options.diff !== true) {
    const registry = upsertRoutesRegistry(
      projectRoot,
      emitPaths.libDir ?? (emitPaths.appDir.startsWith("src/") ? "src/lib" : "lib"),
      route,
    );
    if (registry.changed && !files.includes(registry.path.replace(/\\/g, "/"))) {
      files.push(registry.path.replace(/\\/g, "/"));
    }
    const nav = emitAppNav(projectRoot, emitPaths.componentsDir, emitPaths.alias);
    const navRel = nav.path.replace(/\\/g, "/").slice(projectRoot.length + 1);
    if (nav.created && !files.includes(navRel)) {
      files.push(navRel);
    }
    const wired = wireAppNavIntoLayout(
      projectRoot,
      emitPaths.appDir,
      emitPaths.componentsDir,
      emitPaths.alias,
    );
    if (wired.changed && !files.includes(`${emitPaths.appDir}/layout.tsx`)) {
      files.push(`${emitPaths.appDir}/layout.tsx`);
    }
  }

  // 4. oxfmt over the accumulated file set (after the FINAL flush — both
  //    paths). oxfmt failures never fail the compile — the loop's lint gate
  //    owns formatting violations with full output.
  let oxfmtMs = 0;
  if (files.length > 0 && options.dryRun !== true) {
    const oxfmtStartedAt = performance.now();
    try {
      formatPathsWithOxfmt(projectRoot, files);
    } catch {
      // oxfmt failures never fail the compile — the loop's lint gate owns
      // formatting violations with full output.
    }
    oxfmtMs = performance.now() - oxfmtStartedAt;
  }

  // 5. Pristine-hash refresh (Task 10G STEP 2): the post-oxfmt disk content
  //    of every tracked file this build wrote becomes the new pristine
  //    record, so repeat builds stay clean and user edits still conflict.
  if (pristine !== undefined && files.length > 0 && options.dryRun !== true) {
    await refreshPristineHashes(projectRoot, tree.entityName, files, pristine);
  }

  const flush = finalFlush as FlushResult;
  const timingsMs = {
    shadcnMs,
    emitMs,
    flushMs,
    oxfmtMs,
    pnpmInstallMs,
    totalMs: performance.now() - compileStartedAt,
  };

  // Task 11F BUG 2: the files list must include EVERY file the build
  // touches or produces — shadcn components, the workspace, page, layout,
  // globals.css, and the test — not just what the flush wrote this run.
  // Derived from the tree's decided components + the known emission set.
  const derivedFiles = new Set<string>(files);
  for (const component of componentsToInstall) {
    derivedFiles.add(`src/components/ui/${component}.tsx`);
  }
  derivedFiles.add(`src/components/${tree.entityName}-workspace.tsx`);
  derivedFiles.add("src/app/page.tsx");
  derivedFiles.add("src/app/layout.tsx");
  derivedFiles.add("src/app/globals.css");
  derivedFiles.add(`src/__tests__/${tree.entityName}-workspace.test.tsx`);
  derivedFiles.add("src/lib/utils.ts");
  derivedFiles.add("components.json");
  for (const dep of tree.requiredNpmDeps) {
    derivedFiles.add(join("node_modules", dep, "package.json"));
  }
  const allFiles = [...derivedFiles].sort();

  return {
    ok: flush.conflicts.length === 0 || options.overwrite === true,
    files: allFiles,
    mergedDependencies,
    installRan,
    flush,
    timings: stageTimings(shadcnMs, emitMs, flushMs, oxfmtMs, pnpmInstallMs),
    timingsMs,
    waves: waveEvents,
    output: [
      shadcnNote,
      shadcnResult.cacheHits > 0
        ? `shadcn cache hits: ${shadcnResult.cacheHits}/${shadcnResult.components.length}`
        : "",
      mergedDependencies.length > 0 ? `merged deps: ${mergedDependencies.join(", ")}` : "",
      installRan ? installOutput : installSkippedNote,
      flush.conflicts.length > 0
        ? `conflicts: ${flush.conflicts.map((conflict) => conflict.path).join(", ")}`
        : "",
      waveEvents.length > 0
        ? `progressive waves: ${waveEvents.map((wave) => `${wave.wave}/4`).join(" → ")}`
        : "",
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}
