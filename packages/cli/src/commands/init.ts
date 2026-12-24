import { EXIT_CODES } from "@orionstack/core";
import { spawnSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { compileInit, formatPathsWithOxfmt } from "@orionstack/compiler";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion init [name]` — scaffolds the clean-room `templates/base` canvas:
 * standard Next.js + Tailwind v4 + shadcn with ZERO `@orionstack/*` runtime
 * dependencies. Interactive humans get clack prompts on stderr; agents and
 * CI get strict fail-fast validation (exit 2, never a hanging stdin read).
 */

/** CLI options for `orion init`. */
export interface InitCommandOptions extends GuardrailFlags {
  readonly name?: string;
  readonly noInstall?: boolean;
  readonly yes?: boolean;
}

/** Outcome of the dependency-install step. */
interface InstallOutcome {
  readonly ok: boolean;
  readonly output: string;
}

/** Injectable behaviors for deterministic tests. */
export interface InitDeps {
  /** Dependency installer; defaults to `pnpm install` in the new project. */
  readonly install?: (projectRoot: string) => InstallOutcome;
}

/** Installs dependencies with pnpm, piping all output to stderr. */
function defaultInstall(projectRoot: string): InstallOutcome {
  const result = spawnSync("pnpm", ["install"], {
    cwd: projectRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output };
}

/**
 * Runs `orion init`. Returns the process exit code.
 */
export async function runInit(
  options: InitCommandOptions,
  command: CommandContext,
  deps: InitDeps = {},
): Promise<number> {
  const { ctx, io } = command;
  const interactive = ctx.isInteractive;
  let name = options.name;

  if (interactive && name === undefined) {
    const prompts = await command.prompts.get();
    const asked = await prompts.text("Project name (also the npm package name)", "my-app");
    if (asked === null) {
      io.stderr("✗ Init aborted.\n");
      return EXIT_CODES.ABORTED_CONFIRMATION;
    }
    name = asked.trim();
  }

  if (name === undefined || name.trim() === "") {
    throw missingFlags(
      "init requires a project name when running non-interactively.",
      { suggestedCommand: "orion init my-app --yes --json" },
      "orion init my-app --yes --json",
    );
  }
  const projectName = name.trim().toLowerCase().replaceAll(/\s+/g, "-");
  const projectRoot = resolve(command.cwd, projectName);

  io.stderr(`◆ Scaffolding "${projectName}" from the clean base canvas…\n`);

  const result = await compileInit({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: interactive,
    machineOwnedUpdate: false,
    overwrite: options.overwrite,
    projectRoot,
    projectName,
    ...(interactive
      ? {
          promptOverwrite: createPromptOverwrite(await command.prompts.get(), io),
        }
      : {}),
  });

  // Parent-workspace isolation notice (Task 08 D3.2) — stderr, never stdout
  // (stdout stays reserved for --json data).
  if (result.parentWorkspace !== undefined) {
    io.stderr(
      `⚠ target sits inside the pnpm workspace at ${result.parentWorkspace} — an isolated pnpm-workspace.yaml (packages: []) was written so installs stay local to the app.\n`,
    );
  }

  // Best-effort post-format with the project's own oxfmt binary.
  formatPathsWithOxfmt(projectRoot, [...result.flush.written, ...result.flush.updated]);

  const installOutcome =
    options.noInstall === true ||
    options.dryRun === true ||
    options.diff === true ||
    result.flush.written.length === 0
      ? null
      : (deps.install ?? defaultInstall)(projectRoot);
  if (installOutcome !== null && !installOutcome.ok) {
    const { OrionError } = await import("@orionstack/core");
    throw new OrionError(`pnpm install failed in ${basename(projectRoot)}.`, {
      code: "INTERNAL_ERROR",
      details: { output: installOutcome.output.slice(-4000), projectRoot },
      fixCommand: `cd ${projectName} && pnpm install`,
    });
  }

  const data = {
    dryRun: result.flush.dryRun,
    files: {
      conflicts: result.flush.conflicts.map((conflict) => conflict.path),
      merged: result.flush.merged,
      skipped: result.flush.skipped,
      updated: result.flush.updated,
      written: result.flush.written,
    },
    install: installOutcome === null ? ("skipped" as const) : ("ran" as const),
    ...(result.parentWorkspace === undefined ? {} : { parentWorkspace: result.parentWorkspace }),
    path: projectRoot,
    projectName,
  };

  if (isJsonRequested(options)) {
    writeJsonData(io, "init", data);
    io.stderr(`✔ ${projectName} ready — ${data.files.written.length} file(s) written.\n`);
    return EXIT_CODES.OK;
  }

  const summary = result.flush.dryRun
    ? `Dry run complete — ${data.files.written.length} file(s) would be created.`
    : `✔ ${projectName} ready — ${data.files.written.length} file(s) written.`;
  io.stderr(`${summary}\n`);
  io.stderr(`  next:   cd ${projectName} && pnpm dev\n`);
  return EXIT_CODES.OK;
}
