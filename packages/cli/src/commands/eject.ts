import { EXIT_CODES } from "@orionstack/core";
import { formatPathsWithOxfmt, runEject } from "@orionstack/compiler";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion eject` — inlines the `@orionstack/next` helpers into
 * `src/lib/orion/*`, rewrites every project import to `@/lib/orion/*`, and
 * cleans `package.json`. Irreversible in spirit — hence a hard
 * confirmation gate (TTY confirm / `--yes`) before any bytes change.
 */

/** CLI options for `orion eject`. */
export interface EjectCommandOptions extends GuardrailFlags {
  readonly yes?: boolean;
}

/** Injectable confirmation for deterministic tests. */
export interface EjectDeps {
  /** Returns true to proceed; `null`/false = aborted. Defaults to clack. */
  readonly confirm?: () => Promise<boolean | null>;
}

/** Human warning shown before the confirmation gate. */
const EJECT_WARNING = [
  "Eject inlines Orion runtime helpers into your project:",
  "  1. Copies @orionstack/next sources into src/lib/orion/",
  "  2. Rewrites all @orionstack/next imports to @/lib/orion/*",
  "  3. Removes @orionstack/* from package.json dependencies",
  "This cannot be undone by Orion — commit your work first.",
].join("\n");

/**
 * Runs `orion eject`. Exit 2 when unconfirmed non-interactively (never
 * hangs), exit 3 when the user cancels, 0 on success.
 */
export async function runEjectCommand(
  options: EjectCommandOptions,
  command: CommandContext,
  deps: EjectDeps = {},
): Promise<number> {
  const { ctx, io } = command;
  const interactive = ctx.isInteractive;

  if (!options.yes) {
    if (!interactive) {
      throw missingFlags(
        "eject requires explicit confirmation: pass --yes (non-interactive).",
        { suggestedCommand: "orion eject --yes --json", warning: EJECT_WARNING },
        "orion eject --yes",
      );
    }
    const confirmed = deps.confirm
      ? await deps.confirm()
      : await (
          await command.prompts.get()
        ).confirm(`${EJECT_WARNING}\n\nProceed with eject?`, false);
    if (!confirmed) {
      io.stderr("✗ Eject aborted — nothing was written.\n");
      return EXIT_CODES.ABORTED_CONFIRMATION;
    }
  }

  io.stderr("◆ Ejecting: inlining helpers, rewriting imports, cleaning package.json…\n");

  const result = await runEject({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: interactive,
    machineOwnedUpdate: false,
    // The confirmation gate (TTY confirm or --yes) IS the overwrite consent:
    // eject rewrites user-owned files by design.
    overwrite: options.overwrite === true || options.yes === true,
    projectRoot: command.cwd,
    ...(interactive
      ? { promptOverwrite: createPromptOverwrite(await command.prompts.get(), io) }
      : {}),
  });

  formatPathsWithOxfmt(command.cwd, [...result.flush.written, ...result.flush.updated]);

  const data = {
    dryRun: result.flush.dryRun,
    flush: {
      conflicts: result.flush.conflicts.map((conflict) => conflict.path),
      merged: result.flush.merged,
      skipped: result.flush.skipped,
      updated: result.flush.updated,
      written: result.flush.written,
    },
    rewrittenImports: result.rewrittenImports,
  };

  if (isJsonRequested(options)) {
    writeJsonData(io, "eject", data);
  }
  const verb = result.flush.dryRun ? "would change" : "changed";
  io.stderr(
    `✔ Eject ${result.flush.dryRun ? "preview" : "complete"} — ${result.rewrittenImports} import(s) ${verb}, ${result.flush.written.length} helper file(s) written.\n`,
  );
  if (!result.flush.dryRun) {
    io.stderr("  next: pnpm install && pnpm typecheck && pnpm build\n");
  }
  return EXIT_CODES.OK;
}
