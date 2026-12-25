import {
  narrowOptionsForTask,
  serializeForAiSdkDecide,
  validateGoogleQuestion,
  type AiSdkQuestion,
  type UnifiedOption,
} from "@orionstack/adapters";

/**
 * 2-Pass Batched Structural JSX Grammar (Task 10B STEP 3, revised 10D).
 *
 * Pass 1 decides macro layout & theme (root shell, outer surface, max width)
 * plus INDEPENDENT presence/display questions: one `layout__has_*` boolean
 * per feature and ONE `layout__primary_display` choice. Positional
 * `region_0..region_2` slots are gone — under Google's Decisions API the
 * parallel questions cannot see each other, so the model used to answer
 * `["form", "form"]` (dropping `list` and `filter_tabs`). Independent
 * presence questions make that collision mathematically impossible; the
 * `regions[]` list is derived deterministically from the answers.
 *
 * Pass 2 runs ONLY the regions Pass 1 activated, mixing structural component
 * questions with the real reflected library options (shadcn variants,
 * TanStack form/table).
 *
 * Every structural question is validated against the Google contract
 * (`validateGoogleQuestion`) before it can reach `gemini-decision-2`, and
 * every set is capped (Pass 1 ≤ 25, Pass 2 ≤ 35) to hold the Free-Tier
 * token budget.
 */

/** Hard question cap for Pass 1 (macro + reflected theme options). */
export const PASS1_QUESTION_CAP = 25;

/** Hard question cap for Pass 2 (active regions + reflected options). */
export const PASS2_QUESTION_CAP = 35;

/** Structural question authored inside the grammar. */
export type GrammarQuestion = {
  readonly key: string;
  readonly type: "boolean" | "choice" | "score";
  readonly instructions: string;
  readonly criteria?: Record<string, string> | readonly string[];
};

/** Ordered region types the derived layout can activate. */
export const REGION_TYPES = [
  "header",
  "form",
  "filter_tabs",
  "list",
  "table",
  "stats_bar",
  "footer",
  "other",
] as const;

export type RegionType = (typeof REGION_TYPES)[number];

/**
 * Primary display shapes Pass 1 can select (independent choice — never a
 * positional slot). `cards` maps to a list region rendered as mini cards;
 * `none` produces no item region at all.
 */
export const PRIMARY_DISPLAYS = ["checklist", "data_table", "cards", "none"] as const;

export type PrimaryDisplay = (typeof PRIMARY_DISPLAYS)[number];

/** Root shell shapes the emitter implements. */
export const ROOT_SHELLS = [
  "centered_card",
  "top_stack",
  "split_panel",
  "sidebar",
  "other",
] as const;

/** Outer surface treatments the emitter implements. */
export const OUTER_SURFACES = ["card", "bordered_panel", "plain", "other"] as const;

/** Max-width decisions (Tailwind `max-w-*` scale). */
export const MAX_WIDTHS = ["sm", "md", "lg", "xl", "full"] as const;

/** Converts a structural question to a `UnifiedOption` for the contract gate. */
function toOption(question: GrammarQuestion, defaultValue: unknown): UnifiedOption {
  return {
    key: question.key,
    library: "grammar",
    libraryVersion: "grammar",
    category: "page_structure",
    kind: question.type,
    instructions: question.instructions,
    ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
    defaultValue,
    compilerSupported: true,
  } as UnifiedOption;
}

/** Validates one structural question against the Google contract. */
function assertValid(question: GrammarQuestion, defaultValue: unknown): GrammarQuestion {
  validateGoogleQuestion(toOption(question, defaultValue));
  return question;
}

