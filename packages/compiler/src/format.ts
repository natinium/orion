import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Post-format pass for every Orion-generated or updated file.
 *
 * Runs the project's own `oxfmt` binary (resolved from
 * `<projectRoot>/node_modules/.bin/oxfmt`) over the changed paths. Formatting
 * is strictly best-effort: when the binary is missing (fresh project without
 * devDependencies installed) or exits non-zero, generation still succeeds —
 * generated code is emitted pre-formatted, oxfmt only polishes.
 */

/**
 * Formats `filePaths` inside `projectRoot` with the project's oxfmt binary.
 * Missing binary → silent no-op; spawn errors are swallowed.
 */
export function formatPathsWithOxfmt(projectRoot: string, filePaths: readonly string[]): void {
  if (filePaths.length === 0) {
    return;
  }
  const bin = `${projectRoot}/node_modules/.bin/oxfmt`;
  if (!existsSync(bin)) {
    return;
  }
  try {
    spawnSync(bin, ["--write", ...filePaths], { cwd: projectRoot, stdio: "ignore" });
  } catch {
    // Formatting is cosmetic; never fail generation because of it.
  }
}
