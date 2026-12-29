import { EXIT_CODES, OrionError, type OrionRecipe } from "@orionstack/core";

/**
 * Recipe DAG resolver (Task 11A STEP 2).
 *
 * Orders recipes by their `installsAfter` hints (topological, stable
 * insertion order for ties) and refuses cycles with `RECIPE_CYCLE_DETECTED`.
 * The engine only ever receives an explicitly requested set — it orders, it
 * does not expand dependencies behind the caller's back.
 */

/** Stable topological order of the requested recipes (or throws on cycles). */
export function orderRecipes(requested: readonly OrionRecipe[]): readonly OrionRecipe[] {
  const byId = new Map(requested.map((recipe) => [recipe.id, recipe] as const));
  const inSet = (id: string): boolean => byId.has(id);
  const outgoing = new Map<string, readonly string[]>();
  for (const recipe of requested) {
    outgoing.set(
      recipe.id,
      (recipe.installsAfter ?? []).filter((dep) => inSet(dep)),
    );
  }

  const ordered: OrionRecipe[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (recipe: OrionRecipe, trail: readonly string[]): void => {
    const marker = state.get(recipe.id);
    if (marker === "done") {
      return;
    }
    if (marker === "visiting") {
      throw new OrionError(
        `Recipe dependency cycle detected: ${[...trail, recipe.id].join(" → ")}.`,
        {
          code: "RECIPE_CYCLE_DETECTED",
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          details: { cycle: [...trail, recipe.id] },
        },
      );
    }
    state.set(recipe.id, "visiting");
    for (const dep of outgoing.get(recipe.id) ?? []) {
      visit(byId.get(dep) as OrionRecipe, [...trail, recipe.id]);
    }
    state.set(recipe.id, "done");
    ordered.push(recipe);
  };

  for (const recipe of requested) {
    visit(recipe, []);
  }
  return ordered;
}
