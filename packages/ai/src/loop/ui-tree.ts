import { z } from "zod";
import type { FreeformUiSpec } from "../extract/freeform-extractor";
import type { RegionType } from "./grammar";

/**
 * The decided UI tree — the validated, serializable IR that sits between the
 * decision answers and the deterministic JSX emitter (Task 10B STEP 3).
 *
 * `buildDecidedUiTree` merges `(FreeformUiSpec, Pass1Answers, Pass2Answers)`
 * into a `DecidedUiTree` with the exact `requiredShadcnComponents` and
 * `requiredNpmDeps` the compiler must satisfy. Everything here is plain
 * data: the emitter never re-derives decisions.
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
  readonly regionCount: number;
  readonly activeRegions: readonly RegionType[];
  /** All Pass 1 answers (structural + reflected) by key. */
  readonly answers: Readonly<Record<string, unknown>>;
}

/** The Pass 2 answers for the active regions. */
export interface Pass2Answers {
  readonly answers: Readonly<Record<string, unknown>>;
}

/** shadcn components implied by each region type. */
const REGION_COMPONENTS: Record<(typeof REGION_KINDS)[number], readonly string[]> = {
  header: [],
  form: ["input", "textarea", "select"],
  filter_tabs: ["tabs"],
  list: ["checkbox", "badge"],
  table: ["table", "checkbox"],
  stats_bar: ["card"],
  footer: [],
  other: [],
};

/** npm deps implied by the decided engine options. */
const ENGINE_DEPS: Readonly<Record<string, readonly string[]>> = {
  tanstack_form: ["@tanstack/react-form"],
  tanstack_table: ["@tanstack/react-table"],
};

/**
 * Merges the freeform spec, Pass 1 and Pass 2 answers into a validated
 * `DecidedUiTree`. Throws a typed OrionError (via the Zod gate) when the
 * decision answers cannot form a compilable tree — callers surface it as a
 * hard loop failure, never as a silent default.
 */
export function buildDecidedUiTree(
  spec: FreeformUiSpec,
  pass1: Pass1Answers,
  pass2: Pass2Answers,
): DecidedUiTree {
  const allAnswers: Record<string, unknown> = { ...pass1.answers, ...pass2.answers };

  const requiredComponents = new Set<string>(["button"]);
  const requiredDeps = new Set<string>(["zod"]);
  for (const region of pass1.activeRegions) {
    for (const component of REGION_COMPONENTS[region] ?? []) {
      requiredComponents.add(component);
    }
  }
  // A card outer surface emits real Card markup — the component must ship
  // with it (Task 10C live fix: emitted imports must always be installable).
  if (pass1.outerSurface === "card") {
    requiredComponents.add("card");
  }
  if (allAnswers["form__engine"] === "tanstack_form") {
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
    fields: spec.fields,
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
    requiredShadcnComponents: [...requiredComponents].sort(),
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
  const radius = answers["tailwind__radius"];
  if (typeof radius === "string" && radius.trim() !== "") {
    tokens["--radius"] = radius;
  }
  return tokens;
}
