import { EXIT_CODES } from "@orionstack/core";
import {
  discoverRecipes,
  executeRecipe,
  orderRecipes,
  type LoadedRecipe,
} from "@orionstack/recipes";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion recipe` — Task 11A STEP 4: list, inspect, and run the built-in
 * (and community) recipe library. Every run is sandboxed and verify[]-gated
 * by `@orionstack/recipes`; exit codes carry the engine's failure surface
 * (verify/capability → 4, no-target/cycle → 2).
 */

/** CLI options for every `orion recipe` subcommand. */
export interface RecipeCommandOptions {
  readonly json?: boolean;
  readonly dryRun?: boolean;
}

/** The resolved recipe option payloads per recipe id (host-owned tool resolution). */
async function recipeOptions(recipeId: string, cwd: string): Promise<Record<string, unknown>> {
  if (recipeId === "nextjs-app") {
    const { resolveCreateNextAppBin, officialCnaFlags } = await import("@orionstack/compiler");
    const { DEFAULT_SCAFFOLD_DECISIONS } = await import("@orionstack/ai");
    return {
      cnaBin: resolveCreateNextAppBin(),
      projectRoot: cwd,
      projectName: "",
      flags: officialCnaFlags(DEFAULT_SCAFFOLD_DECISIONS),
    };
  }
  if (recipeId === "shadcn") {
    const { resolveShadcnBin } = await import("@orionstack/compiler");
    return { shadcnBin: resolveShadcnBin(), projectRoot: cwd, style: "nova", base: "radix" };
  }
  return {};
}

/** Loads the recipe library once for all subcommands. */
async function loadLibrary(cwd: string): Promise<readonly LoadedRecipe[]> {
  const { resolveBuiltinRecipesDir } = await import("@orionstack/compiler");
  return discoverRecipes(cwd, resolveBuiltinRecipesDir());
}

/**
 * `orion recipe list [--json]` — discovered recipes with their hierarchical
 * targets and declared capabilities.
 */
export async function runRecipeList(
  options: RecipeCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const library = await loadLibrary(command.cwd);
  if (isJsonRequested(options)) {
    writeJsonData(io, "recipe list", {
      recipes: library.map((entry) => ({
        capabilities: entry.recipe.capabilities,
        category: entry.recipe.category,
        description: entry.recipe.description,
        id: entry.recipe.id,
        source: entry.source,
        targets: entry.recipe.targets.map((target) => target.id),
        version: entry.recipe.version,
      })),
    });
    return EXIT_CODES.OK;
  }
  for (const entry of library) {
    io.stderr(
      `${entry.recipe.id} v${entry.recipe.version} [${entry.source}] ${entry.recipe.category}\n` +
        `  ${entry.recipe.description}\n` +
        entry.recipe.targets.map((target) => `  · ${target.id}`).join("\n") +
        "\n",
    );
  }
  return EXIT_CODES.OK;
}

/**
 * `orion recipe inspect <id> [--json]` — the full recipe document: targets,
 * steps, capabilities, and the verify[] contract.
 */
export async function runRecipeInspect(
  recipeId: string,
  options: RecipeCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const library = await loadLibrary(command.cwd);
  const entry = library.find((candidate) => candidate.recipe.id === recipeId);
  if (entry === undefined) {
    io.stderr(
      `Unknown recipe "${recipeId}". Available: ${library.map((candidate) => candidate.recipe.id).join(", ")}\n`,
    );
    return EXIT_CODES.VALIDATION_OR_MISSING_FLAGS;
  }
  if (isJsonRequested(options)) {
    writeJsonData(io, "recipe inspect", { recipe: entry.recipe, source: entry.source });
    return EXIT_CODES.OK;
  }
  io.stderr(`${JSON.stringify(entry.recipe, null, 2)}\n`);
  return EXIT_CODES.OK;
}

/**
 * `orion recipe run <id> [--dry-run] [--json]` — executes the matching
 * target and enforces the verify[] gates (downstream builds CANNOT proceed
 * on a failed gate).
 */
export async function runRecipeRun(
  recipeId: string,
  options: RecipeCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const library = await loadLibrary(command.cwd);
  const entry = library.find((candidate) => candidate.recipe.id === recipeId);
  if (entry === undefined) {
    io.stderr(
      `Unknown recipe "${recipeId}". Available: ${library.map((candidate) => candidate.recipe.id).join(", ")}\n`,
    );
    return EXIT_CODES.VALIDATION_OR_MISSING_FLAGS;
  }
  const resolved = orderRecipes([entry.recipe]);
  const recipe = resolved[0] as (typeof resolved)[number];
  const result = await executeRecipe(recipe, {
    projectRoot: command.cwd,
    options: await recipeOptions(recipe.id, command.cwd),
    ...(options.dryRun === true ? { dryRun: true } : {}),
    recipeBaseDir: entry.baseDir,
  });
  if (isJsonRequested(options)) {
    writeJsonData(io, "recipe run", {
      dryRun: result.dryRun,
      ok: result.ok,
      output: result.output,
      plan: result.plan.map((plan) => ({
        id: plan.step.id,
        kind: plan.step.kind,
        reason: plan.reason,
        selected: plan.selected,
      })),
      recipeId: result.recipeId,
      targetId: result.targetId,
      touchedPaths: result.touchedPaths,
      verifyOutcomes: result.verifyOutcomes.map((outcome) => ({
        detail: outcome.detail,
        kind: outcome.assertion.kind,
        ok: outcome.ok,
      })),
    });
    return EXIT_CODES.OK;
  }
  io.stderr(`${result.output}\n`);
  for (const outcome of result.verifyOutcomes) {
    io.stderr(`${outcome.ok ? "✓" : "✗"} verify ${outcome.assertion.kind}: ${outcome.detail}\n`);
  }
  return EXIT_CODES.OK;
}
