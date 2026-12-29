import { existsSync } from "node:fs";
import { dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Scaffold asset classification (Task 11A — overlay-free composition).
 *
 * Orion ships ZERO vendored canvas files: the scaffold comes from official
 * upstream CLIs (`create-next-app`, the `shadcn` recipe) and the init/build
 * recipe chains. This module only classifies binary scaffold assets (copied
 * byte-for-byte OUTSIDE the UTF-8 VFS) and resolves the monorepo workspace
 * root for the built-in recipe directories.
 */

/**
 * Binary file extensions copied byte-for-byte OUTSIDE the UTF-8 VFS (the
 * official scaffold's favicon and any font/image assets the official CLI
 * generates). Everything else flows through the guardrailed VFS as text.
 */
export const BINARY_SCAFFOLD_EXTENSIONS = new Set([
  ".ico",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".icns",
]);

/** True when a scaffold-relative path is a binary asset (never VFS'd). */
export function isBinaryScaffoldAsset(relPath: string): boolean {
  return BINARY_SCAFFOLD_EXTENSIONS.has(extname(relPath).toLowerCase());
}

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
