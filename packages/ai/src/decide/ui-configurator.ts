import MiniSearch from "minisearch";
import {
  EXIT_CODES,
  OrionError,
  OrionUiCardBlueprintSchema,
  OrionUiTableBlueprintSchema,
  type DecisionQuestion,
} from "@orionstack/core";
import type { OrionUiCardBlueprint, OrionUiTableBlueprint } from "@orionstack/core";
import type { DecisionModelResolution } from "./resolve-model";
import { assertResolvedTierSupports } from "./resolve-model";
import { assertAdapterQuestionSupported } from "@orionstack/core";

/**
 * 2-stage UI configurator:
 *   Stage 1 — MiniSearch ranks the bounded archetype corpus (top 5).
 *   Stage 2 — ONE archetype choice + at most 6 override questions go through
 *             the bounded `decide()` call; explicit CLI flags always win.
 * The final blueprint parses through the core Zod schema, so invalid
 * compositions can never reach the compiler.
 */

export type UiSurface = "card" | "table";

/** Bounded archetype corpus — 5 archetypes, append-only by contract. */
export interface UiArchetype {
  readonly card: Pick<
    OrionUiCardBlueprint,
    "actions" | "font" | "gradient" | "mediaAspect" | "preset" | "radius"
  >;
  readonly description: string;
  readonly id: string;
  readonly keywords: readonly string[];
  readonly table: Pick<
    OrionUiTableBlueprint,
    "bulkActions" | "csvExport" | "preset" | "serverPagination"
  >;
}

export const UI_ARCHETYPES: readonly UiArchetype[] = [
  {
    card: {
      actions: ["read-more", "share"],
      font: "inter-tight",
      gradient: "warm-glass",
      mediaAspect: "16:9",
      preset: "apple-editorial",
      radius: "xl",
    },
    description: "Editorial Apple-style surface with warm glass gradient and large media.",
    id: "apple-editorial",
    keywords: [
      "apple",
      "editorial",
      "magazine",
      "warm",
      "glass",
      "story",
      "marketing",
      "hero",
      "brand",
    ],
    table: { bulkActions: false, csvExport: false, preset: "vercel-mono", serverPagination: true },
  },
  {
    card: {
      actions: ["bookmark"],
      font: "geist",
      gradient: "none",
      mediaAspect: "none",
      preset: "vercel-mono",
      radius: "md",
    },
    description: "Dense monochrome developer surface in the vercel-mono tradition.",
    id: "vercel-mono",
    keywords: [
      "vercel",
      "mono",
      "developer",
      "code",
      "cli",
      "minimal",
      "sharp",
      "dense",
      "terminal",
    ],
    table: { bulkActions: false, csvExport: false, preset: "vercel-mono", serverPagination: true },
  },
  {
    card: {
      actions: ["edit"],
      font: "geist",
      gradient: "cool-glass",
      mediaAspect: "none",
      preset: "linear-dark",
      radius: "lg",
    },
    description: "Dark cool-glass dashboard surface with edit-first actions.",
    id: "linear-dark",
    keywords: ["linear", "dark", "night", "dashboard", "cool", "glass", "productivity", "tracker"],
    table: { bulkActions: false, csvExport: false, preset: "vercel-mono", serverPagination: true },
  },
  {
    card: {
      actions: ["edit", "share"],
      font: "geist",
      gradient: "none",
      mediaAspect: "none",
      preset: "vercel-mono",
      radius: "md",
    },
    description: "Admin bulk-CRUD surface: heavy tables, exports, selection.",
    id: "admin-bulk-crud",
    keywords: [
      "admin",
      "bulk",
      "crud",
      "table",
      "export",
      "csv",
      "backoffice",
      "operations",
      "select",
    ],
    table: {
      bulkActions: true,
      csvExport: true,
      preset: "admin-bulk-crud",
      serverPagination: true,
    },
  },
  {
    card: {
      actions: ["read-more"],
      font: "mono",
      gradient: "none",
      mediaAspect: "none",
      preset: "vercel-mono",
      radius: "md",
    },
    description: "Compact list surface for dense monitoring and small rows.",
    id: "compact-list",
    keywords: ["compact", "list", "dense", "monitor", "small", "rows", "stream", "log", "feed"],
    table: { bulkActions: false, csvExport: false, preset: "compact-list", serverPagination: true },
  },
];

