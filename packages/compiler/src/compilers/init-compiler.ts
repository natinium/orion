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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runBundledOxfmt } from "../format";
import { OrionError } from "@orionstack/core";
import { DEFAULT_SCAFFOLD_DECISIONS, type ScaffoldDecisions } from "@orionstack/ai";
import { normalizeRelPath, walkRealDirectory } from "../vfs";
import { createVfs } from "../vfs";
import { flushVfsWithGuardrails, PRISTINE_TRACKED_PATHS } from "../guardrails/flush";
import type { FlushOptions, FlushResult } from "../guardrails/flush";
import { isBinaryScaffoldAsset, resolveOverlayRoot } from "../templates-loader";
import type { VirtualFileSystem } from "../vfs";
import {
  runOfficialCreateNextApp,
  OFFICIAL_CREATE_NEXT_APP_VERSION,
  type CreateNextAppRunner,
} from "../scaffold/create-next-app";
import {
  BASE_DEPENDENCIES,
  BASE_DEV_DEPENDENCIES,
  BASE_ENGINES,
  BASE_SCRIPTS,
  ORION_TS_COMPILER_OPTIONS,
  PIPELINE_VERSION_OVERRIDES,
  REMOVED_OFFICIAL_DEVDEPS,
} from "../scaffold/manifest";

/**
 * `init` compiler (Task 10D STEP 1 — OFFICIAL create-next-app base).
 *
 * Pipeline:
 * 1. The OFFICIAL `create-next-app@16.5.3` generates the base app into a
 *    temp dir (`--skip-install`, cross-OS `shell: false` spawn).
 * 2. Its authentic output (`.gitignore`, `next.config.ts`, `tsconfig.json`,
 *    Geist layout, favicon, ESLint files, …) is read into the init VFS.
 * 3. The minimal Orion overlay is applied (shadcn config, `cn()`, canvas
 *    placeholder page, theme tokens, oxlint/oxfmt/vitest tooling, agent
 *    docs appended to the official AGENTS.md) and ESLint artifacts are
 *    stripped (oxlint replaces it).
 * 4. `package.json` gets the project name + pipeline pins/scripts; the
 *    tsconfig gets the strict compiler options; the Task 08 parent-workspace
 *    isolation guard is preserved.
 * 5. Everything flushes through the standard guardrail chain — the ONLY
 *    disk writer (binary assets like `favicon.ico` copy byte-for-byte after
 *    the flush, path-safety checked).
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

/** Files that must exist in the official output before Orion layers on top. */
const REQUIRED_OFFICIAL_FILES = ["package.json", "tsconfig.json", "next.config.ts", ".gitignore"];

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
    // The planned overlays + mutations are still reported faithfully.
    scaffoldOutcome = {
      ran: false,
      flags: await plannedFlags(projectName, decisions),
      version: OFFICIAL_CREATE_NEXT_APP_VERSION,
      source: decisions.source,
      packageManager: decisions.packageManager,
    };
  } else {
    const run = options.runScaffold
      ? await options.runScaffold({ projectName, decisions })
      : await runOfficialCreateNextApp({ projectName, decisions });
    copyOfficialOutputIntoVfs(run.dir, vfs);
    applyOverlayIntoVfs(vfs);
    applyManifestMutations(vfs, projectName);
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
      },
      ...(parentWorkspace === undefined ? {} : { parentWorkspace }),
    };
  }

  // Dry-run preview path: the official CLI was NOT run. The deterministic
  // overlays + mutations are still reported faithfully as planned writes.
  applyOverlayIntoVfs(vfs);
  applyManifestMutations(vfs, projectName);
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

/** Builds the flag list for dry-run reporting without running anything. */
async function plannedFlags(
  projectName: string,
  decisions: ScaffoldDecisions,
): Promise<readonly string[]> {
  // The runner builds the argv; importing lazily avoids a cycle at module
  // init. Deterministic flags only — no spawn.
  const { officialCnaFlags } = await import("../scaffold/create-next-app");
  return [projectName, ...officialCnaFlags(decisions)];
}

/**
 * Copies the official create-next-app output into the VFS as UTF-8 text.
 * Binary assets (favicon, fonts, images) are NOT VFS'd — they copy
 * byte-for-byte after the flush (see {@link copyBinaryScaffoldAssets}).
 */
function copyOfficialOutputIntoVfs(cnaDir: string, vfs: VirtualFileSystem): void {
  for (const relPath of listScaffoldFiles(cnaDir)) {
    if (isBinaryScaffoldAsset(relPath) || SCAFFOLD_DROPS.has(relPath)) {
      continue;
    }
    vfs.writeFile(relPath, readFileSync(`${cnaDir}/${relPath}`, "utf8"));
  }
  for (const required of REQUIRED_OFFICIAL_FILES) {
    if (!vfs.listFiles().includes(required)) {
      throw new OrionError(
        `The official create-next-app output is missing "${required}" — refusing to layer Orion onto an incomplete scaffold.`,
        {
          code: "INTERNAL_ERROR",
          details: { required, found: vfs.listFiles().slice(0, 40) },
          exitCode: 1,
        },
      );
    }
  }
}

/** Lists every text file of the generated app as normalized relative paths. */
function listScaffoldFiles(cnaDir: string): readonly string[] {
  return walkRealDirectory(cnaDir).map((absolute) =>
    normalizeRelPath(absolute.slice(cnaDir.length + 1)),
  );
}

