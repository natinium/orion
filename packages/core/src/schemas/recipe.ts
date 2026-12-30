import { z } from "zod";

/**
 * Zod validation contracts for the tool-agnostic recipe engine (Task 11A
 * STEP 1). Mirrors `types/recipe.ts` 1:1 — recipes loaded from JSON
 * documents are validated through these schemas before execution, so a
 * malformed third-party recipe can never reach the executor.
 */

/** Path-safe glob token: no traversal, no absolute escapes. */
const safeGlob = z
  .string()
  .min(1)
  .refine((value) => !value.includes("..") && !value.startsWith("/") && !value.includes("\0"), {
    message: "capability paths must be relative globs without '..' traversal",
  });

/** Declared capability sandbox (security boundary, not a hint). */
export const RecipeCapabilitiesSchema = z.object({
  exec: z.array(z.string().min(1)).max(32),
  write: z.array(safeGlob).max(64),
  netHosts: z.array(z.string().min(1)).max(32).optional(),
});

/** Detect predicate tree (recursive). */
export const RecipePredicateSchema: z.ZodType<import("../types/recipe").RecipePredicate> = z.lazy(
  () =>
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("hasDep"), name: z.string().min(1) }),
      z.object({ kind: z.literal("hasDevDep"), name: z.string().min(1) }),
      z.object({ kind: z.literal("hasFile"), path: z.string().min(1) }),
      z.object({ kind: z.literal("hasAnyFile"), paths: z.array(z.string().min(1)).min(1) }),
      z.object({
        kind: z.literal("fileContains"),
        path: z.string().min(1),
        needle: z.string().min(1),
      }),
      z.object({ kind: z.literal("nonEmpty"), path: z.string().min(1) }),
      z.object({ kind: z.literal("not"), predicate: RecipePredicateSchema }),
      z.object({ kind: z.literal("all"), predicates: z.array(RecipePredicateSchema).min(1) }),
      z.object({ kind: z.literal("any"), predicates: z.array(RecipePredicateSchema).min(1) }),
    ]),
);

const whenSchema = RecipePredicateSchema;

/** The 7 finite deterministic step kinds — never freeform commands. */
export const RecipeStepSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("exec"),
    id: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()),
    cwd: z.string().optional(),
    when: whenSchema.optional(),
    timeoutMs: z.number().int().positive().max(3_600_000).optional(),
  }),
  z.object({
    kind: z.literal("ensure_deps"),
    id: z.string().min(1),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
    install: z.boolean().optional(),
    when: whenSchema.optional(),
  }),
  z.object({
    kind: z.literal("patch_json"),
    id: z.string().min(1),
    path: z.string().min(1),
    merge: z.record(z.string(), z.unknown()),
    when: whenSchema.optional(),
  }),
  z.object({
    kind: z.literal("patch_css"),
    id: z.string().min(1),
    path: z.string().min(1),
    mode: z.enum(["ensure_import", "theme_tokens"]),
    imports: z.array(z.string().min(1)).optional(),
    tokens: z.record(z.string(), z.string()).optional(),
    when: whenSchema.optional(),
  }),
  z.object({
    kind: z.literal("write_file"),
    id: z.string().min(1),
    path: z.string().min(1),
    content: z.string().optional(),
    assetPath: z.string().min(1).optional(),
    overwrite: z.enum(["never", "if_pristine", "always"]).optional(),
    when: whenSchema.optional(),
  }),
  z.object({
    kind: z.literal("remove_file"),
    id: z.string().min(1),
    path: z.string().min(1),
    when: whenSchema.optional(),
  }),
  z.object({
    kind: z.literal("decide_options"),
    id: z.string().min(1),
    adapterId: z.string().min(1).optional(),
    questions: z.array(z.string().min(1)).optional(),
    when: whenSchema.optional(),
  }),
]);

/** Mandatory postcondition assertions (verify gates). */
export const VerifyAssertionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("file_exists"),
      path: z.string().min(1).optional(),
      anyOf: z.array(z.string().min(1)).min(1).optional(),
      // Task 11D STEP 2: gate an assertion on a predicate (e.g. only assert
      // per-component files when the component list is non-empty).
      when: RecipePredicateSchema.optional(),
    })
    .refine((value) => value.path !== undefined || value.anyOf !== undefined, {
      message: "file_exists requires 'path' or 'anyOf'",
    }),
  z.object({
    kind: z.literal("file_contains"),
    path: z.string().min(1),
    allOf: z.array(z.string().min(1)).optional(),
    anyOf: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    kind: z.literal("file_not_contains"),
    path: z.string().min(1),
    forbidden: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    kind: z.literal("json_has_dep"),
    path: z.string().min(1),
    anyOf: z.array(z.string().min(1)).optional(),
    allOf: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    kind: z.literal("json_path_equals"),
    path: z.string().min(1),
    pointer: z.string().min(1),
    expected: z.unknown(),
  }),
  z.object({ kind: z.literal("css_compiles_clean"), cssGlob: z.string().optional() }),
  z.object({
    kind: z.literal("command_exit_0"),
    command: z.string().min(1),
    args: z.array(z.string()),
    cwd: z.string().optional(),
  }),
]);

/** One hierarchical target. */
export const RecipeTargetSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  detect: RecipePredicateSchema,
  requires: z.array(z.string().min(1)).optional(),
  steps: z.array(RecipeStepSchema),
  verify: z.array(VerifyAssertionSchema),
});

/** The full recipe document contract. */
export const OrionRecipeSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-_.]{0,62}$/, "recipe id must be a lowercase slug"),
  version: z.string().min(1),
  category: z.string().min(1),
  description: z.string().min(1),
  optionsSchema: z.record(z.string(), z.unknown()).optional(),
  capabilities: RecipeCapabilitiesSchema,
  installsAfter: z.array(z.string().min(1)).optional(),
  targets: z.array(RecipeTargetSchema).min(1),
});

/** Typed recipe document after validation. */
export type ValidatedRecipe = z.infer<typeof OrionRecipeSchema>;

/** Type-safe recipe document factory for TypeScript recipe authors. */
export function defineOrionRecipe(recipe: ValidatedRecipe): ValidatedRecipe {
  return OrionRecipeSchema.parse(recipe);
}
