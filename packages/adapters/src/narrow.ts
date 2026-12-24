import MiniSearch from "minisearch";
import type { OptionCategory, UnifiedOption } from "./types";

/**
 * 2-Tier Option Narrowing — the token-budget shield between the unified
 * registry and the decision model.
 *
 * Tier 1 (deterministic filter): keep only `compilerSupported` options in
 * the requested categories (unless inspection explicitly opts into
 * unsupported ones).
 *
 * Tier 2 (semantic rank): score survivors against the task prompt with
 * MiniSearch over key, library, instructions, and criteria labels, then cap
 * the output strictly at `maxQuestions` (default 35) — with
 * `alwaysIncludeKeys` structural anchors always surviving first.
 */

/** Hard cap on questions per decision request. */
export const DEFAULT_MAX_QUESTIONS = 35;

/** Options for {@link narrowOptionsForTask}. */
export interface NarrowOptionsForTaskOptions {
  /** The unified registry output. */
  readonly options: readonly UnifiedOption[];
  /** Tier-1 category filter. */
  readonly categories: readonly OptionCategory[];
  /** Task prompt driving Tier-2 semantic ranking. */
  readonly prompt: string;
  /** Hard output cap (default 35). */
  readonly maxQuestions?: number;
  /** Inspection escape hatch: include `compilerSupported: false` options. */
  readonly includeNonSupported?: boolean;
  /** Structural anchors always included (deduped, still under the cap). */
  readonly alwaysIncludeKeys?: readonly string[];
}

/** Narrowed question set handed to the decision model. */
export interface NarrowedOptions {
  readonly options: readonly UnifiedOption[];
  /** Count the Tier-1 filter started from (for telemetry). */
  readonly tier1Count: number;
  /** Count Tier-2 ranking returned before the cap (for telemetry). */
  readonly tier2Count: number;
}

/**
 * Runs the 2-Tier narrowing pipeline. Deterministic: identical inputs yield
 * identical output ordering (MiniSearch ties resolve by key order).
 */
export function narrowOptionsForTask(input: NarrowOptionsForTaskOptions): NarrowedOptions {
  const maxQuestions = input.maxQuestions ?? DEFAULT_MAX_QUESTIONS;

  // ── Tier 1: deterministic category + dead-option filter ────────────
  const tier1 = input.options.filter(
    (option) =>
      (input.includeNonSupported === true || option.compilerSupported) &&
      input.categories.includes(option.category),
  );

  // ── Tier 2: MiniSearch ranking over the survivors ───────────────────
  const index = new MiniSearch<{
    key: string;
    library: string;
    category: string;
    instructions: string;
    criteriaText: string;
  }>({
    idField: "key",
    fields: ["key", "library", "category", "instructions", "criteriaText"],
    storeFields: ["key"],
    searchOptions: {
      boost: { key: 3, library: 2, category: 2, instructions: 1 },
      fuzzy: 0.2,
      prefix: true,
    },
  });
  index.addAll(
    tier1.map((option) => ({
      key: option.key,
      library: option.library,
      category: option.category,
      instructions: option.instructions,
      criteriaText:
        option.criteria === undefined
          ? ""
          : Object.keys(option.criteria as Record<string, string>)
              .join(" ")
              .toLowerCase(),
    })),
  );
  const rankedKeys = index.search(input.prompt).map((hit) => String(hit.key));

  const byKey = new Map(tier1.map((option) => [option.key, option]));
  const selected: UnifiedOption[] = [];
  const taken = new Set<string>();

  for (const key of input.alwaysIncludeKeys ?? []) {
    const option = byKey.get(key);
    if (option !== undefined && !taken.has(key) && selected.length < maxQuestions) {
      selected.push(option);
      taken.add(key);
    }
  }
  for (const key of rankedKeys) {
    if (selected.length >= maxQuestions) {
      break;
    }
    const option = byKey.get(key);
    if (option !== undefined && !taken.has(key)) {
      selected.push(option);
      taken.add(key);
    }
  }
  // Prompt-missed survivors fill the remaining budget in registry order so
  // the question count stays stable regardless of how well the prompt ranks.
  for (const option of tier1) {
    if (selected.length >= maxQuestions) {
      break;
    }
    if (!taken.has(option.key)) {
      selected.push(option);
      taken.add(option.key);
    }
  }

  return {
    options: selected,
    tier1Count: tier1.length,
    tier2Count: Math.min(rankedKeys.length, tier1.length),
  };
}
