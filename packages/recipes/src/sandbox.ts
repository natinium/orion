import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { minimatch } from "minimatch";
import { EXIT_CODES, OrionError, type OrionRecipe } from "@orionstack/core";

/**
 * Capability sandbox (Task 11A STEP 2).
 *
 * Enforces the recipe's declared capabilities as a HARD security boundary
 * before anything touches the project: `exec` allow-lists binary names,
 * `write` allow-lists path globs relative to the project root. Violations
 * throw `RECIPE_CAPABILITY_DENIED` with `EXIT_CODES.SECURITY_VIOLATION` —
 * the engine never trusts a recipe beyond its declared capabilities.
 */

/** Resolves a recipe-relative path and verifies it stays inside `rootDir`. */
export function assertPathInsideRoot(rootDir: string, relOrAbs: string, label: string): string {
  const root = resolve(rootDir);
  const candidate = isAbsolute(relOrAbs) ? resolve(relOrAbs) : resolve(root, relOrAbs);
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new OrionError(
      `The recipe ${label} "${relOrAbs}" escapes the project root — path refused.`,
      {
        code: "RECIPE_CAPABILITY_DENIED",
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        details: { rootDir, path: relOrAbs },
      },
    );
  }
  return candidate;
}

/** Refuses any real-disk ancestor or target that is (or traverses) a symlink. */
export function assertNoSymlinkPath(rootDir: string, absolutePath: string): void {
  let current = absolutePath;
  const root = resolve(rootDir);
  while (current.length > root.length) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      // Missing segment (file not yet created) — nothing to refuse here.
      current = join(current, "..");
      continue;
    }
    if (stat.isSymbolicLink()) {
      throw new OrionError(
        `Refusing to operate through a symlink at "${current}" — capability sandbox violation.`,
        {
          code: "RECIPE_CAPABILITY_DENIED",
          exitCode: EXIT_CODES.SECURITY_VIOLATION,
          details: { path: current },
        },
      );
    }
    const parent = join(current, "..");
    if (parent === current) {
      break;
    }
    current = parent;
  }
  // The root itself must also be a real directory (not a link farm entry).
  try {
    if (lstatSync(root).isSymbolicLink() || realpathSync(root) !== resolve(root)) {
      throw new OrionError(`Refusing to operate through a symlinked project root: ${root}`, {
        code: "RECIPE_CAPABILITY_DENIED",
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
      });
    }
  } catch (error) {
    if (error instanceof OrionError) {
      throw error;
    }
  }
}

/** Verifies `command` is explicitly declared in the recipe's exec capability. */
export function assertExecAllowed(recipe: OrionRecipe, command: string): void {
  if (!recipe.capabilities.exec.includes(command)) {
    throw new OrionError(
      `The recipe "${recipe.id}" declared no exec capability for "${command}" — execution refused.`,
      {
        code: "RECIPE_CAPABILITY_DENIED",
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        details: { recipeId: recipe.id, command, declared: recipe.capabilities.exec },
      },
    );
  }
}

/** Verifies a target write path matches at least one declared write glob. */
export function assertWriteAllowed(recipe: OrionRecipe, rootDir: string, relPath: string): void {
  assertPathInsideRoot(rootDir, relPath, "write path");
  const normalized = relPath.split("\\").join("/");
  const allowed = recipe.capabilities.write.some(
    (glob) =>
      minimatch(normalized, glob, { dot: true }) ||
      minimatch(normalized, `${glob}/**`, { dot: true }),
  );
  if (!allowed) {
    throw new OrionError(
      `The recipe "${recipe.id}" declared no write capability covering "${normalized}" — write refused.`,
      {
        code: "RECIPE_CAPABILITY_DENIED",
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        details: { recipeId: recipe.id, path: normalized, declared: recipe.capabilities.write },
      },
    );
  }
}

/** Verifies a removal path against the write globs (removal is a write). */
export function assertRemoveAllowed(recipe: OrionRecipe, rootDir: string, relPath: string): void {
  assertWriteAllowed(recipe, rootDir, relPath);
}
