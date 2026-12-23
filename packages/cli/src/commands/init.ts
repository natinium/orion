import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  PRESET_DBS,
  PRESET_DEPLOYS,
  PRESET_FONTS,
  PRESET_RADII,
  PRESET_STYLES,
  PRESET_THEMES,
  decodePreset,
} from "@orionstack/registry";
import type {
  PresetDb,
  PresetDeploy,
  PresetFont,
  PresetRadius,
  PresetSelection,
  PresetStyle,
  PresetTheme,
} from "@orionstack/registry";
import { spawnSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { compileInit, formatPathsWithOxfmt } from "@orionstack/compiler";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";
import type { InteractivePrompts } from "../prompts";

/**
 * `orion init [name]` — scaffolds a complete Orion application from the
 * next-web reference template. Interactive humans get clack prompts on
 * stderr; agents and CI get strict fail-fast validation (exit 2, never a
 * hanging stdin read).
 */

/** CLI options for `orion init`. */
export interface InitCommandOptions extends GuardrailFlags {
  readonly db?: string;
  readonly deploy?: string;
  readonly name?: string;
  readonly noInstall?: boolean;
  readonly preset?: string;
  /** Natural-language prefill (DecisionModelV4 when keyed, else offline). */
  readonly prompt?: string;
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
  /** Prompt surface override (defaults to clack on stderr). */
  readonly prompts?: InteractivePrompts;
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

function invalidValue(message: string, details: Record<string, unknown>): OrionError {
  return missingFlags(message, details);
}

/** Resolves db/deploy from preset + flags, strictly validating values. */
function resolveDbDeploy(options: InitCommandOptions): {
  db: PresetDb | undefined;
  deploy: PresetDeploy | undefined;
  presetSelection: PresetSelection | undefined;
} {
  let presetSelection: PresetSelection | undefined;
  if (options.preset !== undefined) {
    try {
      presetSelection = decodePreset(options.preset);
    } catch (cause) {
      throw new OrionError(
        cause instanceof Error ? `Invalid --preset: ${cause.message}` : "Invalid --preset value.",
        {
          cause,
          code: "CONFIG_INVALID",
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          fixCommand: "orion init my-app --db libsql --deploy vercel --yes --json",
        },
      );
    }
  }

  let db: PresetDb | undefined;
  if (options.db !== undefined) {
    if (!(PRESET_DBS as readonly string[]).includes(options.db)) {
      throw invalidValue(`Invalid --db "${options.db}".`, {
        allowed: PRESET_DBS,
        received: options.db,
      });
    }
    db = options.db as PresetDb;
  }
  let deploy: PresetDeploy | undefined;
  if (options.deploy !== undefined) {
    if (!(PRESET_DEPLOYS as readonly string[]).includes(options.deploy)) {
      throw invalidValue(`Invalid --deploy "${options.deploy}".`, {
        allowed: PRESET_DEPLOYS,
        received: options.deploy,
      });
    }
    deploy = options.deploy as PresetDeploy;
  }
  if (presetSelection !== undefined) {
    // Explicit flags win over the packed preset; the preset supplies defaults.
    return {
      db: db ?? presetSelection.db,
      deploy: deploy ?? presetSelection.deploy,
      presetSelection,
    };
  }
  return { db, deploy, presetSelection: undefined };
}

const STYLE_OPTIONS = PRESET_STYLES.map((value) => ({ label: `Style: ${value}`, value }));
const THEME_OPTIONS = PRESET_THEMES.map((value) => ({ label: `Theme: ${value}`, value }));
const FONT_OPTIONS = PRESET_FONTS.map((value) => ({ label: `Font: ${value}`, value }));
const RADIUS_OPTIONS = PRESET_RADII.map((value) => ({ label: `Radius: ${value}`, value }));

/**
 * Runs `orion init`. Returns the process exit code.
 */
export async function runInit(
  options: InitCommandOptions,
  command: CommandContext,
  deps: InitDeps = {},
): Promise<number> {
  const { ctx, io, prompts } = command;
  const interactive = ctx.isInteractive;
  const getPrompts = async (): Promise<InteractivePrompts> => deps.prompts ?? prompts.get();

  // --prompt prefill: external agents get the deterministic offline
  // heuristic (no model wake-up); humans get the resolved DecisionModelV4
  // when a key exists. Explicit flags ALWAYS win (pruner enforces this).
  if (options.prompt !== undefined && options.prompt.trim() !== "") {
    const { pruneInitQuestions, resolveDecisionModel } = await import("@orionstack/ai");
    const resolution = (
      ctx.isExternalAgent ? { source: "none", tier: "offline" } : await resolveDecisionModel()
    ) as import("@orionstack/ai").DecisionModelResolution;
    const pruned = await pruneInitQuestions({
      flags: { db: options.db, deploy: options.deploy, name: options.name },
      prompt: options.prompt,
      ...(resolution.tier === "offline" ? {} : { resolution }),
    });
    io.stderr(
      `◆ --prompt resolved (${pruned.mode}): db=${pruned.db ?? "prompt-unspecified"} deploy=${pruned.deploy ?? "prompt-unspecified"} name=${pruned.suggestedName ?? "unspecified"}\n`,
    );
    if (options.db === undefined && pruned.db !== undefined) {
      options = { ...options, db: pruned.db };
    }
    if (options.deploy === undefined && pruned.deploy !== undefined) {
      options = { ...options, deploy: pruned.deploy };
    }
    if (options.name === undefined && pruned.suggestedName !== undefined) {
      options = { ...options, name: pruned.suggestedName };
    }
  }

  const { db, deploy, presetSelection } = resolveDbDeploy(options);
  let name = options.name;

  if (interactive) {
    const p = await getPrompts();
    if (name === undefined || name.trim() === "") {
      const asked = await p.text("Project name (also the npm package name)", "my-app");
      if (asked === null) {
        io.stderr("✗ Init aborted.\n");
        return EXIT_CODES.ABORTED_CONFIRMATION;
      }
      name = asked.trim();
    }
  }

  if (name === undefined || name.trim() === "") {
    throw missingFlags(
      "init requires a project name when running non-interactively.",
      { suggestedCommand: "orion init my-app --db libsql --deploy vercel --yes --json" },
      "orion init my-app --db libsql --deploy vercel --yes --json",
    );
  }
  const projectName = name.trim();

  let style: PresetStyle = "nova";
  let theme: PresetTheme = "neutral";
  let font: PresetFont = "geist";
  let radius: PresetRadius = "md";

  if (presetSelection !== undefined) {
    style = presetSelection.style;
    theme = presetSelection.theme;
    font = presetSelection.font;
    radius = presetSelection.radius;
  }

  if (interactive) {
    const p = await getPrompts();
    const dbAnswer =
      db ??
      (await p.select<PresetDb>(
        "Database",
        PRESET_DBS.map((value) => ({ label: `Database: ${value}`, value })),
        "libsql",
      ));
    if (dbAnswer === null) {
      io.stderr("✗ Init aborted.\n");
      return EXIT_CODES.ABORTED_CONFIRMATION;
    }
    const deployAnswer =
      deploy ??
      (await p.select<PresetDeploy>(
        "Deploy target",
        PRESET_DEPLOYS.map((value) => ({ label: `Deploy: ${value}`, value })),
        "vercel",
      ));
    if (deployAnswer === null) {
      io.stderr("✗ Init aborted.\n");
      return EXIT_CODES.ABORTED_CONFIRMATION;
    }
    const styleAnswer = await p.select<PresetStyle>("Preset style", STYLE_OPTIONS, style);
    const themeAnswer = await p.select<PresetTheme>("Preset theme", THEME_OPTIONS, theme);
    const fontAnswer = await p.select<PresetFont>("Preset font", FONT_OPTIONS, font);
    const radiusAnswer = await p.select<PresetRadius>("Preset radius", RADIUS_OPTIONS, radius);
    if (
      styleAnswer === null ||
      themeAnswer === null ||
      fontAnswer === null ||
      radiusAnswer === null
    ) {
      io.stderr("✗ Init aborted.\n");
      return EXIT_CODES.ABORTED_CONFIRMATION;
    }
    return finishInit(
      { ...options, name: projectName },
      command,
      deps,
      {
        db: dbAnswer,
        deploy: deployAnswer,
        font: fontAnswer,
        radius: radiusAnswer,
        style: styleAnswer,
        theme: themeAnswer,
      },
      projectName,
    );
  }

  // Non-interactive: fail fast instead of hanging on stdin.
  if (db === undefined || deploy === undefined) {
    throw missingFlags(
      "init requires --db and --deploy (or --preset) when running non-interactively.",
      {
        missing: [
          db === undefined ? "--db" : null,
          deploy === undefined ? "--deploy" : null,
        ].filter((value): value is string => value !== null),
        suggestedCommand: `orion init ${projectName} --db libsql --deploy vercel --yes --json`,
      },
      "orion init my-app --db libsql --deploy vercel --yes --json",
    );
  }

  return finishInit(
    { ...options, name: projectName },
    command,
    deps,
    { db, deploy, font, radius, style, theme },
    projectName,
  );
}

/** Shared tail: compile → flush → optional install → report. */
async function finishInit(
  options: InitCommandOptions,
  command: CommandContext,
  deps: InitDeps,
  preset: PresetSelection,
  projectName: string,
): Promise<number> {
  const { ctx, io } = command;
  const interactive = ctx.isInteractive;
  const projectRoot = resolve(command.cwd, projectName);

  io.stderr(`◆ Scaffolding "${projectName}" (${preset.db} · ${preset.deploy})…\n`);

  const result = await compileInit({
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: interactive,
    machineOwnedUpdate: false,
    overwrite: options.overwrite,
    preset,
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
    preset: result.preset,
    projectName,
    selection: preset,
    secret: result.secret,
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
  io.stderr(`  preset: ${result.preset}\n  next:   cd ${projectName} && pnpm dev\n`);
  return EXIT_CODES.OK;
}
