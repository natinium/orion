import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OrionError } from "@orionstack/core";
import { normalizeRelPath } from "../vfs";
import { createVfs } from "../vfs";
import { walkRealDirectory } from "../vfs";
import { flushVfsWithGuardrails } from "../guardrails/flush";
import type { FlushOptions, FlushResult } from "../guardrails/flush";
import { TEMPLATE_COPY_EXCLUDES, resolveTemplateRoot } from "../templates-loader";
import type { VirtualFileSystem } from "../vfs";

/**
 * `init` compiler — composes a fresh Orion application from the clean-room
 * `templates/base` canvas inside a VFS and flushes it through the standard
 * guardrail chain.
 *
 * v3: the base ships ZERO `@orionstack/*` runtime dependencies, zero domain
 * files, and zero secrets — `compileInit` personalizes the package name,
 * keeps the tsconfig standalone, and preserves the Task 08 parent-workspace
 * isolation guard. Everything else is the plain upstream template.
 */

/** Options for {@link compileInit} (init composes its own VFS). */
export interface InitOptions extends Omit<FlushOptions, "vfs"> {
  /** New project directory (absolute). Created when missing. */
  readonly projectRoot: string;
  /** Project name (also used as npm package name). */
  readonly projectName: string;
}

/** Result of {@link compileInit}. */
export interface InitResult {
  /** Guarded flush outcome. */
  readonly flush: FlushResult;
  /**
   * Set when the target sits inside an ancestor pnpm workspace: the nearest
   * ancestor directory containing `pnpm-workspace.yaml`. An isolated child
   * `pnpm-workspace.yaml` was written into the scaffold so installs stay
   * local to the app (Task 08 D3.2).
   */
  readonly parentWorkspace?: string;
}

/** Files excluded from the template copy (never shipped into a scaffold). */
const TEMPLATE_FILE_EXCLUDES = new Set([".gitkeep"]);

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
 * Composes the init file set and flushes it with guardrails. In a fresh
 * directory every file is new (`flush.written`); over an existing project the
 * user-owned conflicts behave exactly like every other compiler surface.
 */
export async function compileInit(options: InitOptions): Promise<InitResult> {
  const templateRoot = resolveTemplateRoot();
  const vfs = copyTemplateIntoVfs(templateRoot);

  const projectName = normalizeProjectName(options.projectName);

  // Task 08 D3.2: scaffolding inside an ancestor pnpm workspace made
  // `pnpm install` in the new app resolve to the PARENT monorepo (empirically
  // verified with pnpm 10 — the child install runs the whole parent graph).
  // An isolated `packages: []` child workspace file makes the app its own
  // workspace root so installs stay local. Only written when a parent
  // workspace exists — templates/base inside Orion itself is untouched.
  const parentWorkspace = detectParentWorkspace(options.projectRoot);
  if (parentWorkspace !== undefined) {
    vfs.writeFile("pnpm-workspace.yaml", ISOLATED_WORKSPACE_FILE);
  }

  const packageJson = JSON.parse(vfs.readFile("package.json")) as Record<string, unknown>;
  packageJson["name"] = projectName;
  vfs.writeFile("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);

  rewriteStandaloneTsconfig(vfs);

  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  return {
    flush,
    ...(parentWorkspace === undefined ? {} : { parentWorkspace }),
  };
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

/** Copies the template tree into the VFS — agent docs included, .gitkeep dropped. */
function copyTemplateIntoVfs(templateRoot: string): VirtualFileSystem {
  const vfs = createVfs();
  for (const absolutePath of walkRealDirectory(templateRoot, {
    excludeSegments: TEMPLATE_COPY_EXCLUDES,
  })) {
    const relPath = normalizeRelPath(absolutePath.slice(templateRoot.length + 1));
    if (TEMPLATE_FILE_EXCLUDES.has(relPath)) {
      continue;
    }
    vfs.writeFile(relPath, readFileSync(absolutePath, "utf8"));
  }
  return vfs;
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

/**
 * Base compiler options inlined into every scaffolded app. The template
 * tsconfig is already standalone (no `extends`); this safety net keeps
 * scaffolds fully standalone even if the template later extends a shared
 * base that does not exist outside the repository.
 */
const STANDALONE_APP_COMPILER_OPTIONS: Record<string, unknown> = {
  target: "ES2022",
  lib: ["DOM", "DOM.Iterable", "ES2022"],
  module: "ESNext",
  moduleResolution: "bundler",
  moduleDetection: "force",
  strict: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  esModuleInterop: true,
  skipLibCheck: true,
  forceConsistentCasingInFileNames: true,
  resolveJsonModule: true,
  noEmit: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noFallthroughCasesInSwitch: true,
};

/**
 * Replaces the template tsconfig's monorepo-relative `extends` (if any) with
 * the inlined standalone base options (template options win on conflicts).
 */
function rewriteStandaloneTsconfig(vfs: VirtualFileSystem): void {
  if (!vfs.listFiles().includes("tsconfig.json")) {
    return;
  }
  const tsconfig = JSON.parse(vfs.readFile("tsconfig.json")) as {
    extends?: string;
    compilerOptions?: Record<string, unknown>;
  };
  if (tsconfig.extends === undefined) {
    return;
  }
  const templateOptions = tsconfig.compilerOptions ?? {};
  delete tsconfig.extends;
  tsconfig.compilerOptions = { ...STANDALONE_APP_COMPILER_OPTIONS, ...templateOptions };
  vfs.writeFile("tsconfig.json", `${JSON.stringify(tsconfig, null, 2)}\n`);
}
