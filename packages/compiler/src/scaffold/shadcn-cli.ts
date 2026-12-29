import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { resolvePackageRoot } from "@orionstack/exec";

/**
 * OFFICIAL `shadcn` CLI driver (Task 11A STEP 3/4).
 *
 * Empirically verified against shadcn@4.24.1 on a real create-next-app
 * 16.5.3 project:
 * - `init --preset <style> --base <base> --template next --yes
 *   --no-monorepo --cwd <dir>` — `--preset` accepts STYLE NAMES ONLY
 *   (nova|vega|maia|lyra|mira|luma|sera|rhea); the component base is the
 *   separate `-b/--base` flag (radix|base|aria|ui-sdk). The CLI writes
 *   components.json (style "<base>-<style>"), src/lib/utils.ts, a starter
 *   button, updates globals.css with the OKLCH theme + `tw-animate-css` +
 *   `shadcn/tailwind.css` imports, and installs its dependencies through the
 *   project's package manager (the `packageManager` field is honored).
 * - `add <components...> --yes [--overwrite] --cwd <dir>` installs real
 *   upstream component sources into src/components/ui/.
 *
 * The CLI is resolved as a real dependency of this package via
 * `createRequire` and executed with `process.execPath` (`shell: false`) —
 * the same audited spawn policy as the official create-next-app driver.
 */

/** Pinned official shadcn CLI release (matches the pipeline's component set). */
export const OFFICIAL_SHADCN_VERSION = "4.24.1";

/** npm package name of the official shadcn CLI. */
const SHADCN_PACKAGE = "shadcn";

/** Style names accepted by `shadcn init --preset` (empirically verified). */
export const SHADCN_PRESET_STYLES: readonly string[] = [
  "nova",
  "vega",
  "maia",
  "lyra",
  "mira",
  "luma",
  "sera",
  "rhea",
];

/** Component bases accepted by `shadcn init --base` (empirically verified). */
export const SHADCN_BASES: readonly string[] = ["radix", "base", "aria", "ui-sdk"];

/** Resolves the pinned official `shadcn` JS entry from THIS package. */
export function resolveShadcnBin(): string {
  // Task 11C-Fix STEP 2: shadcn@4.24.1's exports map does NOT expose
  // `./package.json` — resolve the ENTRY and walk up to the package root,
  // then read package.json from DISK (fs reads bypass exports maps).
  let pkgJsonPath: string;
  try {
    const pkgRoot = resolvePackageRoot(fileURLToPath(import.meta.url), SHADCN_PACKAGE);
    pkgJsonPath = join(pkgRoot, "package.json");
  } catch (error) {
    throw new OrionError(
      `The official ${SHADCN_PACKAGE}@${OFFICIAL_SHADCN_VERSION} package is not installed next to @orionstack/compiler.`,
      {
        code: "CONFIG_INVALID",
        details: { cause: error instanceof Error ? error.message : String(error) },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
        fixCommand: "pnpm install (installs the pinned shadcn dependency)",
      },
    );
  }
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    version?: string;
    bin?: string | Record<string, string>;
  };
  if (manifest.version !== OFFICIAL_SHADCN_VERSION) {
    throw new OrionError(
      `shadcn version drift: pinned ${OFFICIAL_SHADCN_VERSION}, found ${manifest.version ?? "unknown"}.`,
      {
        code: "CONFIG_INVALID",
        details: { found: manifest.version, pinned: OFFICIAL_SHADCN_VERSION },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      },
    );
  }
  const binField = manifest.bin;
  const relBin =
    typeof binField === "string"
      ? binField
      : (binField?.[SHADCN_PACKAGE] ?? Object.values(binField ?? {})[0]);
  if (relBin === undefined) {
    throw new OrionError(
      "shadcn package.json carries no bin entry — cannot drive the official CLI.",
      { code: "CONFIG_INVALID", exitCode: EXIT_CODES.RUNTIME_ERROR },
    );
  }
  const absolute = resolve(dirname(pkgJsonPath), relBin);
  if (!existsSync(absolute)) {
    throw new OrionError(`shadcn bin entry missing on disk: ${absolute}`, {
      code: "CONFIG_INVALID",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
    });
  }
  return absolute;
}
