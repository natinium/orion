import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT_CODES, OrionError, PINNED_VERSIONS } from "@orionstack/core";
import { detectPackageManager, runPackageManager } from "@orionstack/exec";
import type { CompileStageTimings, DecidedUiTree } from "@orionstack/ai";
import {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  decidedThemeMode,
} from "./ast/decided-theme";
import { formatPathsWithOxfmt } from "./format";
import {
  emitDecidedUiTree,
  generateCanvasSmokeTest,
  mergeRequiredDependencies,
} from "./jsx-emitter";
import { installShadcnComponents } from "./shadcn-cache";
import { createVfs, type VirtualFileSystem } from "./vfs";
import { flushVfsWithGuardrails, type FlushResult, type PromptOverwrite } from "./guardrails/flush";

/**
 * Build compiler (Task 10B STEP 4) — the loop's `compile` callback.
 *
 * Orchestrates the deterministic pipeline for one decided tree:
 * shadcn registry cache (official upstream payloads) → pure TSX emitter →
 * decided `@theme` tokens + light/dark mode → pinned dependency merge →
 * VFS guardrail flush → oxfmt. `--no-install` / `--dry-run` are honored;
 * the actual `pnpm install` runs only when real deps were merged and the
 * run is not a preview.
 */

export interface CompileDecidedTreeOptions {
  /** Absolute project root (the base canvas). */
  readonly projectRoot: string;
  /** The validated decided tree. */
  readonly tree: DecidedUiTree;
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

export interface CompileDecidedTreeResult {
  readonly ok: boolean;
  /** Files the flush wrote (or planned under dry-run). */
  readonly files: readonly string[];
  /** Dependency packages merged into package.json this run. */
  readonly mergedDependencies: readonly string[];
  /** Whether `pnpm install` ran. */
  readonly installRan: boolean;
  /** Full guardrail outcome. */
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
}

/** Reads a project file, or undefined when absent. */
function readProjectFile(projectRoot: string, relPath: string): string | undefined {
  const path = join(projectRoot, relPath);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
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

/** The `.orion/scaffold.json` record `orion init` writes (machine-owned). */
interface ScaffoldRecord {
  readonly packageManager?: string;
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

/**
 * Compiles one decided tree into the project. Throws typed OrionErrors for
 * structural problems (missing canvas, unpinned dependency); gate results
 * ride the returned object.
 */
export async function compileDecidedTree(
  options: CompileDecidedTreeOptions,
): Promise<CompileDecidedTreeResult> {
  const { projectRoot, tree } = options;
  const compileStartedAt = performance.now();

  if (!existsSync(join(projectRoot, "components.json"))) {
    throw new OrionError(
      "No shadcn canvas (components.json) in this directory — run `orion init` first.",
      {
        code: "CONFIG_INVALID",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion init my-app",
      },
    );
  }

  const vfs: VirtualFileSystem = createVfs();

  // 1. shadcn components from the official registry (cached, parallel waves).
  const shadcnStartedAt = performance.now();
  const shadcn = await installShadcnComponents({
    projectRoot,
    components: tree.requiredShadcnComponents,
    vfs,
    ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
    ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
  });
  const shadcnMs = performance.now() - shadcnStartedAt;

  // 2. Pure TSX emission + the regenerated machine-managed canvas smoke test.
  const emitStartedAt = performance.now();
  const emitted: string[] = [...emitDecidedUiTree(tree, vfs)];
  if (existsSync(join(projectRoot, "src", "__tests__", "base-smoke.test.tsx"))) {
    vfs.writeFile("src/__tests__/base-smoke.test.tsx", generateCanvasSmokeTest(tree));
    emitted.push("src/__tests__/base-smoke.test.tsx");
  }
  const emitMs = performance.now() - emitStartedAt;

  // 3. Decided theme tokens + light/dark mode.
  const globalsCss = readProjectFile(projectRoot, "src/app/globals.css");
  if (globalsCss !== undefined && Object.keys(tree.themeTokens).length > 0) {
    vfs.writeFile("src/app/globals.css", applyThemeTokensToGlobals(globalsCss, tree.themeTokens));
    emitted.push("src/app/globals.css");
  }
  const layoutSource = readProjectFile(projectRoot, "src/app/layout.tsx");
  if (layoutSource !== undefined) {
    const updatedLayout = applyThemeModeToLayout(layoutSource, decidedThemeMode(tree));
    if (updatedLayout !== layoutSource) {
      vfs.writeFile("src/app/layout.tsx", updatedLayout);
      emitted.push("src/app/layout.tsx");
    }
  }

  // 4. Pinned dependency merge (package.json through the same guardrails).
  //    Merges BOTH the engine deps the tree requires AND the real npm deps
  //    the upstream shadcn payloads declare (`cn`, `radix-ui`, …) — live
  //    new-york-v4 payloads import `cn` from the `cn` package (Task 10C fix).
  let mergedDependencies: readonly string[] = [];
  const packageJsonSource = readProjectFile(projectRoot, "package.json");
  const requiredDeps = [...new Set([...tree.requiredNpmDeps, ...shadcn.missingDependencies])];
  if (packageJsonSource !== undefined && requiredDeps.length > 0) {
    const merged = mergeRequiredDependencies(packageJsonSource, requiredDeps, PINNED_VERSIONS);
    vfs.writeFile("package.json", merged);
    emitted.push("package.json");
    const before = JSON.parse(packageJsonSource) as { dependencies?: Record<string, string> };
    const after = JSON.parse(merged) as { dependencies?: Record<string, string> };
    mergedDependencies = Object.keys(after.dependencies ?? {}).filter(
      (name) => before.dependencies?.[name] === undefined,
    );
  }

  // 5. Guardrail flush + oxfmt. Earlier steps of the SAME loop run own their
  //    output — updating it again is the repair path, not a conflict.
  const flushStartedAt = performance.now();
  const flush = await flushVfsWithGuardrails({
    projectRoot,
    vfs,
    dryRun: options.dryRun === true,
    ...(options.diff === undefined ? {} : { diff: options.diff === true }),
    ...(options.overwrite === undefined ? {} : { overwrite: options.overwrite === true }),
    ...(options.promptOverwrite === undefined ? {} : { promptOverwrite: options.promptOverwrite }),
    ...(options.loopOwnedPaths === undefined ? {} : { loopOwnedPaths: options.loopOwnedPaths }),
  });
  const flushMs = performance.now() - flushStartedAt;
  const files = [...flush.written, ...flush.updated];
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

  // 6. Install merged dependencies (unless --no-install / dry-run) — and
  //    ONLY when a required package is actually missing from the manifest OR
  //    from node_modules (Task 10E STEP 4b: a retry step whose dependencies
  //    are already present must not pay another full install).
  let installRan = false;
  let pnpmInstallMs = 0;
  let installOutput = "";
  const missingOnDisk = requiredDeps.filter(
    (name) => !existsSync(join(projectRoot, "node_modules", name, "package.json")),
  );
  if (
    requiredDeps.length > 0 &&
    missingOnDisk.length === 0 &&
    mergedDependencies.length === 0 &&
    options.dryRun !== true &&
    options.noInstall !== true
  ) {
    installOutput =
      "all required packages already present in package.json and node_modules — install skipped";
  }
  if (
    (mergedDependencies.length > 0 || missingOnDisk.length > 0) &&
    options.dryRun !== true &&
    options.noInstall !== true
  ) {
    const installStartedAt = performance.now();
    const install = runProjectInstall(projectRoot);
    pnpmInstallMs = performance.now() - installStartedAt;
    installRan = true;
    installOutput = install.output;
    if (!install.ok) {
      return {
        ok: false,
        files,
        mergedDependencies,
        installRan,
        flush,
        timings: stageTimings(shadcnMs, emitMs, flushMs, oxfmtMs, pnpmInstallMs),
        timingsMs: {
          shadcnMs,
          emitMs,
          flushMs,
          oxfmtMs,
          pnpmInstallMs,
          totalMs: performance.now() - compileStartedAt,
        },
        output: `${resolveProjectPackageManager(projectRoot)} install failed:\n${installOutput}`,
      };
    }
  }

  return {
    ok: flush.conflicts.length === 0 || options.overwrite === true,
    files,
    mergedDependencies,
    installRan,
    flush,
    timings: stageTimings(shadcnMs, emitMs, flushMs, oxfmtMs, pnpmInstallMs),
    timingsMs: {
      shadcnMs,
      emitMs,
      flushMs,
      oxfmtMs,
      pnpmInstallMs,
      totalMs: performance.now() - compileStartedAt,
    },
    output: [
      shadcn.cacheHits > 0
        ? `shadcn cache hits: ${shadcn.cacheHits}/${shadcn.components.length}`
        : "",
      mergedDependencies.length > 0 ? `merged deps: ${mergedDependencies.join(", ")}` : "",
      installOutput,
      flush.conflicts.length > 0
        ? `conflicts: ${flush.conflicts.map((conflict) => conflict.path).join(", ")}`
        : "",
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}
