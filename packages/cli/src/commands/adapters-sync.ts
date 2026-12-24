import { EXIT_CODES } from "@orionstack/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildUnifiedOptionRegistry, OptionRegistrySnapshotSchema } from "@orionstack/adapters";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion adapters sync` — reflects real installed-library options for the
 * current project and writes them to `.orion/options.json` (plus the
 * per-library version stamps), so agents and CI can inspect the exact
 * decision surface without re-running reflection.
 */

/** CLI options for `orion adapters sync`. */
export interface AdaptersSyncCommandOptions {
  readonly json?: boolean;
  /** Live-refresh shadcn preset axes from the installed CLI (default off). */
  readonly online?: boolean;
}

/** Runs `orion adapters sync`. */
export async function runAdaptersSync(
  options: AdaptersSyncCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const snapshot = await buildUnifiedOptionRegistry({
    online: options.online === true,
    projectRoot: command.cwd,
  });
  OptionRegistrySnapshotSchema.parse(snapshot);

  const counts: Record<string, number> = {};
  for (const option of snapshot.options) {
    counts[option.library] = (counts[option.library] ?? 0) + 1;
  }

  const orionDir = join(command.cwd, ".orion");
  const outputPath = join(orionDir, "options.json");
  mkdirSync(orionDir, { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");

  if (isJsonRequested(options)) {
    writeJsonData(io, "adapters sync", {
      counts,
      libraries: snapshot.libraries,
      optionsFile: outputPath,
      total: snapshot.options.length,
    });
    return EXIT_CODES.OK;
  }

  io.stderr(`◆ Reflected ${snapshot.options.length} options (${JSON.stringify(counts)})\n`);
  for (const [library, version] of Object.entries(snapshot.libraries).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    io.stderr(`  ✔ ${library}@${version}\n`);
  }
  io.stderr(`  → .orion/options.json\n`);
  return EXIT_CODES.OK;
}
