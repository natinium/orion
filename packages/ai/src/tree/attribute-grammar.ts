import { z } from "zod";
import type { WorkerDecisionBus } from "@orionstack/core";
import type { FreeformUiField, FreeformUiSpec } from "../extract/freeform-extractor";
import type { NarrowedCatalogCandidate } from "@orionstack/adapters";
import { optionBool, optionChoice } from "../decide/answers";

/**
 * Attribute-Grammar UI tree (Task 11C STEP 2) — the UNIVERSAL, DOMAIN-
 * AGNOSTIC structural grammar that replaces the retired POC Todo booleans.
 *
 * Wave 1 (page & routing, coalesced): the Path A/B switch + shell/surface/
 * collection shape + the upstream shadcn catalog component scan.
 * Wave 2 (parallel sibling containers): each legal container (Header, Form,
 * FilterBar, Collection, Stats) expands CONCURRENTLY through the coalesced
 * bus, asking only generic structural questions grounded in the SELECTED
 * components. Presentation (toggles/badges/selects/deletes) is derived from
 * the DECIDED CATALOG COMPONENTS — never from hardcoded domain concepts.
 */

/** The Path A/B switch threshold (`grammar__path_covered`). */
export const PATH_A_COVERAGE_THRESHOLD = 0.7;

/** Shell layout choices (generic, domain-agnostic). */
export const SHELL_LAYOUTS = [
  "centered_container",
  "top_stack",
  "sidebar_workspace",
  "split_panel",
  "other",
] as const;

/** Outer surface choices. */
export const SURFACES = ["card", "bordered_panel", "plain", "other"] as const;

/** Collection view shapes — pure generic views, NOT domain concepts. */
export const COLLECTION_VIEWS = ["row_list", "data_table", "card_grid", "none", "other"] as const;

/** Form engine choices. */
export const FORM_ENGINES = ["react_state", "tanstack_form"] as const;

/** Form layout choices. */
export const FORM_LAYOUTS = ["inline_row", "stacked_col"] as const;

/** Status-state label families for the boolean filter-tab plan (Task 11I FIX 4). */
const ACTIVE_LABEL_RE = /active|open|todo|pending/i;
const COMPLETED_LABEL_RE = /completed|done|closed|finished/i;

/** The validated attribute-grammar UI tree (Path A AND Path B). */
export const AttributeUiTreeSchema = z.object({
  mode: z.enum(["path_a", "path_b"]),
  entityName: z.string().min(1),
  heading: z.string().min(1),
  subtitle: z.string().optional(),
  inputPlaceholder: z.string(),
  submitLabel: z.string(),
  emptyStateText: z.string(),
  /** Generic fields straight from the FreeformUiSpec — drives ALL rendering. */
  fields: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      kind: z.enum(["text", "boolean", "enum"]),
      enumValues: z.array(z.string()).optional(),
    }),
  ),
  filterLabels: z.array(z.string()),
  shell: z.enum(SHELL_LAYOUTS),
  surface: z.enum(SURFACES),
  maxWidth: z.enum(["sm", "md", "lg", "xl", "full"]),
  hasHeader: z.boolean(),
  hasForm: z.boolean(),
  hasFilterTabs: z.boolean(),
  hasStats: z.boolean(),
  collectionView: z.enum(COLLECTION_VIEWS),
  /** Presentation derived from the DECIDED components — never booleans. */
  selectedShadcnComponents: z.array(z.string()),
  requiredNpmDeps: z.array(z.string()),
  darkMode: z.enum(["dark", "light"]),
  themeTokens: z.record(z.string(), z.string()),
  formEngine: z.enum(FORM_ENGINES).optional(),
  formLayout: z.enum(FORM_LAYOUTS).optional(),
  /** Path B diagnostics: why the generic grammar did not cover the request. */
  pathBReason: z.string().optional(),
  /** Every raw decision answer by key (telemetry + --json decisions). */
  answers: z.record(z.string(), z.unknown()),
});

