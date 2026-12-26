import { z } from "zod";
import type { FreeformUiSpec } from "../extract/freeform-extractor";
import type { RegionType } from "./grammar";

/**
 * The decided UI tree — the validated, serializable IR that sits between the
 * decision answers and the deterministic JSX emitter (Task 10B STEP 3).
 *
 * `buildDecidedUiTree` merges `(FreeformUiSpec, Pass1Answers, Pass2Answers)`
 * into a `DecidedUiTree` with the exact `requiredShadcnComponents` and
 * `requiredNpmDeps` the compiler must satisfy.
 *
 * `deriveRequiredShadcnComponents` is the SINGLE SOURCE OF TRUTH shared with
 * the JSX emitter (Task 10D STEP 4): every component the emitter imports is
 * in this set, and every component in this set is imported by the emitter —
 * the historical bug (boolean form fields importing `@/components/ui/checkbox`
 * without `checkbox` in `requiredShadcnComponents`) is structurally
 * impossible now. Everything here is plain data: the emitter never re-derives
 * decisions.
 */

/** Root shells the emitter implements (mirrors the Pass 1 grammar). */
const ROOT_SHELLS = ["centered_card", "top_stack", "split_panel", "sidebar", "other"] as const;
/** Outer surfaces the emitter implements. */
const OUTER_SURFACES = ["card", "bordered_panel", "plain", "other"] as const;
/** Max-width buckets (Tailwind `max-w-*`). */
const MAX_WIDTHS = ["sm", "md", "lg", "xl", "full"] as const;
/** Region types the emitter implements. */
const REGION_KINDS = [
  "header",
  "form",
  "filter_tabs",
  "list",
  "table",
  "stats_bar",
  "footer",
  "other",
] as const;

/**
 * Built-in item properties the emitter MANAGES ITSELF (Task 10E STEP 1).
 * `extractFreeformUiSpec` output and `--spec` files describe only EXTRA
 * custom fields; anything whose name collides with one of these (case-
 * insensitively — `Title`, `DONE`, `createdAt`, …) is dropped before the
 * tree is built, so the emitted `Item` type / seed literals / form inputs
 * can never carry a duplicate property (`TS2300` / `TS1117`).
 */
export const RESERVED_ITEM_FIELD_NAMES: ReadonlySet<string> = new Set([
  "id",
  "title",
  "done",
  "createdat",
]);

/**
 * Deduplicates `fields` against the reserved built-ins AND itself (first
 * occurrence wins). Order is preserved so decided forms keep the model's
 * intended field order for the surviving extras.
 */
export function dedupeReservedItemFields<T extends { readonly name: string }>(
  fields: readonly T[],
): readonly T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const field of fields) {
    const key = field.name.toLowerCase();
    if (RESERVED_ITEM_FIELD_NAMES.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    kept.push(field);
  }
  return kept;
}

/** Zod schema for the decided UI tree. */
export const DecidedUiTreeSchema = z.object({
  appTitle: z.string().min(1),
  entityName: z.string().min(1),
  heading: z.string().min(1),
  subtitle: z.string().optional(),
  inputPlaceholder: z.string().min(1),
  submitLabel: z.string().min(1),
  emptyStateText: z.string().min(1),
  fields: z.array(
    z.object({
      name: z.string().min(1),
      label: z.string().min(1),
      kind: z.enum(["text", "boolean", "enum"]),
      enumValues: z.array(z.string()).optional(),
    }),
  ),
  filterLabels: z.array(z.string()).optional(),
  layout: z.object({
    rootShell: z.enum(ROOT_SHELLS),
    outerSurface: z.enum(OUTER_SURFACES),
    maxWidth: z.enum(MAX_WIDTHS),
    hasHeader: z.boolean(),
  }),
  regions: z.array(
    z.object({
      index: z.number().int().min(0).max(3),
      type: z.enum(REGION_KINDS),
    }),
  ),
  /** Decided `@theme` token overrides keyed by token name (e.g. `--radius`). */
  themeTokens: z.record(z.string(), z.string()),
  /** Every reflected option answer by Google-contract key. */
  componentOptions: z.record(z.string(), z.unknown()),
  /** shadcn registry components the emitter must install. */
  requiredShadcnComponents: z.array(z.string()),
  /** npm packages the emitter must merge into the project. */
  requiredNpmDeps: z.array(z.string()),
});

