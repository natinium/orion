/**
 * Tool-agnostic recipe contracts (Task 11A STEP 1).
 *
 * These types are the STABLE, PUBLISHABLE surface third-party recipe authors
 * program against. They contain ZERO hardcoded tool, framework, or file
 * names: the engine understands only recipes, targets, capabilities, steps,
 * predicates, and verify assertions. Concrete tool knowledge lives entirely
 * inside individual recipe documents.
 *
 * Everything here is plain data (JSON-serializable) so recipes can ship as
 * `.json` documents or as typed TypeScript modules.
 */

/** Declared capability sandbox for a recipe (security boundary, not a hint). */
export interface RecipeCapabilities {
  /** Binary names the recipe may execute (exact match against `step.command`). */
  readonly exec: readonly string[];
  /** Path globs (relative to the project root) the recipe may write/remove. */
  readonly write: readonly string[];
  /** Upstream hosts the recipe may contact (declared intent; audit surface). */
  readonly netHosts?: readonly string[];
}

/** A single named dependency the recipe requires to have been installed. */
export interface RecipeDepRequirement {
  readonly id: string;
}

/** Detect predicate: why a target matches (or not) a given project. */
export type RecipePredicate =
  | { readonly kind: "hasDep"; readonly name: string }
  | { readonly kind: "hasDevDep"; readonly name: string }
  | { readonly kind: "hasFile"; readonly path: string }
  | { readonly kind: "hasAnyFile"; readonly paths: readonly string[] }
  | { readonly kind: "fileContains"; readonly path: string; readonly needle: string }
  | { readonly kind: "nonEmpty"; readonly path: string }
  | { readonly kind: "not"; readonly predicate: RecipePredicate }
  | { readonly kind: "all"; readonly predicates: readonly RecipePredicate[] }
  | { readonly kind: "any"; readonly predicates: readonly RecipePredicate[] };

/** One deterministic step inside a target (7 finite kinds — never freeform). */
export type RecipeStep =
  | {
      readonly kind: "exec";
      readonly id: string;
      /** Binary name — MUST be listed in `capabilities.exec`. */
      readonly command: string;
      /**
       * Argument array. `{{options.x}}` interpolates a single option value
       * into ONE arg (never shell-concatenated); `{{...options.x}}` spreads
       * an array option into multiple args.
       */
      readonly args: readonly string[];
      readonly cwd?: string;
      readonly when?: RecipePredicate;
      readonly timeoutMs?: number;
    }
  | {
      readonly kind: "ensure_deps";
      readonly id: string;
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly devDependencies?: Readonly<Record<string, string>>;
      /** Whether to run the package-manager install after merging (default false). */
      readonly install?: boolean;
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "patch_json";
      readonly id: string;
      readonly path: string;
      /** Deep merge (objects merge, arrays union with dedupe, scalars replace). */
      readonly merge: Readonly<Record<string, unknown>>;
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "patch_css";
      readonly id: string;
      readonly path: string;
      readonly mode: "ensure_import" | "theme_tokens";
      readonly imports?: readonly string[];
      readonly tokens?: Readonly<Record<string, string>>;
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "write_file";
      readonly id: string;
      readonly path: string;
      readonly content?: string;
      /** Package-relative asset copied byte-for-byte (binary-safe). */
      readonly assetPath?: string;
      readonly overwrite?: "never" | "if_pristine" | "always";
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "remove_file";
      readonly id: string;
      readonly path: string;
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "decide_options";
      readonly id: string;
      /** Optional adapter id forwarded to the host's option resolver. */
      readonly adapterId?: string;
      readonly questions?: readonly string[];
      readonly when?: RecipePredicate;
    };

/** Mandatory postcondition assertion — a failed assertion blocks downstream. */
export type VerifyAssertion =
  | {
      readonly kind: "file_exists";
      readonly path?: string;
      readonly anyOf?: readonly string[];
      /** Gate the assertion on a predicate (skipped cleanly when false). */
      readonly when?: RecipePredicate;
    }
  | {
      readonly kind: "file_contains";
      readonly path: string;
      readonly allOf?: readonly string[];
      readonly anyOf?: readonly string[];
    }
  | {
      readonly kind: "file_not_contains";
      readonly path: string;
      readonly forbidden: readonly string[];
    }
  | {
      readonly kind: "json_has_dep";
      readonly path: string;
      readonly anyOf?: readonly string[];
      readonly allOf?: readonly string[];
    }
  | {
      readonly kind: "json_path_equals";
      readonly path: string;
      readonly pointer: string;
      readonly expected: unknown;
    }
  | { readonly kind: "css_compiles_clean"; readonly cssGlob?: string }
  | {
      readonly kind: "command_exit_0";
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd?: string;
    };

/** One target: a detect predicate + deterministic steps + mandatory verifies. */
export interface RecipeTarget {
  readonly id: string;
  readonly description?: string;
  readonly detect: RecipePredicate;
  /** Recipe ids that must run successfully before this target executes. */
  readonly requires?: readonly string[];
  readonly steps: readonly RecipeStep[];
  readonly verify: readonly VerifyAssertion[];
}

/** The full recipe document (tool knowledge lives HERE, not in the engine). */
export interface OrionRecipe {
  readonly id: string;
  readonly version: string;
  readonly category: string;
  readonly description: string;
  /** Zod JSON schema for the recipe's options (validation contract). */
  readonly optionsSchema?: Readonly<Record<string, unknown>>;
  readonly capabilities: RecipeCapabilities;
  /** Ordering hint: run after these recipe ids when they are queued. */
  readonly installsAfter?: readonly string[];
  readonly targets: readonly RecipeTarget[];
}