/** Stage-1 MiniSearch index (module-level: the corpus is immutable). */
const archetypeIndex = new MiniSearch({
  fields: ["description", "keywords"],
  storeFields: ["id"],
});
archetypeIndex.addAll(
  UI_ARCHETYPES.map((archetype) => ({
    description: archetype.description,
    id: archetype.id,
    keywords: archetype.keywords.join(" "),
  })),
);

/** Stage 1: rank archetypes, return at most 5 ids. */
export function searchArchetypes(prompt: string, limit = 5): string[] {
  const hits: { id: unknown }[] = archetypeIndex.search(prompt, { fuzzy: 0.2, prefix: true });
  const ranked = hits.slice(0, limit).map((hit) => String(hit.id));
  if (ranked.length === 0) {
    // Deterministic fallback: keyword containment over the corpus.
    const lower = prompt.toLowerCase();
    const scored = UI_ARCHETYPES.map((archetype) => ({
      hits: archetype.keywords.filter((word) => lower.includes(word)).length,
      id: archetype.id,
    }))
      .filter((entry) => entry.hits > 0)
      .sort((a, b) => b.hits - a.hits);
    return (scored.length > 0 ? scored.map((entry) => entry.id) : ["vercel-mono"]).slice(0, limit);
  }
  return ranked;
}

export interface UiConfigurationResult {
  readonly archetype: string;
  readonly blueprint: OrionUiCardBlueprint | OrionUiTableBlueprint;
  readonly mode: "decision-model" | "offline-heuristic";
  readonly overridesApplied: number;
  readonly rankedArchetypes: readonly string[];
}

export interface ConfigureUiComponentOptions {
  readonly surface: UiSurface;
  readonly name: string;
  readonly prompt: string;
  readonly resolution?: DecisionModelResolution;
  /** Explicit CLI flags — these WIN over any decided override. */
  readonly flags?: UiRawFlags;
}

/**
 * Raw caller-provided overrides. Deliberately loose (plain strings): the
 * compose step merges them and the core Zod schema is the LAST gate, so an
 * invalid flag value fails with `CONFIG_INVALID` instead of a type lie.
 */
interface UiRawFlags {
  readonly actions?: readonly string[];
  readonly bulkActions?: boolean;
  readonly columns?: readonly {
    readonly key: string;
    readonly label: string;
    readonly renderer?: string;
  }[];
  readonly csvExport?: boolean;
  readonly font?: string;
  readonly gradient?: string;
  readonly mediaAspect?: string;
  readonly preset?: string;
  readonly radius?: string;
  readonly rowActions?: readonly string[];
  readonly serverPagination?: boolean;
}

/** Offline keyword override tables (≤6 bounded decisions). */
function offlineCardOverrides(prompt: string): Record<string, unknown> {
  const lower = prompt.toLowerCase();
  const overrides: Record<string, unknown> = {};
  if (lower.includes("warm")) {
    overrides["gradient"] = "warm-glass";
  } else if (lower.includes("cool")) {
    overrides["gradient"] = "cool-glass";
  } else if (lower.includes("flat") || lower.includes("plain")) {
    overrides["gradient"] = "none";
  }
  if (lower.includes("mono") || lower.includes("code")) {
    overrides["font"] = "mono";
  }
  if (lower.includes("round") || lower.includes("pill") || lower.includes("soft")) {
    overrides["radius"] = "2xl";
  } else if (lower.includes("sharp") || lower.includes("square")) {
    overrides["radius"] = "md";
  }
  if (lower.includes("video") || lower.includes("image") || lower.includes("media")) {
    overrides["mediaAspect"] = "16:9";
  }
  return overrides;
}

function offlineTableOverrides(prompt: string): Record<string, unknown> {
  const lower = prompt.toLowerCase();
  const overrides: Record<string, unknown> = {};
  if (lower.includes("csv") || lower.includes("export")) {
    overrides["csvExport"] = true;
  }
  if (lower.includes("bulk") || lower.includes("select")) {
    overrides["bulkActions"] = true;
  }
  return overrides;
}