/** The validated UI tree IR consumed by the compiler. */
export type DecidedUiTree = z.infer<typeof DecidedUiTreeSchema>;

/** The Pass 1 answers the loop extracted from the decision result. */
export interface Pass1Answers {
  readonly rootShell: (typeof ROOT_SHELLS)[number];
  readonly outerSurface: (typeof OUTER_SURFACES)[number];
  readonly maxWidth: (typeof MAX_WIDTHS)[number];
  readonly hasHeader: boolean;
  /** Regions derived deterministically from the independent presence/display answers. */
  readonly activeRegions: readonly RegionType[];
  /** All Pass 1 answers (structural + reflected) by key. */
  readonly answers: Readonly<Record<string, unknown>>;
}

/** The Pass 2 answers for the active regions. */
export interface Pass2Answers {
  readonly answers: Readonly<Record<string, unknown>>;
}

/**
 * Canonical BOOLEAN reader for decided component options (Task 10F STEP 1).
 *
 * Decision answers arrive in TWO shapes depending on the caller: the live
 * decision loop stores the RAW Google-contract wrappers
 * (`{ probability: 0.949 }`) while tests and hand-written specs use bare
 * booleans. The historical dogfood bug: `componentOptions[key] === true`
 * never matched a `{ probability }` wrapper, so decided
 * `list__has_toggle_checkbox` / `list__has_priority_badges` flags silently
 * dropped `checkbox`/`badge` from the install set. Both shapes read
 * identically now; a probability >= 0.5 means true.
 */
export function optionBool(
  answers: Readonly<Record<string, unknown>>,
  key: string,
  fallback = false,
): boolean {
  const raw = answers[key] as { readonly probability?: unknown } | boolean | undefined;
  if (typeof raw === "boolean") {
    return raw;
  }
  if (raw !== undefined && raw !== null && typeof raw === "object") {
    const probability = raw.probability;
    if (typeof probability === "number") {
      return probability >= 0.5;
    }
  }
  return fallback;
}

/**
 * Canonical CHOICE reader for decided component options (Task 10F STEP 1).
 * Accepts the raw `{ choice: "…" }` wrapper AND bare strings.
 */
export function optionChoice(
  answers: Readonly<Record<string, unknown>>,
  key: string,
  fallback = "",
): string {
  const raw = answers[key] as { readonly choice?: unknown } | string | undefined;
  if (typeof raw === "string") {
    return raw;
  }
  if (raw !== undefined && raw !== null && typeof raw === "object") {
    const choice = raw.choice;
    if (typeof choice === "string" && choice !== "") {
      return choice;
    }
  }
  return fallback;
}

/** The standard priority field synthesized for decided-but-unextracted badges. */
export const DEFAULT_PRIORITY_FIELD = {
  name: "priority",
  label: "Priority",
  kind: "enum",
  enumValues: ["low", "medium", "high"],
} as const;

/**
 * Synthesizes the standard `priority` enum field when a badge decision
 * (`list__has_priority_badges` / `list__has_enum_badge`) is TRUE but the
 * extracted spec carries NO enum field to badge with (Task 10F STEP 1).
 * Without this, `gemini-decision-2` decides priority badges (0.986) and the
 * pipeline renders none — the app contradicts the decision record. Idempotent:
 * an existing enum field wins, and a spec that already uses the
 * `priority` name (any kind) is left untouched (no duplicate identifier).
 */
