import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  copyFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runBundledOxfmt } from "../format";
import { OrionError, ORION_NODE_ENGINE, PINNED_VERSIONS } from "@orionstack/core";
import { resolvePackageRoot } from "@orionstack/exec";
import {
  discoverRecipes,
  executeRecipe,
  orderRecipes,
  type ExecuteRecipeResult,
} from "@orionstack/recipes";
import { DEFAULT_SCAFFOLD_DECISIONS, type ScaffoldDecisions } from "@orionstack/ai";
import { normalizeRelPath, walkRealDirectory } from "../vfs";
import { createVfs } from "../vfs";
import { flushVfsWithGuardrails, PRISTINE_TRACKED_PATHS } from "../guardrails/flush";
import type { FlushOptions, FlushResult } from "../guardrails/flush";
import { isBinaryScaffoldAsset, resolveWorkspaceRoot } from "../templates-loader";
import type { VirtualFileSystem } from "../vfs";
import {
  runOfficialCreateNextApp,
  OFFICIAL_CREATE_NEXT_APP_VERSION,
  officialCnaFlags,
  type CreateNextAppRunner,
} from "../scaffold/create-next-app";
import { ORION_TS_COMPILER_OPTIONS } from "../scaffold/manifest";

/**
 * `init` compiler (Task 11A STEP 4 — RECIPE-DRIVEN).
 *
 * Pipeline:
 * 1. The OFFICIAL `create-next-app@16.5.3` generates the base app into a
 *    temp dir (`--skip-install`, cross-OS `shell: false` spawn) — via the
 *    `nextjs-app` recipe's declared flow (the runner injection here replaces
 *    that single exec for offline tests).
 * 2. The Orion INIT RECIPE CHAIN runs against the composed scaffold:
 *    `nextjs-app` (manifest identity, tsconfig guarantees, pipeline pins,
 *    proxy stub) → `oxc-quality` (pinned Oxc toolchain + configs + scripts)
 *    → `vitest` (jsdom runner + polyfills) → `orion-agent-docs` (CLAUDE.md +
 *    SKILL.md fast paths). Every step is sandboxed and verify[]-gated by
 *    `@orionstack/recipes`; ZERO framework files are hand-authored here.
 * 3. The composed scaffold is read into the init VFS (ESLint artifacts
 *    dropped — oxlint replaces it), the Task 08 parent-workspace isolation
 *    guard applies, everything stages through oxfmt, and the guarded flush
 *    remains the ONLY disk writer (binary assets copy byte-for-byte after).
 *
 * The shadcn canvas is intentionally NOT part of init: `orion build` runs
 * the `shadcn` recipe (official `init --preset` + `add`) when the canvas is
 * missing, so the decided style/base from the decision model drives it.
 */

/** Options for {@link compileInit} (init composes its own VFS). */
export interface InitOptions extends Omit<FlushOptions, "vfs"> {
  /** New project directory (absolute). Created when missing. */
  readonly projectRoot: string;
  /** Project name (also used as npm package name). */
  readonly projectName: string;
  /** Decided scaffold inputs (default: documented defaults, unkeyed runs). */
  readonly scaffold?: ScaffoldDecisions;
  /** Runner override (tests replace the official spawn with a fake). */
  readonly runScaffold?: CreateNextAppRunner;
}

/** Scaffold provenance reported to `--json` consumers. */
export interface ScaffoldOutcome {
  /** Whether the official CLI actually ran (`false` under `--dry-run`). */
  readonly ran: boolean;
  /** The exact official flags (argv after `create-next-app <name>`). */
  readonly flags: readonly string[];
  /** Pinned official create-next-app version. */
  readonly version: string;
  /** Provenance of the flag decisions (decision model vs. defaults). */
  readonly source: ScaffoldDecisions["source"];
  /** Decided package manager (drives the post-scaffold install). */
  readonly packageManager: ScaffoldDecisions["packageManager"];
  /** The recipe chain executed (ids in execution order). */
  readonly recipes: readonly string[];
}

