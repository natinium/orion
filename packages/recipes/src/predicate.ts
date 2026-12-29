import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RecipePredicate } from "@orionstack/core";

/**
 * Detect-predicate evaluator (Task 11A STEP 2).
 *
 * Pure filesystem + package.json inspection against a project root — zero
 * tool knowledge, zero network. `options` feeds the `nonEmpty` predicate so
 * callers can gate steps on decided option values too.
 */

interface PackageManifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

/** Reads the project's package.json (undefined when absent or unparseable). */
export function readProjectManifest(projectRoot: string): PackageManifest | undefined {
  const path = join(projectRoot, "package.json");
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
  } catch {
    return undefined;
  }
}

/** File or directory exists on disk. */
function pathExists(projectRoot: string, relPath: string): boolean {
  return existsSync(join(projectRoot, relPath));
}

/** File exists and carries non-whitespace content (or is a non-empty dir). */
function pathNonEmpty(projectRoot: string, relPath: string): boolean {
  const absolute = join(projectRoot, relPath);
  if (!existsSync(absolute)) {
    return false;
  }
  const stat = statSync(absolute);
  if (stat.isDirectory()) {
    return readdirSync(absolute).length > 0;
  }
  return stat.size > 0 && readFileSync(absolute, "utf8").trim().length > 0;
}

/** Evaluates one predicate node (recursive for not/all/any). */
export function evaluatePredicate(
  projectRoot: string,
  predicate: RecipePredicate,
  options: Readonly<Record<string, unknown>> = {},
): boolean {
  switch (predicate.kind) {
    case "hasDep":
      return readProjectManifest(projectRoot)?.dependencies?.[predicate.name] !== undefined;
    case "hasDevDep":
      return readProjectManifest(projectRoot)?.devDependencies?.[predicate.name] !== undefined;
    case "hasFile":
      return pathExists(projectRoot, predicate.path);
    case "hasAnyFile":
      return predicate.paths.some((path) => pathExists(projectRoot, path));
    case "fileContains": {
      const path = join(projectRoot, predicate.path);
      if (!existsSync(path) || !statSync(path).isFile()) {
        return false;
      }
      return readFileSync(path, "utf8").includes(predicate.needle);
    }
    case "nonEmpty": {
      if (predicate.path.startsWith("options:")) {
        const key = predicate.path.slice("options:".length);
        const value = options[key];
        if (Array.isArray(value)) {
          return value.length > 0;
        }
        if (value === undefined || value === null) {
          return false;
        }
        const rendered =
          typeof value === "string" || typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : JSON.stringify(value);
        return rendered.trim().length > 0;
      }
      return pathNonEmpty(projectRoot, predicate.path);
    }
    case "not":
      return !evaluatePredicate(projectRoot, predicate.predicate, options);
    case "all":
      return predicate.predicates.every((node) => evaluatePredicate(projectRoot, node, options));
    case "any":
      return predicate.predicates.some((node) => evaluatePredicate(projectRoot, node, options));
  }
}

/** Resolves a step/target `cwd` relative to the project root. */
export function resolveStepCwd(projectRoot: string, cwd?: string): string {
  return cwd === undefined ? projectRoot : join(projectRoot, cwd);
}

/** Directory of a relative path (for `mkdir -p` semantics before writes). */
export function parentDirOf(relPath: string): string {
  return dirname(relPath);
}
