import {
  EXIT_CODES,
  ORION_PLUGIN_WARN_THRESHOLD,
  OrionError,
  checkBlockedPackageName,
} from "@orionstack/core";

/**
 * Compatibility rules enforced BEFORE any file is written: squat-blocked
 * dependency names are hard errors, unknown db/deploy/framework matrices are
 * hard errors, and plugin-count weight is surfaced as an explicit warning.
 */

/** Dependency map shape accepted by {@link validateCompatibility}. */
export interface CompatibilityDependencyMap {
  readonly [packageName: string]: string;
}

/** Config + dependency surface validated by {@link validateCompatibility}. */
export interface CompatibilityInput {
  readonly db: string;
  readonly deploy: string;
  readonly dependencies?: CompatibilityDependencyMap;
  readonly devDependencies?: CompatibilityDependencyMap;
  readonly framework?: string;
  readonly plugins?: readonly { readonly id: string }[];
}

/** Non-fatal findings from {@link validateCompatibility}. */
export interface CompatibilityReport {
  readonly warnings: readonly string[];
}

const SUPPORTED_DBS = new Set(["libsql", "postgres"]);
const SUPPORTED_DEPLOYS = new Set(["vercel", "docker"]);
const SUPPORTED_FRAMEWORKS = new Set(["next", "tanstack-start"]);

/**
 * Validates an Orion config + dependency surface.
 *
 * Throws (never writes):
 * - `DEPENDENCY_SQUAT_BLOCKED` when any dependency name matches Orion's
 *   squat blocklist (aggregated over every offending package).
 * - `CONFIG_INVALID` for unknown `db`, `deploy`, or `framework` values.
 *
 * Warnings (non-fatal, surfaced to the CLI):
 * - more than {@link ORION_PLUGIN_WARN_THRESHOLD} declared plugins.
 */
export function validateCompatibility(input: CompatibilityInput): CompatibilityReport {
  const warnings: string[] = [];
  const blocked: { package: string; reason: string }[] = [];

  const dependencyMaps: readonly (readonly [string, CompatibilityDependencyMap])[] = [
    ["dependencies", input.dependencies ?? {}],
    ["devDependencies", input.devDependencies ?? {}],
  ];
  for (const [, map] of dependencyMaps) {
    for (const packageName of Object.keys(map)) {
      const verdict = checkBlockedPackageName(packageName);
      if (!verdict.ok) {
        blocked.push({ package: packageName, reason: verdict.error.message });
      }
    }
  }

  if (blocked.length > 0) {
    throw new OrionError(
      `${blocked.length} blocked package(s) detected: ${blocked.map((b) => b.package).join(", ")}.`,
      {
        code: "DEPENDENCY_SQUAT_BLOCKED",
        details: { blocked: blocked.map((b) => b.package) },
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        fixCommand: "Remove the blocked packages; see https://github.com/natinium/orion#security",
      },
    );
  }

  if (!SUPPORTED_DBS.has(input.db)) {
    throw new OrionError(`Unsupported database "${input.db}" (supported: libsql, postgres).`, {
      code: "CONFIG_INVALID",
      details: { db: input.db },
      fixCommand: "Set db to libsql or postgres in orion.config.ts.",
    });
  }

  if (!SUPPORTED_DEPLOYS.has(input.deploy)) {
    throw new OrionError(
      `Unsupported deploy target "${input.deploy}" (supported: vercel, docker).`,
      {
        code: "CONFIG_INVALID",
        details: { deploy: input.deploy },
        fixCommand: "Set deploy to vercel or docker in orion.config.ts.",
      },
    );
  }

  if (input.framework !== undefined && !SUPPORTED_FRAMEWORKS.has(input.framework)) {
    throw new OrionError(
      `Unsupported framework "${input.framework}" (supported: next, tanstack-start).`,
      {
        code: "CONFIG_INVALID",
        details: { framework: input.framework },
        fixCommand: "Set framework to next or tanstack-start in orion.config.ts.",
      },
    );
  }

  const pluginCount = input.plugins?.length ?? 0;
  if (pluginCount > ORION_PLUGIN_WARN_THRESHOLD) {
    warnings.push(
      `${pluginCount} plugins exceed the ${ORION_PLUGIN_WARN_THRESHOLD}-plugin soft threshold; $Infer merge depth and editor responsiveness degrade.`,
    );
  }

  return { warnings };
}