/** The structural Pass 1 questions (always present, always validated). */
export function buildStructuralPass1Questions(): readonly GrammarQuestion[] {
  return [
    assertValid(
      {
        key: "layout__root_shell",
        type: "choice",
        instructions:
          "Choose the overall page shell that best fits the request in the shared state.",
        criteria: {
          centered_card: "One centered column, ideal for focused single-task tools.",
          top_stack: "A full-width header above stacked content sections.",
          split_panel: "Two side-by-side panels (input beside output).",
          sidebar: "A fixed sidebar beside the main content area.",
          other: "A different shell composition",
        },
      },
      "centered_card",
    ),
    assertValid(
      {
        key: "layout__outer_surface",
        type: "choice",
        instructions: "Choose the outer surface treatment wrapped around the content.",
        criteria: {
          card: "A soft shadcn Card surface with border and shadow.",
          bordered_panel: "A plain bordered panel without card chrome.",
          plain: "No surface wrapper — content sits directly on the page.",
          other: "A different surface treatment",
        },
      },
      "card",
    ),
    assertValid(
      {
        key: "layout__max_width",
        type: "choice",
        instructions: "Choose the maximum content width for the page.",
        criteria: {
          sm: "Narrow (max-w-sm) — mobile-first, single column.",
          md: "Compact (max-w-md).",
          lg: "Comfortable (max-w-lg) — typical form tools.",
          xl: "Wide (max-w-xl) — dashboards with tables.",
          full: "Full fluid width.",
          other: "A different width",
        },
      },
      "lg",
    ),
    assertValid(
      {
        key: "layout__has_header",
        type: "boolean",
        instructions: "Decide whether the page renders a title header block.",
        criteria: {
          true: "Render a header with the title and subtitle.",
          false: "Render content without a header block.",
        },
      },
      true,
    ),
    assertValid(
      {
        key: "layout__has_input_form",
        type: "boolean",
        instructions: "Does the user request adding or creating new items via an input form?",
        criteria: {
          true: "Include an input form region (text/enum/boolean fields from the spec).",
          false: "No input form — the page is read-only or filter-driven.",
        },
      },
      true,
    ),
    assertValid(
      {
        key: "layout__has_filter_tabs",
        type: "boolean",
        instructions:
          "Does the user request filter tabs or filtering by status (e.g. All, Active, Done)?",
        criteria: {
          true: "Include filter tabs above the item region.",
          false: "No filter tabs.",
        },
      },
      false,
    ),
    assertValid(
      {
        key: "layout__has_stats_bar",
        type: "boolean",
        instructions: "Does the user request summary counts, remaining tasks, or a stats bar?",
        criteria: {
          true: "Include a stats bar with Total/Active/Completed counts.",
          false: "No stats bar.",
        },
      },
      false,
    ),
    assertValid(
      {
        key: "layout__primary_display",
        type: "choice",
        instructions: "Which primary component best displays the user's items?",
        criteria: {
          checklist: "A checklist list with toggle rows.",
          data_table: "A data table (TanStack table with sortable columns).",
          cards: "Compact cards in a responsive grid.",
          none: "No item display region at all.",
          other: "A different primary display",
        },
      },
      "checklist",
    ),
    assertValid(
      {
        key: "list__has_priority_badges",
        type: "boolean",
        instructions: "Does the request mention priority, status, or category badges on items?",
        criteria: {
          true: "Render enum values as colored Badge chips on each item row.",
          false: "Render enum values as plain text.",
        },
      },
      false,
    ),
  ];
}

/** The question map shape `experimental_decide` consumes. */
type DecideQuestions = Record<string, AiSdkQuestion>;

/** Result of Pass 1: macro answers + the exact questions asked. */
export interface Pass1Plan {
  readonly questions: DecideQuestions;
  readonly structuralKeys: readonly string[];
  readonly reflectedKeys: readonly string[];
}

/**
 * Builds the Pass 1 question map: 9 structural macro/presence questions +
 * narrowed reflected `theme_layout` / `page_structure` options, capped at 25
 * total.
 */
