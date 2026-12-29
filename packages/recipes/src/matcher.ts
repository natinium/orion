import { EXIT_CODES, OrionError, type OrionRecipe, type RecipeTarget } from "@orionstack/core";
import { evaluatePredicate } from "./predicate";

/**
 * Hierarchical target matcher (Task 11A STEP 2).
 *
 * Selects the FIRST target whose `detect` predicate matches the project —
 * recipe authors order `targets[]` from most specific to most generic, which
 * is the whole hierarchy contract. No match throws `RECIPE_NO_MATCHING_TARGET`.
 */

/** Result of matching one recipe against a project. */
export interface RecipeMatch {
  readonly recipe: OrionRecipe;
  readonly target: RecipeTarget;
}

/**
 * Matches the recipe's targets in declared order. `options` feeds predicate
 * evaluation (e.g. decided component lists through `nonEmpty` on
 * `options:`-prefixed paths).
 */
export function matchRecipeTarget(
  recipe: OrionRecipe,
  projectRoot: string,
  options: Readonly<Record<string, unknown>> = {},
): RecipeMatch {
  for (const target of recipe.targets) {
    if (evaluatePredicate(projectRoot, target.detect, options)) {
      return { recipe, target };
    }
  }
  throw new OrionError(
    `The recipe "${recipe.id}" has no target matching this project (${recipe.targets.length} targets evaluated).`,
    {
      code: "RECIPE_NO_MATCHING_TARGET",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { recipeId: recipe.id, targets: recipe.targets.map((target) => target.id) },
    },
  );
}