/** Result of {@link compileInit}. */
export interface InitResult {
  /** Guarded flush outcome. */
  readonly flush: FlushResult;
  /** Official scaffold provenance. */
  readonly scaffold: ScaffoldOutcome;
  /**
   * Set when the target sits inside an ancestor pnpm workspace: the nearest
   * ancestor directory containing `pnpm-workspace.yaml`. An isolated child
   * `pnpm-workspace.yaml` was written into the scaffold so installs stay
   * local to the app (Task 08 D3.2).
   */
  readonly parentWorkspace?: string;
}

/**
 * Recipe ids of the init chain in canonical order (the DAG resolver applies
 * the recipes' own `installsAfter` hints on top).
 */
export const INIT_RECIPE_CHAIN = [
  "nextjs-app",
  "oxc-quality",
  "vitest",
  "orion-agent-docs",
] as const;

/**
 * Files whose PRISTINE post-init SHA-256 is recorded in `.orion/scaffold.json`
 * (Task 10G STEP 2). These are the Orion-customizable files the Decision Loop
 * legitimately overwrites on a clean canvas: while the on-disk content still
 * matches the recorded hash, the user has NOT edited them since `orion init`,
 * so `orion build` may update them WITHOUT `--overwrite`. A manual user edit
 * changes the hash and re-enables the strict conflict guard. The canonical
 * path list lives in `guardrails/flush.ts` (shared with the build compiler).
 */

/** SHA-256 of the pristine (post-format, pre-flush) tracked files in the VFS. */
function computePristineHashes(vfs: VirtualFileSystem): Record<string, string> {
  const hashes: Record<string, string> = {};
  const files = new Set(vfs.listFiles());
  for (const relPath of PRISTINE_TRACKED_PATHS) {
    if (files.has(relPath)) {
      hashes[relPath] = createHash("sha256").update(vfs.readFile(relPath)).digest("hex");
    }
  }
  return hashes;
}

/** Official files dropped from the scaffold (oxlint replaces ESLint). */
const SCAFFOLD_DROPS = new Set(["eslint.config.mjs"]);

/** npm devDependencies REMOVED from the official scaffold (oxlint replaces ESLint). */
const REMOVED_OFFICIAL_DEVDEPS: readonly string[] = ["eslint", "eslint-config-next"];

/**
 * Isolated child workspace file written ONLY when a parent workspace was
 * detected (see {@link detectParentWorkspace}).
 */
const ISOLATED_WORKSPACE_FILE = [
  "# Orion scaffold isolation (written by `orion init`):",
  "# the scaffold sits inside a parent pnpm workspace — making this app its",
  "# own (empty) workspace root keeps `pnpm install` local to the app.",
  "packages: []",
  "",
].join("\n");

/**
 * Runtime artifacts the official `.gitignore` does not know about (Task 10E
 * STEP 3/5): the detached dev-server state, vitest build info, and the Orion
 * runtime dir. Appended under an explicit Orion-managed block, only for
 * entries still missing — idempotent across re-inits.
 */
const ORION_GITIGNORE_ENTRIES = [
  ".orion/dev.pid",
  ".orion/dev.log",
  "tsconfig.tsbuildinfo",
  "*.tsbuildinfo",
] as const;

function appendOrionGitignoreEntries(vfs: VirtualFileSystem): void {
  if (!vfs.listFiles().includes(".gitignore")) {
    return;
  }
  const existing = vfs.readFile(".gitignore");
  const missing = ORION_GITIGNORE_ENTRIES.filter(
    (entry) => !existing.split("\n").some((line) => line.trim() === entry),
  );
  if (missing.length === 0) {
    return;
  }
  const block = [`\n# Orion runtime artifacts (managed)`, ...missing, ""].join("\n");
  vfs.writeFile(".gitignore", `${existing.replace(/\n*$/, "\n")}${block}`);
}