export function buildPass1Questions(options: readonly UnifiedOption[], prompt: string): Pass1Plan {
  const structural = buildStructuralPass1Questions();
  const structuralQuestions = Object.fromEntries(
    structural.map((question) => [question.key, toAiSdkQuestion(question)]),
  );

  const reflected = narrowOptionsForTask({
    options,
    categories: ["theme_layout", "page_structure"],
    prompt,
    maxQuestions: PASS1_QUESTION_CAP - structural.length,
  });

  const reflectedQuestions = Object.fromEntries(
    reflected.options.map((option) => [option.key, serializeForAiSdkDecide(option)]),
  );

  return {
    questions: { ...structuralQuestions, ...reflectedQuestions },
    structuralKeys: structural.map((question) => question.key),
    reflectedKeys: reflected.options.map((option) => option.key),
  };
}

/** Converts a grammar question into the AI SDK question shape. */
function toAiSdkQuestion(question: GrammarQuestion): AiSdkQuestion {
  return {
    key: question.key,
    type: question.type,
    instructions: question.instructions,
    ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
  };
}

/** Structural Pass 2 questions for one active region set. */
export function buildStructuralPass2Questions(
  activeRegions: readonly RegionType[],
  spec: { readonly fields: readonly { readonly kind: string }[] },
): readonly GrammarQuestion[] {
  const questions: GrammarQuestion[] = [];
  const hasEnumField = spec.fields.some((field) => field.kind === "enum");

  if (activeRegions.includes("form")) {
    questions.push(
      assertValid(
        {
          key: "form__engine",
          type: "choice",
          instructions: "Choose the form state engine for the input region.",
          criteria: {
            react_state: "Plain typed useState — ideal for small forms without validation.",
            tanstack_form: "@tanstack/react-form with Zod validation — field-level errors.",
            other: "A different engine",
          },
        },
        "react_state",
      ),
      assertValid(
        {
          key: "form__layout",
          type: "choice",
          instructions: "Choose the visual arrangement of the form fields.",
          criteria: {
            inline_row: "Fields in one horizontal row with the submit at the end.",
            stacked_col: "Fields stacked vertically, each with its own label.",
            other: "A different arrangement",
          },
        },
        "stacked_col",
      ),
      assertValid(
        {
          key: "form__input_kind",
          type: "choice",
          instructions: "Choose the primary input control for the first text field.",
          criteria: {
            input: "A single-line shadcn Input.",
            textarea: "A multi-line shadcn Textarea.",
            other: "A different control",
          },
        },
        "input",
      ),
    );
    if (hasEnumField) {
      questions.push(
        assertValid(
          {
            key: "form__has_enum_select",
            type: "boolean",
            instructions: "Decide whether enum fields render as a shadcn Select dropdown.",
            criteria: {
              true: "Render enum fields as a Select dropdown.",
              false: "Render enum fields as a radio-style group.",
            },
          },
          true,
        ),
      );
    }
  }

  if (activeRegions.includes("list") || activeRegions.includes("table")) {
    questions.push(
      assertValid(
        {
          key: "list__item_style",
          type: "choice",
          instructions: "Choose the visual style of the list rows.",
          criteria: {
            divider_rows: "Full-width rows separated by hairline dividers.",
            mini_cards: "Compact card tiles in a responsive grid.",
            other: "A different row style",
          },
        },
        "divider_rows",
      ),
      assertValid(
        {
          key: "list__has_toggle_checkbox",
          type: "boolean",
          instructions: "Decide whether each row shows a checkbox to toggle completion.",
          criteria: {
            true: "Rows start with a Checkbox toggle.",
            false: "Rows carry no checkbox.",
          },
        },
        true,
      ),
      assertValid(
        {
          key: "list__has_delete_button",
          type: "boolean",
          instructions: "Decide whether each row shows a delete button.",
          criteria: {
            true: "Rows end with a destructive delete Button.",
            false: "Rows carry no delete control.",
          },
        },
        true,
      ),
      assertValid(
        {
          key: "list__has_empty_state",
          type: "boolean",
          instructions: "Decide whether the list renders a dedicated empty-state message.",
          criteria: {
            true: "Show the empty-state text when there are zero items.",
            false: "Render nothing when the list is empty.",
          },
        },
        true,
      ),
    );
  }

  if ((activeRegions.includes("list") || activeRegions.includes("table")) && hasEnumField) {
    questions.push(
      assertValid(
        {
          key: "list__has_enum_badge",
          type: "boolean",
          instructions: "Decide whether enum values render as shadcn Badges in each row.",
          criteria: {
            true: "Enum values render as colored Badge chips.",
            false: "Enum values render as plain text.",
          },
        },
        true,
      ),
    );
  }

  if (activeRegions.includes("table")) {
    questions.push(
      assertValid(
        {
          key: "table__has_search",
          type: "boolean",
          instructions: "Decide whether the table gets a client-side search input.",
          criteria: {
            true: "A search Input above the table filters rows by text.",
            false: "No search input.",
          },
        },
        true,
      ),
      assertValid(
        {
          key: "table__has_sorting",
          type: "boolean",
          instructions: "Decide whether table columns are click-to-sort.",
          criteria: {
            true: "Clicking a header toggles ascending/descending order.",
            false: "Columns keep insertion order.",
          },
        },
        true,
      ),
      assertValid(
        {
          key: "table__has_selection",
          type: "boolean",
          instructions: "Decide whether each table row has a selection checkbox.",
          criteria: {
            true: "Rows start with a Checkbox bound to row selection state.",
            false: "No selection column.",
          },
        },
        true,
      ),
    );
  }

  return questions;
}