/** Builds the bounded stage-2 question set (1 archetype + ≤6 overrides). */
function buildStage2Questions(
  surface: UiSurface,
  ranked: readonly string[],
): { readonly orionQuestions: DecisionQuestion[]; readonly sdkQuestions: Record<string, unknown> } {
  const criteria: Record<string, string> = {};
  for (const id of ranked) {
    const archetype = UI_ARCHETYPES.find((entry) => entry.id === id);
    criteria[id] = archetype?.description ?? id;
  }
  const orionQuestions: DecisionQuestion[] = [
    {
      default: ranked[0],
      id: "archetype",
      options: ranked,
      prompt: "Pick the closest archetype.",
      type: "choice",
    },
  ];
  const sdkQuestions: Record<string, unknown> = {
    archetype: {
      criteria,
      instructions: "Pick the archetype closest to the prompt.",
      type: "choice",
    },
  };
  if (surface === "card") {
    const cardOverrides: DecisionQuestion[] = [
      {
        default: "warm-glass",
        id: "gradient",
        options: ["none", "warm-glass", "cool-glass"],
        prompt: "Gradient accent?",
        type: "choice",
      },
      {
        default: "geist",
        id: "font",
        options: ["geist", "inter-tight", "mono"],
        prompt: "Font pairing?",
        type: "choice",
      },
      {
        default: "md",
        id: "radius",
        options: ["md", "lg", "xl", "2xl"],
        prompt: "Corner radius?",
        type: "choice",
      },
      {
        default: "none",
        id: "mediaAspect",
        options: ["none", "16:9", "4:3", "1:1"],
        prompt: "Media aspect?",
        type: "choice",
      },
    ];
    orionQuestions.push(...cardOverrides);
    sdkQuestions["gradient"] = {
      criteria: { none: "flat", "cool-glass": "cool tint", "warm-glass": "warm tint" },
      type: "choice",
    };
    sdkQuestions["font"] = {
      criteria: { geist: "default sans", mono: "monospace", "inter-tight": "tight editorial" },
      type: "choice",
    };
    sdkQuestions["radius"] = {
      criteria: { "2xl": "pill", lg: "large", md: "default", xl: "extra large" },
      type: "choice",
    };
    sdkQuestions["mediaAspect"] = {
      criteria: { "1:1": "square", "16:9": "wide", "4:3": "classic", none: "no media" },
      type: "choice",
    };
  } else {
    const tableOverrides: DecisionQuestion[] = [
      { default: false, id: "csvExport", prompt: "Add CSV export?", type: "boolean" },
      { default: false, id: "bulkActions", prompt: "Add bulk row selection?", type: "boolean" },
    ];
    orionQuestions.push(...tableOverrides);
    sdkQuestions["csvExport"] = {
      criteria: { false: "no export", true: "export button" },
      type: "boolean",
    };
    sdkQuestions["bulkActions"] = {
      criteria: { false: "single row ops", true: "select-all + bulk bar" },
      type: "boolean",
    };
  }
  return { orionQuestions, sdkQuestions };
}