export type AttributeUiTree = z.infer<typeof AttributeUiTreeSchema>;

/** Top-down inherited context handed to every container expansion. */
export interface InheritedNodeContext {
  readonly entityName: string;
  readonly spec: FreeformUiSpec;
  readonly selectedShadcnComponents: readonly string[];
  readonly prompt: string;
  readonly availableBindings: readonly [
    "items",
    "addItem",
    "toggleBooleanField",
    "removeItem",
    "activeFilter",
    "setActiveFilter",
  ];
}

/** Bottom-up synthesized container result (internal). */
interface SynthesizedContainer {
  readonly id: string;
  readonly hasForm: boolean;
  readonly hasFilterTabs: boolean;
  readonly hasStats: boolean;
  readonly formEngine: "react_state" | "tanstack_form" | undefined;
  readonly formLayout: "inline_row" | "stacked_col" | undefined;
  readonly answers: Record<string, unknown>;
}

/** Options for the attribute-grammar expansion. */
export interface ExpandAttributeUiTreeOptions {
  readonly prompt: string;
  readonly spec: FreeformUiSpec;
  /** The narrowed upstream catalog candidates (Task 11C STEP 1). */
  readonly catalogCandidates: readonly NarrowedCatalogCandidate[];
  /** The coalesced decision bus (Wave 1 + Wave 2 + every worker share it). */
  readonly decisionBus: WorkerDecisionBus;
  readonly darkMode?: "dark" | "light";
  readonly themeTokens?: Readonly<Record<string, string>>;
  readonly entityName?: string;
}

/**
 * Expands the attribute-grammar UI tree from the request. Wave 1 runs the
 * Path A/B switch + shell/surface/collection + the catalog scan in ONE
 * coalesced batch; Wave 2 expands the legal containers in parallel.
 */