export function synthesizeUiSpecFields(
  spec: FreeformUiSpec,
  componentOptions: Readonly<Record<string, unknown>>,
): FreeformUiSpec {
  const badgesDecided =
    optionBool(componentOptions, "list__has_priority_badges") ||
    optionBool(componentOptions, "list__has_enum_badge");
  if (!badgesDecided) {
    return spec;
  }
  const hasEnumField = spec.fields.some((field) => field.kind === "enum");
  if (hasEnumField) {
    return spec;
  }
  const nameTaken = spec.fields.some(
    (field) => field.name.toLowerCase() === DEFAULT_PRIORITY_FIELD.name,
  );
  if (nameTaken) {
    return spec;
  }
  return { ...spec, fields: [...spec.fields, { ...DEFAULT_PRIORITY_FIELD }] };
}

/** Input shape for the shared shadcn-derivation (tree subset). */
export interface ShadcnDerivationInput {
  readonly regions: readonly { readonly type: string }[];
  readonly outerSurface: string;
  readonly fields: readonly { readonly kind: string }[];
  /** Raw decision answers (`{probability}`/`{choice}` wrappers or bare values). */
  readonly componentOptions: Readonly<Record<string, unknown>>;
}

/**
 * SINGLE SOURCE OF TRUTH for the shadcn registry components a decided tree
 * needs (Task 10D STEP 4). Used by `buildDecidedUiTree` (what gets installed)
 * AND by the JSX emitter (what gets imported) — the two can never drift.
 */
export function deriveRequiredShadcnComponents(input: ShadcnDerivationInput): readonly string[] {
  const components = new Set<string>();
  const options = input.componentOptions;

  const regionTypes = new Set(input.regions.map((region) => region.type));
  const hasForm = regionTypes.has("form");
  const hasList = regionTypes.has("list") || regionTypes.has("table");
  const isTable = regionTypes.has("table");
  const hasStats = regionTypes.has("stats_bar");
  const hasTabs = regionTypes.has("filter_tabs");
  const hasEnumField = input.fields.some((field) => field.kind === "enum");
  const hasBoolField = input.fields.some((field) => field.kind === "boolean");
  // Task 10F STEP 1: read decided flags through the canonical wrapper-aware
  // readers — raw `{ probability }` answers previously never matched `=== true`.
  const hasToggle = hasList && !isTable && optionBool(options, "list__has_toggle_checkbox");
  const hasDelete = hasList && optionBool(options, "list__has_delete_button");
  const hasClearCompleted = hasList && hasToggle && hasStats;

  // Button: submit (form), per-row delete, or clear-completed.
  if (hasForm || hasDelete || hasClearCompleted) {
    components.add("button");
  }
  // Card surface wrapper + stats cards.
  if (input.outerSurface === "card" || hasStats) {
    components.add("card");
  }
  if (hasTabs) {
    components.add("tabs");
  }

  if (hasForm) {
    if (hasEnumField && optionBool(options, "form__has_enum_select", true)) {
      components.add("select");
    }
    if (optionChoice(options, "form__input_kind") === "textarea") {
      components.add("textarea");
    } else {
      components.add("input");
    }
    // Boolean form fields render a Checkbox (react_state + tanstack engines
    // both emit `<Checkbox checked onCheckedChange>` inside form.Field).
    if (hasBoolField) {
      components.add("checkbox");
    }
  }

  if (hasList && isTable) {
    components.add("table");
    if (optionBool(options, "table__has_selection")) {
      components.add("checkbox");
    }
    // The table search input is a real shadcn Input.
    if (optionBool(options, "table__has_search")) {
      components.add("input");
    }
  } else if (hasList && hasToggle) {
    components.add("checkbox");
  }
  // Badge: whenever the model decided priority/enum badges. `buildDecidedUiTree`
  // synthesizes the standard `priority` enum field when the extracted spec has
  // none, so the flag being true always implies a badgeable enum field here.
  if (
    hasList &&
    hasEnumField &&
    (optionBool(options, "list__has_enum_badge") ||
      optionBool(options, "list__has_priority_badges"))
  ) {
    components.add("badge");
  }

  return [...components].sort();
}

