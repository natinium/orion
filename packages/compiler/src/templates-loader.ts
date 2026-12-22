import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OrionError } from "@orionstack/core";

/**
 * Resolves Orion's copy assets (the next-web template and the `@orionstack/next`
 * helper sources) in BOTH worlds:
 *
 * 1. Monorepo development/tests — everything lives next to the workspace root.
 * 2. Published npm package — a sanitized copy ships inside `dist/`
 *    (`template-next-web/`, `orion-next/`), so consumers never depend on a
 *    checkout of the Orion repository.
 */

/** Directory names never copied from the template into a project. */
export const TEMPLATE_COPY_EXCLUDES = [
  ".data",
  ".git",
  ".next",
  ".turbo",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "test-results",
] as const;

/** Walks upward from `startDir` until `predicate` matches a directory. */
function findUp(startDir: string, predicate: (dir: string) => boolean): string | null {
  let current = startDir;
  for (;;) {
    if (predicate(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/** This package's own root (works from `src/` and from `dist/`). */
function compilerPackageRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  return findUp(dirname(thisFile), (dir) => existsSync(`${dir}/package.json`)) ?? dirname(thisFile);
}

/**
 * Monorepo workspace root (contains `pnpm-workspace.yaml`), or `null` when
 * the compiler is running from a published npm install.
 */
export function resolveWorkspaceRoot(): string | null {
  return findUp(compilerPackageRoot(), (dir) => existsSync(`${dir}/pnpm-workspace.yaml`));
}

/** Candidate list for the next-web template directory. */
function templateCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.ORION_TEMPLATE_DIR) {
    candidates.push(process.env.ORION_TEMPLATE_DIR);
  }
  const workspaceRoot = resolveWorkspaceRoot();
  if (workspaceRoot) {
    candidates.push(`${workspaceRoot}/templates/next-web`);
  }
  candidates.push(`${compilerPackageRoot()}/dist/template-next-web`);
  candidates.push(`${compilerPackageRoot()}/template-next-web`);
  return candidates;
}

/**
 * Absolute path of the `templates/next-web` reference application.
 * Precedence: `$ORION_TEMPLATE_DIR` → monorepo workspace → bundled copy.
 */
export function resolveTemplateRoot(): string {
  for (const candidate of templateCandidates()) {
    if (existsSync(`${candidate}/package.json`)) {
      return candidate;
    }
  }
  throw new OrionError("Could not locate the next-web template directory.", {
    code: "CONFIG_INVALID",
    details: { candidates: templateCandidates() },
    fixCommand: "Set ORION_TEMPLATE_DIR to a checkout of templates/next-web.",
  });
}

/** Candidate list for the @orionstack/next helper sources. */
function orionNextCandidates(): string[] {
  const candidates: string[] = [];
  const workspaceRoot = resolveWorkspaceRoot();
  if (workspaceRoot) {
    candidates.push(`${workspaceRoot}/packages/next/src`);
  }
  candidates.push(`${compilerPackageRoot()}/dist/orion-next`);
  candidates.push(`${compilerPackageRoot()}/orion-next`);
  return candidates;
}

/**
 * Absolute path of the `@orionstack/next` TypeScript sources used by
 * `orion eject`. Precedence: monorepo workspace → bundled copy.
 */
export function resolveOrionNextSrc(): string {
  for (const candidate of orionNextCandidates()) {
    if (existsSync(`${candidate}/index.ts`) || existsSync(`${candidate}/index.mjs`)) {
      return candidate;
    }
  }
  throw new OrionError("Could not locate @orionstack/next sources for eject.", {
    code: "CONFIG_INVALID",
    details: { candidates: orionNextCandidates() },
    fixCommand: "Install @orionstack/next, or run eject inside the Orion monorepo.",
  });
}