export async function expandAttributeUiTree(
  options: ExpandAttributeUiTreeOptions,
): Promise<AttributeUiTree> {
  const spec = options.spec;
  const entityName = options.entityName ?? spec.entityName;
  const prompt = `${options.prompt} ${spec.heading ?? ""} ${spec.subtitle ?? ""}`.trim();

  // ── Wave 1: page & routing (ALL questions coalesce into few calls) ────
  const pathCovered = options.decisionBus.ask({
    key: "grammar__path_covered",
    kind: "boolean",
    instructions:
      "Can standard form, collection/list, data-table, filter, card, and stats containers " +
      "satisfy all requested UI behavior without custom canvas drawing, drag-and-drop physics, " +
      "3D graphics, or bespoke multi-step wizards?",
  });
  const shell = options.decisionBus.ask({
    key: "grammar__shell_layout",
    kind: "choice",
    instructions: "Which page shell layout best fits the request?",
    options: [...SHELL_LAYOUTS],
  });
  const surface = options.decisionBus.ask({
    key: "grammar__surface",
    kind: "choice",
    instructions: "Which outer surface should wrap the page content?",
    options: [...SURFACES],
  });
  const collectionView = options.decisionBus.ask({
    key: "grammar__collection_view",
    kind: "choice",
    instructions: "Which generic collection view best presents the request's items?",
    options: [...COLLECTION_VIEWS],
  });
  const catalogQuestions = options.catalogCandidates.map((candidate) =>
    options.decisionBus.ask({
      key: candidate.key,
      kind: "boolean",
      instructions: `Should this UI use the shadcn "${candidate.name}" component? ${candidate.description}`,
    }),
  );
  const wave1 = await Promise.all([
    pathCovered,
    shell,
    surface,
    collectionView,
    ...catalogQuestions,
  ]);
  const [pathAnswer, shellAnswer, surfaceAnswer, collectionAnswer, ...cmpAnswers] = wave1;

  const answers: Record<string, unknown> = {};
  for (const answer of wave1) {
    answers[answer.key] = answer.answer;
  }

  // Selected components: every catalog component the model picked TRUE.
  const selectedShadcnComponents = options.catalogCandidates
    .filter((candidate, index) => {
      const answer = cmpAnswers[index];
      return (
        answer !== undefined && optionBool({ [candidate.key]: answer.answer }, candidate.key, false)
      );
    })
    .map((candidate) => candidate.name);

  const pathCoveredProbability = optionBool(
    { grammar__path_covered: pathAnswer.answer },
    "grammar__path_covered",
    false,
  )
    ? Math.max(0.71, readProbability(pathAnswer))
    : readProbability(pathAnswer);
  const mode: "path_a" | "path_b" =
    pathCoveredProbability >= PATH_A_COVERAGE_THRESHOLD ? "path_a" : "path_b";

  // Presentation derives from the DECIDED components (never booleans).
  const has = (name: string): boolean => selectedShadcnComponents.includes(name);
  const shellValue = clampChoice(shellAnswer, SHELL_LAYOUTS, "centered_container");
  // Task 11G BUG 2: the decided Card IS the workspace container — a catalog
  // "card" pick forces the card surface (the dogfood rendered a plain
  // bordered div while Card sat unused). A card surface WITHOUT the decided
  // component demotes to a bordered panel so the emitter never emits
  // `<Card>` JSX for an undecided component.
  const surfaceAnswerValue = clampChoice(surfaceAnswer, SURFACES, "card");
  const surfaceValue = has("card")
    ? "card"
    : surfaceAnswerValue === "card"
      ? "bordered_panel"
      : surfaceAnswerValue;
  const collectionViewValue = clampChoice(
    collectionAnswer,
    COLLECTION_VIEWS,
    spec.fields.length > 0 ? "row_list" : "none",
  );

  // ── Task 11G BUG 2 — field synthesis for the domain-agnostic emitter ────
  // The Path A emitter renders ONLY from `fields[]` (the retired 10E
  // hardcoded title/done emission is gone), so a spec that omits them would
  // emit NO primary input and NO toggle. Two deterministic synth rules:
  // 1. no text field in a list/form context → synthesize the primary text.
  // 2. checkbox decided (or completion-status filter labels) but no boolean
  //    field → synthesize the completion toggle.
  const isCompletionStatusLabel = (label: string): boolean =>
    /active|open|todo|pending|completed|done|closed|finished/i.test(label);
  const wantsItemSurface = spec.fields.length > 0 || collectionViewValue !== "none";
  const synthesizedFields: FreeformUiField[] = [
    ...(!wantsItemSurface || spec.fields.some((field) => field.kind === "text")
      ? []
      : [{ name: "title", label: "Title", kind: "text" as const }]),
    ...spec.fields,
    ...(!wantsItemSurface ||
    spec.fields.some((field) => field.kind === "boolean") ||
    !(has("checkbox") || (spec.filterLabels ?? []).some(isCompletionStatusLabel))
      ? []
      : [{ name: "done", label: "Completed", kind: "boolean" as const }]),
  ];

  // ── Wave 2: parallel sibling container expansion (Path A only) ────────
  const hasForm = synthesizedFields.length > 0 && collectionViewValue !== "none";
  const containerContext: InheritedNodeContext = {
    entityName,
    spec,
    selectedShadcnComponents,
    prompt,
    availableBindings: [
      "items",
      "addItem",
      "toggleBooleanField",
      "removeItem",
      "activeFilter",
      "setActiveFilter",
    ],
  };
  const containers = await expandContainers({
    context: containerContext,
    decisionBus: options.decisionBus,
    hasForm,
    collectionView: collectionViewValue,
    hasCard: has("card"),
    hasTabs: has("tabs"),
  });

  const specFilterLabels = spec.filterLabels ?? [];
  const hasFilterTabs = containers.hasFilterTabs && has("tabs") && specFilterLabels.length > 0;

  // Task 11I FIX 4 — the tree's filterLabels mirror EXACTLY the tabs the
  // emitter will render (the `decisions` summary rides this field). When a
  // boolean field pairs with status-state labels, the resolved status trio
  // is the tab set; otherwise an enum field renders its ACTUAL values with
  // matched labels (unmatched spec labels would be dead metadata); with
  // NEITHER, no filter can work — tabs are dropped entirely.
  const allLabel = specFilterLabels.find((label) => label.trim().toLowerCase() === "all") ?? "All";
  const hasActiveLabel = specFilterLabels.some(
    (label) => label.trim().toLowerCase() !== "all" && ACTIVE_LABEL_RE.test(label),
  );
  const hasCompletedLabel = specFilterLabels.some(
    (label) => label.trim().toLowerCase() !== "all" && COMPLETED_LABEL_RE.test(label),
  );
  const booleanFieldForTabs = synthesizedFields.find((field) => field.kind === "boolean");
  const enumFieldForTabs = synthesizedFields.find(
    (field) => field.kind === "enum" && (field.enumValues?.length ?? 0) > 0,
  );
  let filterLabels: string[] = [];
  if (hasFilterTabs && booleanFieldForTabs !== undefined && hasActiveLabel && hasCompletedLabel) {
    filterLabels = [
      allLabel,
      specFilterLabels.find((label) => ACTIVE_LABEL_RE.test(label)) ?? "Active",
      specFilterLabels.find((label) => COMPLETED_LABEL_RE.test(label)) ?? "Completed",
    ];
  } else if (hasFilterTabs && enumFieldForTabs !== undefined) {
    filterLabels = [
      allLabel,
      ...(enumFieldForTabs.enumValues ?? []).map(
        (value) =>
          specFilterLabels.find((label) => label.trim().toLowerCase() === value.toLowerCase()) ??
          value,
      ),
    ];
  }
  const hasRenderableFilterTabs = hasFilterTabs && filterLabels.length > 1;
  const requiredNpmDeps = new Set<string>();
  if (containers.formEngine === "tanstack_form") {
    requiredNpmDeps.add("@tanstack/react-form");
  }
  if (collectionViewValue === "data_table") {
    requiredNpmDeps.add("@tanstack/react-table");
  }

  const tree: AttributeUiTree = {
    mode,
    entityName,
    heading: spec.heading,
    ...(spec.subtitle === undefined ? {} : { subtitle: spec.subtitle }),
    inputPlaceholder: spec.inputPlaceholder,
    submitLabel: spec.submitLabel,
    emptyStateText: spec.emptyStateText,
    fields: synthesizedFields.map((field) => ({
      name: field.name,
      label: field.label,
      kind: field.kind,
      ...(field.enumValues === undefined ? {} : { enumValues: [...field.enumValues] }),
    })),
    filterLabels,
    shell: shellValue,
    surface: surfaceValue,
    maxWidth: "lg",
    hasHeader: true,
    hasForm,
    hasFilterTabs: hasRenderableFilterTabs,
    hasStats: containers.hasStats,
    collectionView: collectionViewValue,
    selectedShadcnComponents,
    requiredNpmDeps: [...requiredNpmDeps],
    darkMode: options.darkMode ?? readTailwindMode(answers, options),
    themeTokens: { ...(options.themeTokens ?? {}) },
    ...(containers.formEngine === undefined ? {} : { formEngine: containers.formEngine }),
    ...(containers.formLayout === undefined ? {} : { formLayout: containers.formLayout }),
    ...(mode === "path_b"
      ? {
          pathBReason:
            pathCoveredProbability < PATH_A_COVERAGE_THRESHOLD
              ? `path coverage ${pathCoveredProbability.toFixed(2)} < ${PATH_A_COVERAGE_THRESHOLD}`
              : "mode decided path_b",
        }
      : {}),
    answers: { ...answers, ...containers.answers },
  };
  return AttributeUiTreeSchema.parse(tree);
}

