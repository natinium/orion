import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OrionError } from "@orionstack/core";

/**
 * Resolves Orion's copy asset (the clean-room `templates/base` canvas) in
 * BOTH worlds:
 *
 * 1. Monorepo development/tests — the template lives next to the workspace
 *    root.
 * 2. Published npm package — a sanitized copy ships inside `dist/`
 *    (`template-base/`), so consumers never depend on a repository checkout.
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

/** Candidate list for the base template directory. */
function templateCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.ORION_TEMPLATE_DIR) {
    candidates.push(process.env.ORION_TEMPLATE_DIR);
  }
  const workspaceRoot = resolveWorkspaceRoot();
  if (workspaceRoot) {
    candidates.push(`${workspaceRoot}/templates/base`);
  }
  candidates.push(`${compilerPackageRoot()}/dist/template-base`);
  candidates.push(`${compilerPackageRoot()}/template-base`);
  return candidates;
}

/**
 * Absolute path of the `templates/base` clean-room canvas.
 * Precedence: `$ORION_TEMPLATE_DIR` → monorepo workspace → bundled copy.
 */
export function resolveTemplateRoot(): string {
  for (const candidate of templateCandidates()) {
    if (existsSync(`${candidate}/package.json`)) {
      return candidate;
    }
  }
  throw new OrionError("Could not locate the base template directory.", {
    code: "CONFIG_INVALID",
    details: { candidates: templateCandidates() },
    fixCommand: "Set ORION_TEMPLATE_DIR to a checkout of templates/base.",
  });
}
