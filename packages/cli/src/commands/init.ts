import { EXIT_CODES } from "@orionstack/core";
import { basename, resolve } from "node:path";
import { compileInit, formatPathsWithOxfmt, type CreateNextAppRunner } from "@orionstack/compiler";
import {
  buildScaffoldQuestionMap,
  createOrionGoogleRegistry,
  DEFAULT_SCAFFOLD_DECISIONS,
  guardedDecide,
  resolveGoogleApiKey,
  scaffoldDecisionsFromAnswers,
  type ScaffoldDecisions,
} from "@orionstack/ai";
import { runPackageManager, runPathTool } from "@orionstack/exec";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion init [name]` — scaffolds a project from the OFFICIAL
 * `create-next-app@16.5.3` CLI (pinned dependency, never hand-authored) and
 * layers the minimal Orion overlay. The decision model fills in the
 * decidable create-next-app flags whenever a provider key is configured;
 * unkeyed runs fall back to the documented defaults with visible
 * `source: "defaults"` provenance. Interactive humans get clack prompts on
 * stderr; agents and CI get strict fail-fast validation (exit 2, never a
 * hanging stdin read).
 */

/** CLI options for `orion init`. */
export interface InitCommandOptions extends GuardrailFlags {
  readonly name?: string;
  /** After a successful scaffold: boot the dev server detached + open the browser (CI-safe). */
  readonly open?: boolean;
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
  /** Installer; defaults to the decided package manager's install. */
  readonly install?: (projectRoot: string, packageManager: string) => InstallOutcome;
  /** Scaffold runner override (tests replace the official spawn). */
  readonly runScaffold?: CreateNextAppRunner;
}

/** Installs dependencies with the decided package manager (cross-OS). */
function defaultInstall(projectRoot: string, packageManager: string): InstallOutcome {
  const result = runPackageManager(projectRoot, packageManager as "npm", ["install"], {
    timeoutMs: 300_000,
  });
  const output = `${result.stdout}\n${result.stderr}`.trim();
  return { ok: result.status === 0, output };
}

/** Resolves the scaffold decisions: real decide call when keyed, else defaults. */
async function resolveScaffoldDecisions(
  projectName: string,
  io: CommandContext["io"],
): Promise<ScaffoldDecisions> {
  const resolution = await resolveGoogleApiKey({});
  if (resolution === null) {
    io.stderr(
      '▲ No decision-provider key configured — using the documented default scaffold flags. Run `orion key "<KEY>"` to let gemini-decision-2 decide them.\n',
    );
    return DEFAULT_SCAFFOLD_DECISIONS;
  }
  const registry = createOrionGoogleRegistry({ apiKey: resolution.key });
  const decide = await guardedDecide({
    model: registry.decisionModel,
    modelId: registry.decisionModelId,
    state: { purpose: "scaffold", projectName },
    questions: buildScaffoldQuestionMap(),
  });
  const decisions = scaffoldDecisionsFromAnswers(decide.result.answers);
  io.stderr(
    `◆ scaffold flags decided by ${registry.decisionModelId} — package manager: ${decisions.packageManager}, react compiler: ${decisions.reactCompiler}, git: ${decisions.git}\n`,
  );
  return decisions;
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

  // `orion init .` (or omitted name with --yes) scaffolds INTO the current
  // directory; the project name derives from the directory basename —
  // sanitized to a manifest-safe npm name (Task 10D STEP 5).
  const scaffoldIntoCwd =
    name === "." || (name === undefined && options.yes === true && !interactive);
  if (!scaffoldIntoCwd && (name === undefined || name.trim() === "")) {
    throw missingFlags(
      "init requires a project name when running non-interactively.",
      { suggestedCommand: "orion init my-app --yes --json" },
      "orion init my-app --yes --json",
    );
  }

  let projectName: string;
  let projectRoot: string;
  if (scaffoldIntoCwd) {
    const derived = sanitizeProjectName(basename(resolve(command.cwd)));
    if (derived === null) {
      throw missingFlags(
        `Cannot derive a project name from the current directory "${basename(resolve(command.cwd))}" — pass an explicit name.`,
        { suggestedCommand: "orion init my-app --yes --json" },
        "orion init my-app --yes --json",
      );
    }
    projectName = derived;
    projectRoot = resolve(command.cwd);
  } else {
    projectName = (name as string).trim().toLowerCase().replaceAll(/\s+/g, "-");
    projectRoot = resolve(command.cwd, projectName);
  }

  io.stderr(
    scaffoldIntoCwd
      ? `◆ Scaffolding into the current directory with the OFFICIAL create-next-app (decision-model flags when keyed)…\n`
      : `◆ Scaffolding "${projectName}" from the OFFICIAL create-next-app (decision-model flags when keyed)…\n`,
  );

  const scaffold = await resolveScaffoldDecisions(projectName, io);

  const result = await compileInit({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: interactive,
    machineOwnedUpdate: false,
    overwrite: options.overwrite,
    projectRoot,
    projectName,
    scaffold,
    ...(deps.runScaffold === undefined ? {} : { runScaffold: deps.runScaffold }),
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
  const format = formatPathsWithOxfmt(projectRoot, [
    ...result.flush.written,
    ...result.flush.updated,
  ]);
  if (!format.ok) {
    io.stderr(`⚠ oxfmt could not format the scaffold: ${format.output.slice(-400)}\n`);
  }

  const installOutcome =
    options.noInstall === true ||
    options.dryRun === true ||
    options.diff === true ||
    result.flush.written.length === 0
      ? null
      : (deps.install ?? defaultInstall)(projectRoot, scaffold.packageManager);
  if (installOutcome !== null && !installOutcome.ok) {
    const { OrionError } = await import("@orionstack/core");
    throw new OrionError(`${scaffold.packageManager} install failed in ${basename(projectRoot)}.`, {
      code: "INTERNAL_ERROR",
      details: { output: installOutcome.output.slice(-4000), projectRoot },
      fixCommand: `cd ${scaffoldIntoCwd ? "." : projectName} && ${scaffold.packageManager} install`,
    });
  }

  // Best-effort git init + initial commit when the decision model (or the
  // defaults) decided so — the official CLI ran with --disable-git because
  // its git init would happen in the discarded temp dir.
  if (scaffold.git && !options.dryRun && !options.diff && result.flush.written.length > 0) {
    runGitInit(projectRoot, io);
  }

  // Task 10E STEP 5: `orion init ... --open` boots the dev server DETACHED
  // and opens the active browser right after the scaffold — edits made by
  // every subsequent `orion build` paint live via HMR. CI stays clean
  // (startDetachedDevServer/openInBrowser skip under CI=true), and failures
  // never fail the init itself (best-effort DX sugar).
  let devServer:
    | { logPath: string; opened: boolean; pid: number | undefined; url: string }
    | undefined;
  if (
    options.open === true &&
    !options.dryRun &&
    !options.diff &&
    result.flush.written.length > 0
  ) {
    try {
      const { startDetachedDevServer } = await import("@orionstack/harness");
      const start = await startDetachedDevServer({ projectRoot, open: true });
      devServer = {
        logPath: start.logPath,
        opened: start.opened,
        pid: start.pid,
        url: start.url,
      };
      io.stderr(
        `◆ dev server live at ${start.url} (pid ${start.pid ?? "?"}) — every orion build paints live via HMR.\n`,
      );
    } catch (error) {
      io.stderr(
        `⚠ dev server auto-start skipped: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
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
    ...(devServer === undefined ? {} : { devServer }),
    ...(result.parentWorkspace === undefined ? {} : { parentWorkspace: result.parentWorkspace }),
    path: projectRoot,
    projectName,
    scaffold: {
      createNextAppVersion: result.scaffold.version,
      flags: result.scaffold.flags,
      packageManager: result.scaffold.packageManager,
      ran: result.scaffold.ran,
      // Task 11A: the recipe chain executed (id@target per run).
      recipes: result.scaffold.recipes,
      source: result.scaffold.source,
    },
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
  io.stderr(
    scaffoldIntoCwd
      ? `  next:   orion build "<prompt>" --json\n`
      : `  next:   cd ${projectName} && pnpm dev\n`,
  );
  return EXIT_CODES.OK;
}

/** Sanitizes a directory basename into an npm-safe project name. */
function sanitizeProjectName(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned === "" || !/^[a-z0-9]/.test(cleaned)) {
    return null;
  }
  return cleaned.slice(0, 63);
}

/** Best-effort `git init` + initial commit (never fails the init). */
function runGitInit(gitCwd: string, io: CommandContext["io"]): void {
  try {
    for (const args of [["init"], ["add", "-A"], ["commit", "-m", "Initial commit (orion init)"]]) {
      const result = runPathTool("git", args, { timeoutMs: 30_000, cwd: gitCwd });
      if (result.status !== 0) {
        return;
      }
    }
    io.stderr("◆ git repository initialized with an initial commit.\n");
  } catch {
    // Git unavailable or failed — version control stays with the user.
  }
}
