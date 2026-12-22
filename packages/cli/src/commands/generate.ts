import { EXIT_CODES, OrionError } from "@orionstack/core";
import { OrionFeatureCrudBlueprintSchema } from "@orionstack/core";
import { compileFeature, formatPathsWithOxfmt } from "@orionstack/compiler";
import { isJsonRequested, missingFlags } from "../command-context";
import type { CommandContext, GuardrailFlags } from "../command-context";
import { writeJsonData } from "../io";
import { parseFields } from "../internal/fields";
import { createPromptOverwrite } from "../prompts";

/**
 * `orion g feature <name>` — generates the full CRUD vertical slice
 * (schema → DAL → service → oRPC router → MCP tools → form → table → page)
 * and refreshes the generated registries + MCP lockfile via sync.
 */

/** CLI options for `orion g feature`. */
export interface GenerateCommandOptions extends GuardrailFlags {
  readonly fields?: string;
  readonly noForm?: boolean;
  readonly noMcp?: boolean;
  readonly noTable?: boolean;
  readonly roles?: string;
  readonly tenant?: boolean;
}

/** Failure name pattern for `orion g` (kebab slug). */
const FEATURE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * Runs `orion g feature <name>`. Returns the process exit code.
 * Exit 2 on validation errors and non-TTY conflicts; exit 3 on interactive
 * aborts (raised by the guardrail chain as `ABORTED`).
 */
export async function runGenerate(
  name: string | undefined,
  options: GenerateCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { ctx, io } = command;

  if (name === undefined || name.trim() === "") {
    throw missingFlags(
      "g feature requires a feature name.",
      {
        suggestedCommand:
          'orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)"',
      },
      'orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)"',
    );
  }
  const featureName = name.trim();
  if (!FEATURE_NAME_PATTERN.test(featureName)) {
    throw new OrionError(`Feature name "${featureName}" must be a lowercase kebab slug.`, {
      code: "CONFIG_INVALID",
      details: { name: featureName },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
  }

  const fields = parseFields(options.fields);
  const roles = (options.roles ?? "user")
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role !== "");

  const parsed = OrionFeatureCrudBlueprintSchema.safeParse({
    fields,
    kind: "feature.crud",
    name: featureName,
    roles,
    tenantScoped: options.tenant === true,
    withForm: options.noForm !== true,
    withMcp: options.noMcp !== true,
    withTable: options.noTable !== true,
  });
  if (!parsed.success) {
    throw new OrionError(`Blueprint validation failed for feature "${featureName}".`, {
      code: "CONFIG_INVALID",
      details: {
        issues: parsed.error.issues.map((issue) => ({
          message: issue.message,
          path: issue.path.join("."),
        })),
      },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand:
        'orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)"',
    });
  }

  io.stderr(`◆ Generating feature "${featureName}" (${parsed.data.fields.length} field(s))…\n`);

  const result = await compileFeature({
    blueprint: parsed.data,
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
    feature: featureName,
    files: result.files,
    flush: {
      conflicts: result.flush.conflicts.map((conflict) => conflict.path),
      merged: result.flush.merged,
      skipped: result.flush.skipped,
      updated: result.flush.updated,
      written: result.flush.written,
    },
    sync: {
      features: result.sync.features,
      tools: result.sync.tools,
      unsafeChanges: result.sync.unsafeChanges,
      warnings: result.sync.warnings,
    },
  };

  for (const change of result.sync.unsafeChanges) {
    io.stderr(`⚠ Unsafe schema change (${change.kind}): ${change.detail}\n`);
  }
  for (const warning of result.sync.warnings) {
    io.stderr(`⚠ ${warning}\n`);
  }

  if (isJsonRequested(options)) {
    writeJsonData(io, "g feature", data);
  }
  const verb = result.flush.dryRun ? "would be written" : "written";
  io.stderr(
    `✔ Feature "${featureName}" — ${result.files.length} file(s) ${verb}, ${result.sync.tools.length} MCP tool(s) pinned.\n`,
  );
  return EXIT_CODES.OK;
}