/** Applies decided/overridden values to the archetype base, then Zod-parses. */
function composeBlueprint(
  surface: UiSurface,
  name: string,
  archetypeId: string,
  overrides: Record<string, unknown>,
  flags: ConfigureUiComponentOptions["flags"],
): OrionUiCardBlueprint | OrionUiTableBlueprint {
  const archetype =
    UI_ARCHETYPES.find((entry) => entry.id === archetypeId) ?? (UI_ARCHETYPES[1] as UiArchetype);
  if (surface === "card") {
    const base = { ...archetype.card } as OrionUiCardBlueprint;
    for (const key of ["gradient", "font", "radius", "mediaAspect"] as const) {
      const decided = overrides[key];
      if (typeof decided === "string") {
        (base as Record<string, unknown>)[key] = decided;
      }
    }
    const merged = {
      ...base,
      ...(flags?.gradient === undefined ? {} : { gradient: flags.gradient }),
      ...(flags?.font === undefined ? {} : { font: flags.font }),
      ...(flags?.radius === undefined ? {} : { radius: flags.radius }),
      ...(flags?.mediaAspect === undefined ? {} : { mediaAspect: flags.mediaAspect }),
      ...(flags?.preset === undefined ? {} : { preset: flags.preset }),
      ...(flags?.actions === undefined ? {} : { actions: flags.actions }),
      kind: "ui.card",
      name,
    };
    const parsed = OrionUiCardBlueprintSchema.safeParse(merged);
    if (!parsed.success) {
      throw new OrionError(
        `ui.card blueprint invalid after AI configuration: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
        {
          code: "CONFIG_INVALID",
          details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) },
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        },
      );
    }
    return parsed.data;
  }
  const base = { ...archetype.table } as OrionUiTableBlueprint;
  for (const key of ["csvExport", "bulkActions"] as const) {
    const decided = overrides[key];
    if (typeof decided === "boolean") {
      base[key] = decided;
    }
  }
  const merged = {
    ...base,
    ...(flags?.csvExport === undefined ? {} : { csvExport: flags.csvExport }),
    ...(flags?.bulkActions === undefined ? {} : { bulkActions: flags.bulkActions }),
    ...(flags?.preset === undefined ? {} : { preset: flags.preset }),
    ...(flags?.serverPagination === undefined ? {} : { serverPagination: flags.serverPagination }),
    columns: flags?.columns ?? [{ key: "id", label: "Id", renderer: "mono" as const }],
    rowActions: flags?.rowActions ?? [],
    kind: "ui.table",
    name,
  };
  const parsed = OrionUiTableBlueprintSchema.safeParse(merged);
  if (!parsed.success) {
    throw new OrionError(
      `ui.table blueprint invalid after AI configuration: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      {
        code: "CONFIG_INVALID",
        details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      },
    );
  }
  return parsed.data;
}

/**
 * Configures a UI surface from the prompt (bounded 2-stage flow).
 */
export async function configureUiComponent(
  options: ConfigureUiComponentOptions,
): Promise<UiConfigurationResult> {
  const ranked = searchArchetypes(options.prompt);
  const resolution = options.resolution;
  const baseArchetype = ranked[0] ?? "vercel-mono";
  let archetypeId = baseArchetype;
  let overrides: Record<string, unknown> = {};
  let mode: "decision-model" | "offline-heuristic" = "offline-heuristic";

  const { orionQuestions, sdkQuestions } = buildStage2Questions(options.surface, ranked);

  if (resolution?.model !== undefined) {
    // Contract gates BEFORE the decide call: no box on the adapter tier,
    // and the question set stays bounded (1 archetype + ≤6 overrides).
    assertAdapterQuestionSupported(
      resolution.tier === "offline" ? "mock-or-heuristic" : resolution.tier,
      orionQuestions,
    );
    assertResolvedTierSupports(resolution, orionQuestions);
    const decision = await experimentalDecideSafely({
      model: resolution.model,
      questions: sdkQuestions,
      state: [
        { type: "json", value: { prompt: options.prompt, ranked, surface: options.surface } },
      ],
    });
    mode = "decision-model";
    const archetypeAnswer = decision["archetype"];
    if (
      typeof archetypeAnswer === "object" &&
      archetypeAnswer !== null &&
      "choice" in archetypeAnswer &&
      typeof (archetypeAnswer as { choice?: unknown }).choice === "string" &&
      ranked.includes((archetypeAnswer as unknown as { choice: string }).choice)
    ) {
      archetypeId = (archetypeAnswer as unknown as { choice: string }).choice;
    }
    for (const [id, answer] of Object.entries(decision)) {
      if (id === "archetype") {
        continue;
      }
      if (typeof answer === "object" && answer !== null && "type" in answer) {
        if ((answer as { type: string }).type === "choice") {
          overrides[id] = (answer as unknown as { choice: string }).choice;
        } else if ((answer as { type: string }).type === "boolean") {
          overrides[id] = (answer as unknown as { probability: number }).probability >= 0.5;
        }
      }
    }
  } else {
    overrides =
      options.surface === "card"
        ? offlineCardOverrides(options.prompt)
        : offlineTableOverrides(options.prompt);
  }

  const blueprint = composeBlueprint(
    options.surface,
    options.name,
    archetypeId,
    overrides,
    options.flags,
  );
  const overrideCount = Object.keys(overrides).length;
  return {
    archetype: archetypeId,
    blueprint,
    mode,
    overridesApplied: overrideCount,
    rankedArchetypes: ranked,
  };
}

/** Thin typed wrapper so the decide import stays in one place. */
async function experimentalDecideSafely(options: {
  readonly model: NonNullable<DecisionModelResolution["model"]>;
  readonly questions: Record<string, unknown>;
  readonly state: readonly { readonly type: "json"; readonly value: unknown }[];
}): Promise<Readonly<Record<string, unknown>>> {
  try {
    const { experimental_decide } = await import("ai");
    const decision = await experimental_decide({
      model: options.model,
      questions: options.questions as Parameters<typeof experimental_decide>["0"]["questions"],
      state: options.state as unknown as Parameters<typeof experimental_decide>["0"]["state"],
    });
    return decision.answers;
  } catch (cause) {
    throw new OrionError("ui prompt configuration failed via the decision model.", {
      cause,
      code: "DECISION_MODEL_ERROR",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "Retry without --prompt to use deterministic offline mode.",
    });
  }
}
