import { EXIT_CODES } from "@orionstack/core";
import { formatPathsWithOxfmt, runSync } from "@orionstack/compiler";
import { isJsonRequested } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion sync` — rescans features, regenerates `.orion/generated/*`,
 * repins the MCP lockfile (SHA-256 canonical hashes), diffs the drizzle
 * snapshot, and updates `orion.json`.
 */

/** CLI options for `orion sync`. */
export type SyncCommandOptions = GuardrailFlags;

/**
 * Runs `orion sync`. Machine-owned paths (`.orion/**`, `orion.json`) update
 * in place; user-owned conflicts keep the full guardrail semantics.
 */
export async function runSyncCommand(
  options: SyncCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { ctx, io } = command;

  io.stderr("◆ Syncing generated registries, lockfile, and manifest…\n");

  const result = await runSync({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: ctx.isInteractive,
    machineOwnedUpdate: true,
    overwrite: options.overwrite,
    projectRoot: command.cwd,
    ...(ctx.isInteractive
      ? { promptOverwrite: createPromptOverwrite(await command.prompts.get(), io) }
      : {}),
  });

  formatPathsWithOxfmt(command.cwd, [...result.flush.written, ...result.flush.updated]);

  const data = {
    dryRun: result.flush.dryRun,
    features: result.features,
    flush: {
      conflicts: result.flush.conflicts.map((conflict) => conflict.path),
      merged: result.flush.merged,
      skipped: result.flush.skipped,
      updated: result.flush.updated,
      written: result.flush.written,
    },
    tools: result.tools,
    unsafeChanges: result.unsafeChanges,
    warnings: result.warnings,
  };

  for (const change of result.unsafeChanges) {
    io.stderr(`⚠ Unsafe schema change (${change.kind}): ${change.detail}\n`);
  }
  for (const warning of result.warnings) {
    io.stderr(`⚠ ${warning}\n`);
  }

  if (isJsonRequested(options)) {
    writeJsonData(io, "sync", data);
  }
  io.stderr(
    `✔ Sync complete — ${result.features.length} feature(s), ${result.tools.length} MCP tool(s) pinned.\n`,
  );
  return EXIT_CODES.OK;
}