/** Reads the calibrated confidence as a coverage probability proxy. */
function readProbability(answer: { answer: unknown; confidence: number }): number {
  const raw = answer.answer as { probability?: unknown } | undefined;
  if (raw !== undefined && raw !== null && typeof raw === "object") {
    if (typeof raw.probability === "number") {
      return raw.probability;
    }
  }
  return answer.confidence;
}

/**
 * Reads the decided `tailwind__mode` from the raw answers map — the
 * style-theme worker asks it through the coalesced bus (Task 11F BUG 2).
 */
function readTailwindMode(
  answers: Readonly<Record<string, unknown>>,
  options: ExpandAttributeUiTreeOptions,
): "dark" | "light" {
  const raw = answers["tailwind__mode"];
  if (typeof raw === "object" && raw !== null && "choice" in (raw as Record<string, unknown>)) {
    const choice = (raw as Record<string, unknown>)["choice"];
    if (choice === "light") return "light";
  }
  if (raw === "light") return "light";
  // The caller-supplied darkMode option is the fallback.
  return options.darkMode ?? "dark";
}

/** Clamps a choice answer into the legal value list (wrapper-aware). */
function clampChoice<T extends readonly string[]>(
  answer: { answer: unknown; confidence: number },
  legal: T,
  fallback: T[number],
): T[number] {
  const value = optionChoice({ answer: answer.answer }, "answer", fallback);
  return (legal as readonly string[]).includes(value) ? (value as T[number]) : fallback;
}

