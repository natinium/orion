/**
 * @orionstack/recipes — the Orion tool-agnostic recipe engine.
 *
 * One stable contract (`@orionstack/core` recipe types + schemas), one
 * engine: hierarchical target matching, capability sandboxing, the 7
 * deterministic step kinds, DAG ordering, mandatory verify gates, and
 * three-source recipe discovery (bundled, local, community npm). ZERO tool
 * or framework names live here — tool knowledge belongs to recipe documents.
 */

// Sandbox (capability enforcement)
export {
  assertExecAllowed,
  assertNoSymlinkPath,
  assertPathInsideRoot,
  assertRemoveAllowed,
  assertWriteAllowed,
} from "./sandbox";

// Predicate evaluation
export { evaluatePredicate, parentDirOf, readProjectManifest, resolveStepCwd } from "./predicate";

// Target matching
export { matchRecipeTarget, type RecipeMatch } from "./matcher";

// DAG ordering
export { orderRecipes } from "./dag";

// Verification
export {
  evaluateAssertion,
  pathIsFile,
  verifyTargetAssertions,
  type VerifyOutcome,
} from "./verifier";

// Execution
export {
  createDefaultExecRunner,
  deepMergeJson,
  executeRecipe,
  interpolateArgs,
  interpolateValue,
  listDirEntries,
  localRequire,
  type ExecuteRecipeOptions,
  type ExecuteRecipeResult,
  type RecipeExecResult,
  type RecipeExecRunner,
  type RecipeOptionResolver,
  type RecipePlanEntry,
} from "./executor";

// Loading
export {
  defaultBuiltinRecipesDir,
  discoverRecipes,
  loadBuiltinRecipes,
  loadCommunityRecipes,
  loadLocalRecipes,
  loaderRequire,
  type LoadedRecipe,
} from "./loader";