/** Layers the Orion overlay onto the official output (CNA files win none). */
function applyOverlayIntoVfs(vfs: VirtualFileSystem): void {
  const overlayRoot = resolveOverlayRoot();
  for (const relPath of walkRealDirectory(overlayRoot)) {
    const normalized = normalizeRelPath(relPath.slice(overlayRoot.length + 1));
    vfs.writeFile(normalized, readFileSync(relPath, "utf8"));
  }
  // The official AGENTS.md (regenerated by `next dev` — never delete it)
  // keeps its Next.js guidance; Orion's workflow overlay is APPENDED. Under
  // dry-run the official CLI never ran, so the overlay stands alone.
  const orionOverlay = readFileSync(`${resolveOverlayRoot()}/AGENTS-orion.md`, "utf8");
  const agents = vfs.listFiles().includes("AGENTS.md")
    ? `${vfs.readFile("AGENTS.md").trimEnd()}\n\n${orionOverlay}`
    : orionOverlay;
  vfs.writeFile("AGENTS.md", agents);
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
 * Applies the manifest mutations: project name, pipeline pins, Orion
 * scripts, engines — plus the strict tsconfig options and ESLint dep
 * removal. Deterministic JSON edits, never hand-authored framework files.
 */
/**
 * Seeds a REPRESENTATIVE official manifest when the real CNA output is not
 * in the VFS (dry-run previews compose the deterministic outcome without
 * running the official CLI). Dependencies mirror the captured official
 * 16.5.3 output; versions still get the pipeline overrides applied.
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

function applyManifestMutations(vfs: VirtualFileSystem, projectName: string): void {
  if (!vfs.listFiles().includes("package.json")) {
    vfs.writeFile("package.json", `${JSON.stringify(OFFICIAL_BASE_PACKAGE_JSON, null, 2)}\n`);
  }
  const packageJson = JSON.parse(vfs.readFile("package.json")) as {
    name?: string;
    version?: string;
    private?: boolean;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    engines?: Record<string, string>;
  };
  packageJson["name"] = projectName;
  packageJson["private"] = true;
  packageJson["scripts"] = { ...BASE_SCRIPTS };
  const dependencies = { ...packageJson["dependencies"] };
  for (const [name, version] of Object.entries({
    ...BASE_DEPENDENCIES,
    ...PIPELINE_VERSION_OVERRIDES,
  })) {
    dependencies[name] = version;
  }
  packageJson["dependencies"] = sortedEntries(dependencies);
  const devDependencies = { ...packageJson["devDependencies"] };
  for (const removed of REMOVED_OFFICIAL_DEVDEPS) {
    delete devDependencies[removed];
  }
  for (const [name, version] of Object.entries(BASE_DEV_DEPENDENCIES)) {
    devDependencies[name] = version;
  }
  packageJson["devDependencies"] = sortedEntries(devDependencies);
  packageJson["engines"] = { ...BASE_ENGINES };
  vfs.writeFile("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);

  rewriteStrictTsconfig(vfs);
  rewriteLayoutForStandaloneTypecheck(vfs);
}

/** Sorts a dependency record alphabetically (stable manifests). */
function sortedEntries(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((name) => [name, record[name] as string]),
  );
}

/**
 * Layers Orion's strict compiler options ONTO the official CNA tsconfig
 * (Orion options win — they are pipeline guarantees like `noUnusedLocals`).
 *
 * Task 10G STEP 3: Next 16.5.3's dev server generates internal type files
 * under `.next/dev/types/` (e.g. `validator.ts` carrying unused types) and
 * references them from the tsconfig `include`. Combined with Orion's
 * pipeline `noUnusedLocals: true`, running `orion check` while `orion dev
 * start` is live failed `tsc --noEmit` with TS6196 on Next's OWN generated
 * code. The generated tsconfig therefore puts `.next/dev` in `exclude`:
 * TypeScript exclusion WINS over include patterns, so Next's dev-generated
 * files are never type-checked while strict checking stays active across
 * `src/**`.
 *
 * The include entry Next expects is deliberately NOT stripped: removing it
 * makes every `next build`/`next dev` REWRITE the tsconfig (Next's JSON
 * re-serialization uses long arrays and is not oxfmt-clean), which broke the
 * canvas `orion check` format gate on the very next toolchain run — verified
 * end-to-end by the packed-tarball CLI smoke.
 */
function rewriteStrictTsconfig(vfs: VirtualFileSystem): void {
  if (!vfs.listFiles().includes("tsconfig.json")) {
    return;
  }
  const tsconfig = JSON.parse(vfs.readFile("tsconfig.json")) as {
    compilerOptions?: Record<string, unknown>;
    include?: unknown;
    exclude?: unknown;
  };
  tsconfig.compilerOptions = {
    ...tsconfig.compilerOptions,
    ...ORION_TS_COMPILER_OPTIONS,
  };
  // `.next/dev` is machine-generated dev-server output — never type-checked
  // (exclusion beats include in the TypeScript resolution order).
  const exclude = Array.isArray(tsconfig.exclude)
    ? (tsconfig.exclude as unknown[]).filter((entry): entry is string => typeof entry === "string")
    : [];
  tsconfig["exclude"] = [...new Set([...exclude, "node_modules", ".next/dev"])];
  vfs.writeFile("tsconfig.json", `${JSON.stringify(tsconfig, null, 2)}\n`);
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
