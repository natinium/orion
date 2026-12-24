/**
 * `@orionstack/adapters` — unified option contract.
 *
 * Every Per-Library Option Adapter reflects REAL options from an installed
 * package (or a verified offline snapshot) into this single normalized
 * shape. One `UnifiedOption` maps 1:1 onto a Google Decisions API question
 * (`gemini-decision-2` via AI SDK `experimental_decide`) after passing the
 * {@link import("./google-contract")} validator.
 */

/** Question kinds the Google Decisions API supports (no `box` on this tier). */
export type OptionKind = "boolean" | "choice" | "score";

/** Libraries Orion reflects options from. */
export type OptionLibrary =
  | "shadcn"
  | "tailwind"
  | "tanstack-form"
  | "tanstack-table"
  | "nextjs"
  | "grammar";

/** Workflow category an option belongs to (drives Tier-1 narrowing). */
export type OptionCategory =
  | "theme_layout"
  | "page_structure"
  | "region_form"
  | "region_list"
  | "region_table"
  | "nextjs_config";

/**
 * One reflected, decidable library option — the atomic unit Orion sends to
 * the decision model.
 */
export interface UnifiedOption {
  /** Google-Decisions-compliant key: `^[A-Za-z0-9_-]{1,64}$` (see `toGoogleKey`). */
  readonly key: string;
  /** Library the option was reflected from. */
  readonly library: OptionLibrary;
  /** Exact installed (or snapshot) version of the source library. */
  readonly libraryVersion: string;
  /** Workflow category used by Tier-1 narrowing. */
  readonly category: OptionCategory;
  /** Question kind (`boolean` serializes as Google `noul`). */
  readonly kind: OptionKind;
  /** Full decision context (real JSDoc / schema description / axis docs). */
  readonly instructions: string;
  /**
   * `choice`: label map with 2..255 entries (`"other"` is the catch-all);
   * `score`: 2..255 ordered levels; `boolean`: optional `{ true, false }`.
   */
  readonly criteria?: Record<string, string> | readonly string[];
  /** Value the compiler assumes when the option is not decided. */
  readonly defaultValue: unknown;
  /**
   * Dead-option shield: `true` ONLY when the Task 10B JSX/CSS emitter wires
   * this option. Options marked `false` never reach the decision model.
   */
  readonly compilerSupported: boolean;
}

/** A reflected option source. `extract` must be deterministic and offline. */
export interface OptionAdapter {
  /** Adapter id (also the key namespace, e.g. `shadcn`). */
  readonly id: string;
  /** Reflects real options for the project rooted at `projectRoot`. */
  extract(projectRoot: string): Promise<UnifiedOption[]>;
}

/** Version stamps recorded alongside a registry build. */
export type LibraryVersions = Readonly<Partial<Record<OptionLibrary, string>>>;

/** Serialized registry output (`buildUnifiedOptionRegistry` / `dist/_meta`). */
export interface OptionRegistrySnapshot {
  /** ISO timestamp of the build. */
  readonly generatedAt: string;
  /** Reflected options (validated + key-deduplicated). */
  readonly options: readonly UnifiedOption[];
  /** Library → exact version stamps. */
  readonly libraries: LibraryVersions;
}
