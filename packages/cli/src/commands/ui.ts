import { EXIT_CODES, OrionError } from "@orionstack/core";
import { OrionUiCardBlueprintSchema, OrionUiTableBlueprintSchema } from "@orionstack/core";
import type { OrionUiCardBlueprint, OrionUiTableBlueprint } from "@orionstack/core";
import { compileUiCard, compileUiTable, formatPathsWithOxfmt } from "@orionstack/compiler";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion ui table <name>` / `orion ui card <name>` — standalone styled UI
 * surfaces compiled from validated blueprints, with design tokens merged
 * into `globals.css`.
 */

/** CLI options for `orion ui table|card`. */
export interface UiCommandOptions extends GuardrailFlags {
  readonly actions?: string;
  readonly bulk?: boolean;
  readonly columns?: string;
  readonly csv?: boolean;
  readonly font?: string;
  readonly gradient?: string;
  readonly mediaAspect?: string;
  readonly noPagination?: boolean;
  readonly preset?: string;
  /** Natural-language configuration (AI when keyed, offline otherwise). */
  readonly prompt?: string;
  readonly radius?: string;
  readonly rowActions?: string;
}

const UI_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;
const TABLE_RENDERERS = new Set(["badge", "date", "mono", "status", "text"]);
const CARD_PRESETS = new Set(["apple-editorial", "linear-dark", "vercel-mono"]);
const TABLE_PRESETS = new Set(["admin-bulk-crud", "compact-list", "vercel-mono"]);
const GRADIENTS = new Set(["cool-glass", "none", "warm-glass"]);
const FONTS = new Set(["geist", "inter-tight", "mono"]);
const RADII = new Set(["1", "2xl", "lg", "md", "xl"]);
const CARD_ACTIONS = new Set(["bookmark", "edit", "read-more", "share"]);
const ROW_ACTIONS = new Set(["delete", "edit", "view"]);
const ASPECTS = new Set(["1:1", "16:9", "4:3", "none"]);

function uiName(name: string | undefined, surface: string): string {
  if (name === undefined || name.trim() === "") {
    throw missingFlags(`ui ${surface} requires a name.`, {
      suggestedCommand: `orion ui ${surface} <name> --json`,
    });
  }
  const trimmed = name.trim();
  if (!UI_NAME_PATTERN.test(trimmed)) {
    throw new OrionError(`ui ${surface} name "${trimmed}" must be a lowercase kebab slug.`, {
      code: "CONFIG_INVALID",
      details: { name: trimmed },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
  }
  return trimmed;
}

function enumOption<T extends string>(
  value: string | undefined,
  fallback: T,
  allowed: Set<string>,
  flag: string,
  surface: string,
): T {
  if (value === undefined) {
    return fallback;
  }
  if (!allowed.has(value)) {
    throw new OrionError(`Invalid --${flag} "${value}" for ui ${surface}.`, {
      code: "CONFIG_INVALID",
      details: { allowed: [...allowed].sort(), received: value },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
  }
  return value as T;
}

function csvList(value: string | undefined, allowed: Set<string>, flag: string): string[] {
  if (value === undefined) {
    return [];
  }
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  const unknown = items.filter((item) => !allowed.has(item));
  if (unknown.length > 0) {
    throw new OrionError(`Invalid --${flag} value(s): ${unknown.join(", ")}.`, {
      code: "CONFIG_INVALID",
      details: { allowed: [...allowed].sort(), received: items },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
  }
  return items;
}

/** Humanizes a column key: `amountCents` → `Amount Cents`. */
function labelize(key: string): string {
  return key
    .split("_")
    .flatMap((part) => part.split(/(?=[A-Z])/))
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .trim();
}

interface ParsedColumn {
  readonly key: string;
  readonly label: string;
  readonly renderer?: "badge" | "date" | "mono" | "status" | "text";
}

/** Parses `--columns "id:mono,name:text,status:status"`. */
function parseColumns(spec: string | undefined): ParsedColumn[] {
  if (spec === undefined || spec.trim() === "") {
    return [];
  }
  return spec.split(",").flatMap((rawToken) => {
    const token = rawToken.trim();
    if (token === "") {
      return [];
    }
    const [rawKey, rawRenderer] = token.split(":");
    const key = (rawKey ?? "").trim();
    if (!/^[a-z][a-z0-9_]*$/.test(key)) {
      throw new OrionError(
        `Invalid --columns entry "${token}": keys must be lowercase snake_case.`,
        {
          code: "CONFIG_INVALID",
          details: { token },
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          fixCommand: 'orion ui table <name> --columns "id:mono,name:text,status:status"',
        },
      );
    }
    if (rawRenderer === undefined || rawRenderer.trim() === "") {
      return [{ key, label: labelize(key) }];
    }
    const renderer = rawRenderer.trim();
    if (!TABLE_RENDERERS.has(renderer)) {
      throw new OrionError(`Invalid --columns entry "${token}": unknown renderer "${renderer}".`, {
        code: "CONFIG_INVALID",
        details: { allowed: [...TABLE_RENDERERS].sort(), token },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: 'orion ui table <name> --columns "id:mono,name:text,status:status"',
      });
    }
    return [{ key, label: labelize(key), renderer: renderer as ParsedColumn["renderer"] }];
  });
}

/**
 * Runs `orion ui table|card`. Returns the process exit code.
 */
export async function runUi(
  surface: string,
  name: string | undefined,
  options: UiCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { ctx, io } = command;

  if (surface !== "table" && surface !== "card") {
    throw missingFlags(`Unknown ui surface "${surface}".`, {
      allowed: ["card", "table"],
      suggestedCommand: "orion ui table <name> --json | orion ui card <name> --json",
    });
  }
  const componentName = uiName(name, surface);

  // --prompt path: bounded 2-stage AI configuration (offline heuristic for
  // external agents / keyless runs). The AI result is already Zod-parsed.
  let promptBlueprint: OrionUiCardBlueprint | OrionUiTableBlueprint | undefined;
  let promptMode: "decision-model" | "offline-heuristic" | undefined;
  let promptArchetype: string | undefined;
  if (options.prompt !== undefined && options.prompt.trim() !== "") {
    const { configureUiComponent, resolveDecisionModel } = await import("@orionstack/ai");
    const resolution = (
      command.ctx.isExternalAgent
        ? { source: "none", tier: "offline" }
        : await resolveDecisionModel()
    ) as import("@orionstack/ai").DecisionModelResolution;
    const configured = await configureUiComponent({
      flags: {
        ...(options.actions === undefined
          ? {}
          : { actions: csvList(options.actions, CARD_ACTIONS, "actions") }),
        ...(options.font === undefined ? {} : { font: options.font }),
        ...(options.gradient === undefined ? {} : { gradient: options.gradient }),
        ...(options.mediaAspect === undefined ? {} : { mediaAspect: options.mediaAspect }),
        ...(options.preset === undefined ? {} : { preset: options.preset }),
        ...(options.radius === undefined ? {} : { radius: options.radius }),
        ...(options.csv === undefined ? {} : { csvExport: options.csv }),
        ...(options.bulk === undefined ? {} : { bulkActions: options.bulk }),
        ...(options.columns === undefined ? {} : { columns: parseColumns(options.columns) }),
        ...(options.rowActions === undefined
          ? {}
          : { rowActions: csvList(options.rowActions, ROW_ACTIONS, "row-actions") }),
        ...(options.noPagination === undefined
          ? {}
          : { serverPagination: options.noPagination !== true }),
      },
      name: componentName,
      prompt: options.prompt,
      ...(resolution.tier === "offline" ? {} : { resolution }),
      surface: surface === "card" ? "card" : "table",
    });
    promptBlueprint = configured.blueprint;
    promptMode = configured.mode;
    promptArchetype = configured.archetype;
    io.stderr(
      `◆ --prompt resolved (${configured.mode}): archetype=${configured.archetype} overrides=${configured.overridesApplied}\n`,
    );
  }

  const guardrailOptions = {
    diff: options.diff,
    dryRun: options.dryRun,
    isTTY: ctx.isInteractive,
    machineOwnedUpdate: false,
    overwrite: options.overwrite,
    projectRoot: command.cwd,
    ...(ctx.isInteractive
      ? { promptOverwrite: createPromptOverwrite(await command.prompts.get(), io) }
      : {}),
  };

  let result;
  let commandLabel: string;
  if (promptBlueprint !== undefined) {
    // Blueprint already validated by @orionstack/ai's Zod gate.
    commandLabel = `ui ${surface}`;
    result =
      surface === "card"
        ? await compileUiCard({
            ...guardrailOptions,
            blueprint: promptBlueprint as OrionUiCardBlueprint,
          })
        : await compileUiTable({
            ...guardrailOptions,
            blueprint: promptBlueprint as OrionUiTableBlueprint,
          });
  } else if (surface === "table") {
    const preset = enumOption(options.preset, "vercel-mono", TABLE_PRESETS, "preset", "table");
    const columns = parseColumns(options.columns);
    if (columns.length === 0) {
      throw missingFlags(
        "ui table requires --columns.",
        {
          suggestedCommand: `orion ui table ${componentName} --columns "id:mono,name:text,status:status"`,
        },
        `orion ui table ${componentName} --columns "id:mono,name:text,status:status"`,
      );
    }
    const parsed = OrionUiTableBlueprintSchema.safeParse({
      bulkActions: options.bulk === true,
      columns,
      csvExport: options.csv === true,
      kind: "ui.table",
      name: componentName,
      preset,
      rowActions: csvList(options.rowActions, ROW_ACTIONS, "row-actions"),
      serverPagination: options.noPagination !== true,
    });
    if (!parsed.success) {
      throw new OrionError(`ui.table blueprint validation failed for "${componentName}".`, {
        code: "CONFIG_INVALID",
        details: {
          issues: parsed.error.issues.map((issue) => ({
            message: issue.message,
            path: issue.path.join("."),
          })),
        },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      });
    }
    commandLabel = "ui table";
    result = await compileUiTable({ ...guardrailOptions, blueprint: parsed.data });
  } else {
    const preset = enumOption(options.preset, "vercel-mono", CARD_PRESETS, "preset", "card");
    const gradient = enumOption(options.gradient, "none", GRADIENTS, "gradient", "card");
    const font = enumOption(options.font, "geist", FONTS, "font", "card");
    const radius = enumOption(options.radius, "md", RADII, "radius", "card");
    const mediaAspect = enumOption(options.mediaAspect, "none", ASPECTS, "media-aspect", "card");
    const parsed = OrionUiCardBlueprintSchema.safeParse({
      actions: csvList(options.actions, CARD_ACTIONS, "actions"),
      font,
      gradient,
      kind: "ui.card",
      mediaAspect,
      name: componentName,
      preset,
      radius,
    });
    if (!parsed.success) {
      throw new OrionError(`ui.card blueprint validation failed for "${componentName}".`, {
        code: "CONFIG_INVALID",
        details: {
          issues: parsed.error.issues.map((issue) => ({
            message: issue.message,
            path: issue.path.join("."),
          })),
        },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      });
    }
    commandLabel = "ui card";
    result = await compileUiCard({ ...guardrailOptions, blueprint: parsed.data });
  }

  formatPathsWithOxfmt(command.cwd, [...result.flush.written, ...result.flush.updated]);

  const data = {
    dryRun: result.flush.dryRun,
    files: result.files,
    flush: {
      conflicts: result.flush.conflicts.map((conflict) => conflict.path),
      merged: result.flush.merged,
      skipped: result.flush.skipped,
      updated: result.flush.updated,
      written: result.flush.written,
    },
    name: componentName,
    ...(promptMode === undefined
      ? {}
      : { prompt: { archetype: promptArchetype, mode: promptMode } }),
    surface,
    tokens: result.tokens,
  };

  if (isJsonRequested(options)) {
    writeJsonData(io, commandLabel, data);
  }
  const verb = result.flush.dryRun ? "would be written" : "written";
  io.stderr(
    `✔ ${commandLabel} "${componentName}" — ${result.files.length} file(s) ${verb}, ${result.tokens.length} CSS token(s) merged.\n`,
  );
  return EXIT_CODES.OK;
}
