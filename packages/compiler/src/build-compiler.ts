import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { EXIT_CODES, OrionError, PINNED_VERSIONS } from "@orionstack/core";
import type { DecidedUiTree } from "@orionstack/ai";
import {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  decidedThemeMode,
} from "./ast/decided-theme";
import { formatPathsWithOxfmt } from "./format";
import { emitDecidedUiTree, mergeRequiredDependencies } from "./jsx-emitter";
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
}

/** Reads a project file, or undefined when absent. */
function readProjectFile(projectRoot: string, relPath: string): string | undefined {
  const path = join(projectRoot, relPath);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Runs `pnpm install` in the project (best-effort, output captured). */
function runPnpmInstall(projectRoot: string): { ok: boolean; output: string } {
  const result = spawnSync("pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: projectRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300_000,
  });
  return {
    ok: result.status === 0,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-2000),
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

  // 1. shadcn components from the official registry (cached).
  const shadcn = await installShadcnComponents({
    projectRoot,
    components: tree.requiredShadcnComponents,
    vfs,
    ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
    ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
  });

  // 2. Pure TSX emission.
  const emitted: string[] = [...emitDecidedUiTree(tree, vfs)];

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

  // 5. Guardrail flush + oxfmt.
  const flush = await flushVfsWithGuardrails({
    projectRoot,
    vfs,
    dryRun: options.dryRun === true,
    ...(options.diff === undefined ? {} : { diff: options.diff === true }),
    ...(options.overwrite === undefined ? {} : { overwrite: options.overwrite === true }),
    ...(options.promptOverwrite === undefined ? {} : { promptOverwrite: options.promptOverwrite }),
  });
  const files = [...flush.written, ...flush.updated];
  if (files.length > 0 && options.dryRun !== true) {
    try {
      formatPathsWithOxfmt(projectRoot, files);
    } catch {
      // oxfmt failures never fail the compile — the loop's lint gate owns
      // formatting violations with full output.
    }
  }

  // 6. Install merged dependencies (unless --no-install / dry-run).
  let installRan = false;
  let installOutput = "";
  if (mergedDependencies.length > 0 && options.dryRun !== true && options.noInstall !== true) {
    const install = runPnpmInstall(projectRoot);
    installRan = true;
    installOutput = install.output;
    if (!install.ok) {
      return {
        ok: false,
        files,
        mergedDependencies,
        installRan,
        flush,
        output: `pnpm install failed:\n${installOutput}`,
      };
    }
  }

  return {
    ok: flush.conflicts.length === 0 || options.overwrite === true,
    files,
    mergedDependencies,
    installRan,
    flush,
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