/** npm deps implied by the decided engine options. */
const ENGINE_DEPS: Readonly<Record<string, readonly string[]>> = {
  tanstack_form: ["@tanstack/react-form"],
  tanstack_table: ["@tanstack/react-table"],
};

/**
 * Merges the freeform spec, Pass 1 and Pass 2 answers into a validated
 * `DecidedUiTree`. Throws a typed error (via the Zod gate) when the decision
 * answers cannot form a compilable tree — callers surface it as a hard loop
 * failure, never as a silent default.
 */
export function buildDecidedUiTree(
  spec: FreeformUiSpec,
  pass1: Pass1Answers,
  pass2: Pass2Answers,
): DecidedUiTree {
  const allAnswers: Record<string, unknown> = { ...pass1.answers, ...pass2.answers };

  // Task 10F STEP 1: a decided priority/enum badge without an extracted enum
  // field synthesizes the standard `priority` field so the decided badges
  // ALWAYS have something to render. Task 10E STEP 1: the built-ins
  // (id/title/done/createdAt) are managed by the emitter itself — a spec that
  // lists them ("title", "done") must not reach the emitted Item type twice.
  const fields = dedupeReservedItemFields(synthesizeUiSpecFields(spec, allAnswers).fields);

  const requiredComponents = deriveRequiredShadcnComponents({
    regions: pass1.activeRegions.map((type) => ({ type })),
    outerSurface: pass1.outerSurface,
    fields,
    componentOptions: allAnswers,
  });

  const requiredDeps = new Set<string>(["zod"]);
  if (optionChoice(allAnswers, "form__engine") === "tanstack_form") {
    for (const dep of ENGINE_DEPS.tanstack_form ?? []) {
      requiredDeps.add(dep);
    }
  }
  if (pass1.activeRegions.includes("table")) {
    for (const dep of ENGINE_DEPS.tanstack_table ?? []) {
      requiredDeps.add(dep);
    }
  }

  const tree = DecidedUiTreeSchema.safeParse({
    appTitle: spec.appTitle,
    entityName: spec.entityName,
    heading: spec.heading,
    ...(spec.subtitle === undefined ? {} : { subtitle: spec.subtitle }),
    inputPlaceholder: spec.inputPlaceholder,
    submitLabel: spec.submitLabel,
    emptyStateText: spec.emptyStateText,
    fields,
    ...(spec.filterLabels === undefined ? {} : { filterLabels: spec.filterLabels }),
    layout: {
      rootShell: pass1.rootShell,
      outerSurface: pass1.outerSurface,
      maxWidth: pass1.maxWidth,
      hasHeader: pass1.hasHeader,
    },
    regions: pass1.activeRegions.map((type, index) => ({ index, type })),
    themeTokens: pickThemeTokens(allAnswers),
    componentOptions: allAnswers,
    requiredShadcnComponents: requiredComponents,
    requiredNpmDeps: [...requiredDeps].sort(),
  });

  if (!tree.success) {
    throw new Error(
      `Decided UI tree failed validation: ${tree.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return tree.data;
}

/** Extracts `@theme` token overrides from decided tailwind options. */
function pickThemeTokens(answers: Readonly<Record<string, unknown>>): Record<string, string> {
  const tokens: Record<string, string> = {};
  // Task 10F STEP 1: raw choice answers are `{ choice }` wrappers — a bare
  // `typeof === "string"` check never matched them and decided radius/mode
  // tokens silently never reached globals.css.
  const radius = optionChoice(answers, "tailwind__radius");
  if (radius.trim() !== "") {
    tokens["--radius"] = radius;
  }
  return tokens;
}