/** Expands the legal containers CONCURRENTLY (Wave 2). */
async function expandContainers(options: {
  readonly context: InheritedNodeContext;
  readonly decisionBus: WorkerDecisionBus;
  readonly hasForm: boolean;
  readonly collectionView: string;
  readonly hasCard: boolean;
  readonly hasTabs: boolean;
}): Promise<SynthesizedContainer> {
  const questions: Promise<{ key: string; answer: unknown; confidence: number }>[] = [];
  if (options.hasForm) {
    questions.push(
      options.decisionBus.ask({
        key: "form__engine",
        kind: "choice",
        instructions: "Which form engine should the add-item form use?",
        options: [...FORM_ENGINES],
      }),
      options.decisionBus.ask({
        key: "form__layout",
        kind: "choice",
        instructions: "How should the form fields be laid out?",
        options: [...FORM_LAYOUTS],
      }),
    );
  }
  if (options.hasTabs) {
    questions.push(
      options.decisionBus.ask({
        key: "filter__visible",
        kind: "boolean",
        instructions: "Should the page show a filter bar of status tabs above the collection?",
      }),
    );
  }
  if (options.hasCard && options.collectionView !== "none") {
    questions.push(
      options.decisionBus.ask({
        key: "stats__show_counts",
        kind: "boolean",
        instructions: "Should the page show a small summary stats bar with item counts?",
      }),
    );
  }
  const results = await Promise.all(questions);
  const answers: Record<string, unknown> = {};
  for (const answer of results) {
    answers[answer.key] = answer.answer;
  }
  const formEngine =
    options.hasForm && results.length > 0
      ? (clampChoice(
          results[0] as { answer: unknown; confidence: number },
          FORM_ENGINES,
          "react_state",
        ) as "react_state" | "tanstack_form")
      : undefined;
  const formLayout =
    options.hasForm && results.length > 1
      ? (clampChoice(
          results[1] as { answer: unknown; confidence: number },
          FORM_LAYOUTS,
          "inline_row",
        ) as "inline_row" | "stacked_col")
      : undefined;
  const hasFilterTabs = options.hasTabs
    ? optionBool({ filter__visible: answers["filter__visible"] }, "filter__visible", false)
    : false;
  const hasStats =
    options.hasCard && options.collectionView !== "none"
      ? optionBool(
          { stats__show_counts: answers["stats__show_counts"] },
          "stats__show_counts",
          false,
        )
      : false;
  return {
    id: "containers",
    hasForm: options.hasForm,
    hasFilterTabs,
    hasStats,
    formEngine,
    formLayout,
    answers,
  };
}