/** Result of Pass 2: the question map for the active regions. */
export interface Pass2Plan {
  readonly questions: DecideQuestions;
  readonly structuralKeys: readonly string[];
  readonly reflectedKeys: readonly string[];
}

/**
 * Builds the Pass 2 question map for ONLY the regions Pass 1 activated:
 * structural component questions + narrowed `region_*` reflected options,
 * capped at 35 total.
 */
export function buildPass2Questions(
  activeRegions: readonly RegionType[],
  options: readonly UnifiedOption[],
  prompt: string,
  spec: { readonly fields: readonly { readonly kind: string }[] },
): Pass2Plan {
  const structural = buildStructuralPass2Questions(activeRegions, spec);
  const structuralQuestions = Object.fromEntries(
    structural.map((question) => [question.key, toAiSdkQuestion(question)]),
  );

  const structuralCount = Object.keys(structuralQuestions).length;
  const categories = activeRegions
    .map((region) =>
      region === "table" ? "region_table" : region === "form" ? "region_form" : "region_list",
    )
    .filter((category, index, all) => all.indexOf(category) === index);
  const reflected = narrowOptionsForTask({
    options,
    categories: categories.length > 0 ? categories : ["region_list"],
    prompt,
    maxQuestions: Math.max(PASS2_QUESTION_CAP - structuralCount, 0),
  });

  const reflectedQuestions = Object.fromEntries(
    reflected.options.map((option) => [option.key, serializeForAiSdkDecide(option)]),
  );

  return {
    questions: { ...structuralQuestions, ...reflectedQuestions },
    structuralKeys: structural.map((question) => question.key),
    reflectedKeys: reflected.options.map((option) => option.key),
  };
}

/**
 * Derives the active region list from the independent Pass 1 presence +
 * display answers. Deterministic: the same answers always produce the same
 * regions, and duplicate region types (the historical `["form","form"]`
 * collision) are impossible by construction.
 */
export function deriveActiveRegions(
  hasInputForm: boolean,
  hasFilterTabs: boolean,
  hasStatsBar: boolean,
  primaryDisplay: PrimaryDisplay,
): readonly RegionType[] {
  const regions: RegionType[] = [];
  if (hasFilterTabs) {
    regions.push("filter_tabs");
  }
  if (hasInputForm) {
    regions.push("form");
  }
  if (primaryDisplay === "data_table") {
    regions.push("table");
  } else if (primaryDisplay === "checklist" || primaryDisplay === "cards") {
    regions.push("list");
  }
  if (hasStatsBar) {
    regions.push("stats_bar");
  }
  return regions;
}
