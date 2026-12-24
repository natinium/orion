import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { OrionError } from "@orionstack/core";

/**
 * Exact-version resolution for the libraries Orion reflects. Versions come
 * from the REAL installed package manifests — never hardcoded guesses — so
 * `libraryVersion` stamps in `UnifiedOption` are always accurate.
 */

/**
 * Walks up from the resolved package entry to the package root (never
 * relying on `<pkg>/package.json` subpath resolution — many `exports` maps
 * forbid it, which broke Windows resolution in Task 04).
 */
export function resolvePackageRoot(
  projectRoot: string,
  packageName: string,
  resolveFrom?: string,
): string | undefined {
  let require: NodeRequire;
  try {
    require = createRequire(join(resolveFrom ?? projectRoot, "package.json"));
  } catch {
    return undefined;
  }
  let entry: string | undefined;
  try {
    entry = require.resolve(packageName);
  } catch {
    return undefined;
  }
  let current = dirname(entry);
  for (;;) {
    if (existsSync(join(current, "package.json"))) {
      const manifest = JSON.parse(readFileSync(join(current, "package.json"), "utf8")) as {
        name?: string;
      };
      if (manifest.name === packageName) {
        return current;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/** Exact installed version of `packageName`, or `undefined` when absent. */
export function resolveInstalledVersion(
  projectRoot: string,
  packageName: string,
): string | undefined {
  const root = resolvePackageRoot(projectRoot, packageName);
  if (root === undefined) {
    return undefined;
  }
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version?: string;
  };
  return manifest.version;
}

/** Exact installed version of `packageName` — throws when absent. */
export function requireInstalledVersion(projectRoot: string, packageName: string): string {
  const version = resolveInstalledVersion(projectRoot, packageName);
  if (version === undefined) {
    throw new OrionError(
      `Cannot reflect options from "${packageName}" — the package is not installed at ${projectRoot}.`,
      { code: "CONFIG_INVALID", details: { packageName, projectRoot } },
    );
  }
  return version;
}

/** Fallback version stamps for snapshot-driven reflection. */
export const TAILWIND_VERSION = "4.3.5";
export const TANSTACK_FORM_FALLBACK_VERSION = "1.33.6";
export const TANSTACK_TABLE_FALLBACK_VERSION = "9.3.1";
export const NEXT_FALLBACK_VERSION = "16.5.3";