/**
 * Resolves the built-in recipes directory for the recipe chain: the raw
 * `recipes/` tree during monorepo development, the bundled
 * `dist/builtin-recipes/` copy inside published installs.
 */
export function resolveBuiltinRecipesDir(): string {
  const workspaceRoot = resolveWorkspaceRoot();
  if (workspaceRoot !== null) {
    const monorepoRecipes = join(workspaceRoot, "recipes");
    if (existsSync(monorepoRecipes)) {
      return monorepoRecipes;
    }
  }
  const thisFile = fileUrlToDirname();
  const bundled = join(thisFile, "builtin-recipes");
  if (existsSync(bundled)) {
    return bundled;
  }
  // Published installs: the built-in recipes bundle inside the
  // @orionstack/recipes package (a direct dependency of this one).
  // Task 11C-Fix STEP 2: createRequire resolution is the AUTHORITATIVE
  // candidate — the old `../../../recipes` relative fallback resolved to
  // `node_modules/recipes` (nonexistent) inside nested installs like
  // `node_modules/@orionstack/cli/node_modules/@orionstack/compiler/dist/`.
  try {
    // Task 11C-Fix STEP 2: resolvePackageRoot walks up from the package's
    // ENTRY point — `./package.json` subpath resolution throws inside
    // packed installs (Orion exports maps expose only ".").
    const recipesPkgDir = resolvePackageRoot(thisFile + "/index.js", "@orionstack/recipes");
    const bundledRecipes = join(recipesPkgDir, "dist", "builtin-recipes");
    if (existsSync(bundledRecipes)) {
      return bundledRecipes;
    }
  } catch (error) {
    // Resolution failure falls through to the monorepo-relative probe.
    console.error(
      `[orion] builtin-recipes createRequire resolution failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return join(thisFile, "..", "..", "..", "recipes");
}

/**
 * Directory of THIS compiled module (dist/ during runtime).
 *
 * Task 11C-Fix STEP 1: `fileURLToPath` is the ONLY correct URL→path
 * conversion. `new URL(...).pathname` yields `/C:/Users/...` on Windows
 * (leading slash → `\C:\...` breaks every fs API) — silently passing on
 * Linux CI.
 */
function fileUrlToDirname(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Options per recipe id (pipeline pins live here, tool names stay in recipes). */
export function initRecipeOptions(
  recipeId: string,
  projectName: string,
  _decisions?: ScaffoldDecisions,
): Record<string, unknown> {
  switch (recipeId) {
    case "nextjs-app":
      return {
        projectName,
        nodeEngine: ORION_NODE_ENGINE,
        typescript: PINNED_VERSIONS.typescript,
        typesNode: PINNED_VERSIONS["@types/node"],
        typesReact: PINNED_VERSIONS["@types/react"],
        typesReactDom: PINNED_VERSIONS["@types/react-dom"],
        tailwindcss: PINNED_VERSIONS.tailwindcss,
        tailwindTurbopack: PINNED_VERSIONS["@tailwindcss/turbopack"],
        tsCompilerOptions: ORION_TS_COMPILER_OPTIONS,
      };
    case "oxc-quality":
      return {
        oxlint: PINNED_VERSIONS.oxlint,
        oxlintTsgolint: PINNED_VERSIONS["oxlint-tsgolint"],
        oxfmt: PINNED_VERSIONS.oxfmt,
      };
    case "vitest":
      return {
        vitest: PINNED_VERSIONS.vitest,
        pluginReact: PINNED_VERSIONS["@vitejs/plugin-react"],
        jsdom: PINNED_VERSIONS.jsdom,
        testingLibraryReact: PINNED_VERSIONS["@testing-library/react"],
        testingLibraryJestDom: PINNED_VERSIONS["@testing-library/jest-dom"],
        testingLibraryDom: PINNED_VERSIONS["@testing-library/dom"],
      };
    default:
      return {};
  }
}

/**
 * Runs the init recipe chain against the composed scaffold directory. Every
 * recipe is schema-validated, sandboxed, and verify[]-gated by the engine.
 */
export async function runInitRecipeChain(
  scaffoldDir: string,
  projectName: string,
  decisions: ScaffoldDecisions,
  dryRun: boolean,
): Promise<readonly ExecuteRecipeResult[]> {
  const builtinDir = resolveBuiltinRecipesDir();
  const loaded = await discoverRecipes(scaffoldDir, builtinDir);
  const byId = new Map(loaded.map((entry) => [entry.recipe.id, entry] as const));
  const missing = INIT_RECIPE_CHAIN.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new OrionError(
      `The init recipe chain is incomplete — missing built-in recipes: ${missing.join(", ")}.`,
      {
        code: "CONFIG_INVALID",
        details: { builtinDir, found: [...byId.keys()] },
        fixCommand: "Rebuild @orionstack/recipes (pnpm build bundles dist/builtin-recipes).",
      },
    );
  }
  const ordered = orderRecipes(INIT_RECIPE_CHAIN.map((id) => byId.get(id)!.recipe));
  const results: ExecuteRecipeResult[] = [];
  for (const recipe of ordered) {
    const entry = byId.get(recipe.id) as { recipe: typeof recipe; baseDir: string };
    results.push(
      await executeRecipe(recipe, {
        projectRoot: scaffoldDir,
        options: {
          ...initRecipeOptions(recipe.id, projectName),
          // Declared but unused during init staging (the scaffold already
          // exists here); consumed by `orion recipe run nextjs-app`.
          cnaBin: "",
          flags: officialCnaFlags(decisions),
        },
        ...(dryRun ? { dryRun: true } : {}),
        recipeBaseDir: entry.baseDir,
      }),
    );
  }
  return results;
}

/**
 * Composes the init file set and flushes it with guardrails. In a fresh
 * directory every file is new (`flush.written`); over an existing project the
 * user-owned conflicts behave exactly like every other compiler surface.
 */
export async function compileInit(options: InitOptions): Promise<InitResult> {
  const projectName = normalizeProjectName(options.projectName);
  const decisions = options.scaffold ?? DEFAULT_SCAFFOLD_DECISIONS;

  // Task 08 D3.2: scaffolding inside an ancestor pnpm workspace made
  // `pnpm install` in the new app resolve to the PARENT monorepo (empirically
  // verified with pnpm 10 — the child install runs the whole parent graph).
  // An isolated `packages: []` child workspace file makes the app its own
  // workspace root so installs stay local.
  const parentWorkspace = detectParentWorkspace(options.projectRoot);

  const vfs = createVfs();
  let scaffoldOutcome: ScaffoldOutcome;

  if (options.dryRun === true || options.diff === true) {
    // Preview: zero disk writes anywhere — the official CLI is NOT run.
    // The recipe chain is planned against a SEEDED staging dir (minimal
    // official manifest + tsconfig) so every detect predicate evaluates
    // faithfully, and the planned flags are reported.
    const staging = mkdtempSync(join(tmpdir(), "orion-init-dry-"));
    try {
      seedDryRunStaging(staging);
      const planned = await runInitRecipeChain(staging, projectName, decisions, true);
      const plannedFiles = new Set<string>();
      for (const entry of planned) {
        for (const plan of entry.plan) {
          if (plan.selected && "path" in plan.step) {
            plannedFiles.add(plan.step.path as string);
          }
        }
      }
      for (const relPath of plannedFiles) {
        vfs.writeFile(relPath, "");
      }
      scaffoldOutcome = {
        ran: false,
        flags: [projectName, ...officialCnaFlags(decisions)],
        version: OFFICIAL_CREATE_NEXT_APP_VERSION,
        source: decisions.source,
        packageManager: decisions.packageManager,
        recipes: planned.map((entry) => `${entry.recipeId}@${entry.targetId}`),
      };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    applyCompilerVfsSteps(vfs, projectName);
    appendOrionGitignoreEntries(vfs);
    if (parentWorkspace !== undefined) {
      vfs.writeFile("pnpm-workspace.yaml", ISOLATED_WORKSPACE_FILE);
    }
    stageVfsThroughOxfmt(vfs);
    writeScaffoldRecord(vfs, decisions, scaffoldOutcome.flags, scaffoldOutcome.version);
    const flush = await flushVfsWithGuardrails({ ...options, vfs });
    return {
      flush,
      scaffold: scaffoldOutcome,
      ...(parentWorkspace === undefined ? {} : { parentWorkspace }),
    };
  }

  // Real run: the OFFICIAL CLI generates the base (injectable runner keeps
  // offline tests deterministic), then the recipe chain composes Orion onto
  // it INSIDE the temp dir, and the guarded flush remains the only disk
  // writer into the real project.
  const run = options.runScaffold
    ? await options.runScaffold({ projectName, decisions })
    : await runOfficialCreateNextApp({ projectName, decisions });
  let chainResults: readonly ExecuteRecipeResult[] = [];
  try {
    chainResults = await runInitRecipeChain(run.dir, projectName, decisions, false);
  } catch (error) {
    rmSync(join(run.dir, ".."), { recursive: true, force: true });
    throw error;
  }
  copyComposedScaffoldIntoVfs(run.dir, vfs);
  applyCompilerVfsSteps(vfs, projectName);
  appendOrionGitignoreEntries(vfs);
  if (parentWorkspace !== undefined) {
    vfs.writeFile("pnpm-workspace.yaml", ISOLATED_WORKSPACE_FILE);
  }

  // Stage the intended set through oxfmt BEFORE the flush: what lands on
  // disk is already in its final formatted shape, so RE-INIT over an
  // existing scaffold compares equal (the old post-flush format pass made
  // every second run report user-owned conflicts).
  stageVfsThroughOxfmt(vfs);

  // After staging: the scaffold record carries the PRISTINE hashes of the
  // formatted final content (Task 10G STEP 2) — hashing pre-stage bytes
  // would not match the flushed (formatted) files the guard compares.
  writeScaffoldRecord(vfs, decisions, run.flags, run.version);

  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  // Binary scaffold assets (favicon, fonts) bypass the UTF-8 VFS and copy
  // byte-for-byte AFTER the flush; then the temp tree is removed.
  copyBinaryScaffoldAssets(run.dir, options.projectRoot);
  rmSync(join(run.dir, ".."), { recursive: true, force: true });

  return {
    flush,
    scaffold: {
      ran: true,
      flags: run.flags,
      version: run.version,
      source: decisions.source,
      packageManager: decisions.packageManager,
      recipes: chainResults.map((entry) => `${entry.recipeId}@${entry.targetId}`),
    },
    ...(parentWorkspace === undefined ? {} : { parentWorkspace }),
  };
}

/**
 * Compiler-side VFS steps that stay OUT of the recipes: dropping the
 * official ESLint artifacts (oxlint replaces the toolchain — the engine's
 * patch/merge contract cannot delete manifest keys) and rewriting the
 * official layout's generated-global prop type so a fresh scaffold passes
 * `tsc --noEmit` before any build.
 */
function applyCompilerVfsSteps(vfs: VirtualFileSystem, projectName: string): void {
  const files = vfs.listFiles();
  if (!files.includes("package.json")) {
    throw new OrionError(
      "The composed scaffold has no package.json — refusing to layer Orion onto an incomplete scaffold.",
      { code: "INTERNAL_ERROR", details: { found: files.slice(0, 40) }, exitCode: 1 },
    );
  }
  const packageJsonSource = vfs.readFile("package.json");
  if (packageJsonSource.trim() !== "") {
    const packageJson = JSON.parse(packageJsonSource) as {
      devDependencies?: Record<string, string>;
    };
    for (const removed of REMOVED_OFFICIAL_DEVDEPS) {
      delete packageJson.devDependencies?.[removed];
    }
    vfs.writeFile("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);
  }
  rewriteLayoutForStandaloneTypecheck(vfs);
  void projectName;
}

/**
 * The official CNA 16.5.3 layout types its props as `LayoutProps<"/">` — a
 * GLOBAL type generated into `.next/types` by the first `next dev`/build.
 * A fresh scaffold must pass `tsc --noEmit` IMMEDIATELY (`orion check` runs
 * before any build), so the layout prop type is rewritten to the standard
 * `{ children: ReactNode }` shape. Everything else in the official layout
 * (Geist fonts, metadata) stays byte-identical.
 */
function rewriteLayoutForStandaloneTypecheck(vfs: VirtualFileSystem): void {
  if (!vfs.listFiles().includes("src/app/layout.tsx")) {
    return;
  }
  const layout = vfs.readFile("src/app/layout.tsx");
  if (!layout.includes("LayoutProps")) {
    return;
  }
  let updated = layout
    .replace(
      /export default function (\w+)\(\{ children \}: LayoutProps<"[^"]*">\)/,
      "export default function $1({ children }: { children: ReactNode })",
    )
    .replace(
      /import type \{ Metadata \} from "next";/,
      'import type { ReactNode } from "react";\nimport type { Metadata } from "next";',
    );
  if (updated === layout) {
    return;
  }
  vfs.writeFile("src/app/layout.tsx", updated);
}

/**
 * Seeds a REPRESENTATIVE official staging for dry-run previews (the real
 * CNA output never exists there). Dependencies mirror the captured official
 * 16.5.3 output so every recipe detect predicate evaluates faithfully.
 */
const OFFICIAL_BASE_PACKAGE_JSON: Record<string, unknown> = {
  name: "base",
  version: "0.1.0",
  private: true,
  scripts: {
    dev: "next dev",
    build: "next build",
    start: "next start",
    lint: "eslint",
  },
  dependencies: { next: "16.5.3", react: "19.3.1", "react-dom": "19.3.1" },
  devDependencies: {
    "@tailwindcss/turbopack": "4.3.3",
    "@types/node": "^20",
    "@types/react": "^19",
    "@types/react-dom": "^19",
    eslint: "^10",
    "eslint-config-next": "16.5.3",
    tailwindcss: "4.3.3",
    typescript: "^5",
  },
};

function seedDryRunStaging(staging: string): void {
  writeFileSync(
    join(staging, "package.json"),
    `${JSON.stringify(OFFICIAL_BASE_PACKAGE_JSON, null, 2)}\n`,
  );
  writeFileSync(
    join(staging, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true }, include: ["**/*.ts"], exclude: ["node_modules"] }, null, 2)}\n`,
  );
}

/**
 * Copies the composed (recipe-processed) scaffold into the VFS as UTF-8
 * text. Binary assets (favicon, fonts, images) are NOT VFS'd — they copy
 * byte-for-byte after the flush (see {@link copyBinaryScaffoldAssets}).
 */
function copyComposedScaffoldIntoVfs(scaffoldDir: string, vfs: VirtualFileSystem): void {
  for (const relPath of listScaffoldFiles(scaffoldDir)) {
    if (isBinaryScaffoldAsset(relPath) || SCAFFOLD_DROPS.has(relPath)) {
      continue;
    }
    vfs.writeFile(relPath, readFileSync(`${scaffoldDir}/${relPath}`, "utf8"));
  }
  if (!vfs.listFiles().includes("package.json")) {
    throw new OrionError(
      "The composed scaffold is missing package.json — refusing to layer Orion onto an incomplete scaffold.",
      { code: "INTERNAL_ERROR", exitCode: 1 },
    );
  }
}

/** Lists every text file of the composed scaffold as normalized relative paths. */
function listScaffoldFiles(scaffoldDir: string): readonly string[] {
  return walkRealDirectory(scaffoldDir).map((absolute) =>
    normalizeRelPath(absolute.slice(scaffoldDir.length + 1)),
  );
}

/**
 * Writes the machine-owned scaffold record (`.orion/scaffold.json`) so later
 * surfaces (`orion build` dependency installs, `orion dev`) reuse the exact
 * decided package manager — lockfile evidence then corroborates it.
 *
 * Task 10G STEP 2: the record also carries `pristineHashes` — the SHA-256 of
 * every Orion-customizable file as `orion init` LEFT it (post-format). The
 * build-time guardrails compare the on-disk hash against this record: a
 * match proves the user never touched the file, so the Decision Loop may
 * update it without `--overwrite`; a mismatch re-enables the strict
 * MISSING_REQUIRED_FLAGS conflict guard.
 */
function writeScaffoldRecord(
  vfs: VirtualFileSystem,
  decisions: ScaffoldDecisions,
  flags: readonly string[],
  version: string,
): void {
  vfs.writeFile(
    ".orion/scaffold.json",
    `${JSON.stringify(
      {
        createNextAppVersion: version,
        flags: [...flags],
        packageManager: decisions.packageManager,
        reactCompiler: decisions.reactCompiler,
        git: decisions.git,
        source: decisions.source,
        pristineHashes: computePristineHashes(vfs),
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * Stages the intended file set through the bundled oxfmt inside a temp dir
 * and reads the FORMATTED content back into the VFS. The flush then writes
 * final-formatted bytes, so subsequent inits compare byte-equal (skips, not
 * conflicts) and `orion check`'s format gate passes immediately.
 */
function stageVfsThroughOxfmt(vfs: VirtualFileSystem): void {
  const staging = mkdtempSync(join(tmpdir(), "orion-init-fmt-"));
  try {
    for (const relPath of vfs.listFiles()) {
      const target = `${staging}/${relPath}`;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, vfs.readFile(relPath), "utf8");
    }
    const result = runBundledOxfmt(["--write", "."], staging);
    if (result.status !== 0) {
      // Formatting is cosmetic-but-enforced; a staging failure keeps the
      // unformatted intended set rather than aborting the scaffold.
      return;
    }
    for (const relPath of listStagedFiles(staging)) {
      vfs.writeFile(relPath, readFileSync(`${staging}/${relPath}`, "utf8"));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Lists every staged file as normalized relative paths. */
function listStagedFiles(staging: string): readonly string[] {
  const files: string[] = [];
  const stack = [staging];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = `${current}/${entry.name}`;
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        files.push(normalizeRelPath(fullPath.slice(staging.length + 1)));
      }
    }
  }
  return files.sort();
}

/**
 * Copies binary scaffold assets (favicon, fonts, images) byte-for-byte from
 * the official output — AFTER the guarded flush (the UTF-8 VFS cannot carry
 * them). Existing files are never overwritten (user-owned); the projectRoot
 * was already path-validated by the flush chain.
 */
function copyBinaryScaffoldAssets(cnaDir: string, projectRoot: string): void {
  for (const relPath of listScaffoldFiles(cnaDir)) {
    if (!isBinaryScaffoldAsset(relPath)) {
      continue;
    }
    const target = join(projectRoot, relPath);
    if (existsSync(target)) {
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(`${cnaDir}/${relPath}`, target);
  }
}

/**
 * Walks upward from the target root (excluding the target itself) to find
 * the nearest ancestor directory containing `pnpm-workspace.yaml`.
 */
function detectParentWorkspace(projectRoot: string): string | undefined {
  let current = dirname(projectRoot);
  for (;;) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined; // filesystem root reached
    }
    current = parent;
  }
}

/** Manifest-compatible project name (lowercase alnum, dash, underscore). */
function normalizeProjectName(projectName: string): string {
  const normalized = projectName.trim().toLowerCase().replaceAll(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9-_]{0,62}$/.test(normalized)) {
    throw new OrionError(
      `Project name "${projectName}" must be lowercase alphanumeric with dashes or underscores (max 63 chars).`,
      { code: "CONFIG_INVALID" },
    );
  }
  return normalized;
}
