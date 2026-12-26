import type { Experimental_ExtractionModelV4 } from "@ai-sdk/provider";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { experimental_extract } from "ai";
import { z } from "zod";

/**
 * Freeform UI-spec extractor (Task 10B STEP 2).
 *
 * When the calling harness did NOT supply `--spec`, the natural-language
 * prompt is distilled into a typed `FreeformUiSpec` via a REAL
 * `experimental_extract` call against the configured extraction model
 * (default `gemini-3.5-flash` — `gemini-2.5-flash` is retired for new
 * Google API users, verified live 2026-12-24).
 * The extraction model only fills flat scalar/list fields (the AI SDK v4
 * extraction field set has no object/boolean variants) — the structured
 * `fields` array is extracted as a strict-JSON text field and validated by
 * Zod so nothing unverifiable reaches the compiler.
 */

/** One freeform entity field distilled from the prompt. */
export interface FreeformUiField {
  readonly name: string;
  readonly label: string;
  readonly kind: "text" | "boolean" | "enum";
  readonly enumValues?: readonly string[];
}

/** The typed UI specification extracted from a freeform prompt. */
export interface FreeformUiSpec {
  readonly appTitle: string;
  readonly entityName: string;
  readonly heading: string;
  readonly subtitle?: string;
  readonly inputPlaceholder: string;
  readonly submitLabel: string;
  readonly emptyStateText: string;
  readonly fields: readonly FreeformUiField[];
  readonly filterLabels?: readonly string[];
}

const FIELD_KINDS = ["text", "boolean", "enum"] as const;

/** Zod gate for one entity field (enum kinds must carry values). */
const FreeformUiFieldSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-z][a-zA-Z0-9_]*$/, "field name must be a valid TypeScript identifier"),
  label: z.string().min(1),
  kind: z.enum(FIELD_KINDS),
  enumValues: z.array(z.string().min(1)).min(1).optional(),
});

/** Zod gate for the whole freeform spec. */
export const FreeformUiSpecSchema = z.object({
  appTitle: z.string().min(1).max(80),
  entityName: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z][a-zA-Z0-9_]*$/, "entityName must be a valid TypeScript identifier"),
  heading: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  inputPlaceholder: z.string().min(1).max(120),
  submitLabel: z.string().min(1).max(40),
  emptyStateText: z.string().min(1).max(160),
  fields: z.array(FreeformUiFieldSchema).min(0).max(12),
  filterLabels: z.array(z.string().min(1).max(24)).max(6).optional(),
});

/** Fields array is extracted as one strict-JSON text blob. */
const FIELDS_JSON_FIELD = "fieldsJson";

/** Local structural mirror of the provider extraction field union. */
type ExtractionFieldShape =
  | { readonly type: "text"; readonly instructions?: string | null }
  | { readonly type: "list"; readonly items: "text"; readonly instructions?: string | null };

/** The AI SDK extraction field set for one call (flat scalars + lists). */
function buildExtractionFields(): Record<string, ExtractionFieldShape> {
  return {
    appTitle: {
      type: "text",
      instructions: "Short application title shown in the header.",
    },
    entityName: {
      type: "text",
      instructions:
        "Lowercase camelCase singular identifier of the main entity (e.g. 'todo', 'invoice').",
    },
    heading: { type: "text", instructions: "Main page heading." },
    subtitle: { type: "text", instructions: "One-line subtitle under the heading, or empty." },
    inputPlaceholder: { type: "text", instructions: "Placeholder of the primary text input." },
    submitLabel: { type: "text", instructions: "Label of the primary submit button." },
    emptyStateText: { type: "text", instructions: "Text shown when the list has zero items." },
    filterLabels: {
      type: "list",
      items: "text",
      instructions: "Filter tab labels when the user asked for filtering, else empty.",
    },
    [FIELDS_JSON_FIELD]: {
      type: "text",
      instructions:
        "Strict JSON array of EXTRA custom entity fields ONLY. The built-in item " +
        "properties id, title (primary text), done (toggle state) and createdAt are managed " +
        'by the pipeline automatically — NEVER list them here (a "title" or "done" entry ' +
        "would duplicate the emitted type). Example for a todo app with priorities: " +
        '[{"name":"priority","label":"Priority","kind":"enum","enumValues":["low","medium","high"]}]. ' +
        "When the prompt mentions priority/status/category badges or filter chips, extract " +
        "that classification as an enum field with its concrete values. When the prompt " +
        "mentions no custom fields at all, return []. " +
        "kind is one of text|boolean|enum; enumValues required for enum. Return ONLY the JSON array.",
    },
  };
}

/** Reads one extracted value, treating null as a hard extraction failure. */
function requireValue(answers: Record<string, { value: unknown }>, name: string): unknown {
  const answer = answers[name];
  if (answer === undefined || answer.value === null || answer.value === undefined) {
    throw new OrionError(`Extraction could not determine "${name}" from the prompt.`, {
      code: "EXTRACT_INCOMPLETE",
      details: { field: name },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "orion build --spec <file.json>",
    });
  }
  return answer.value;
}

/** Coerces an extracted scalar to a trimmed non-empty string. */
function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/** Optional-string coercion (undefined when the model found nothing). */
function asOptionalString(value: unknown): string | undefined {
  const text = asString(value);
  return text === "" ? undefined : text;
}

/** Normalized telemetry for one freeform extraction call (Task 10C). */
export interface FreeformExtractTelemetry {
  readonly modelId: string;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly latencyMs: number;
}

/** Optional telemetry sink for the single extraction call. */
export type ExtractTelemetrySink = (telemetry: FreeformExtractTelemetry) => void;

/**
 * Runs one REAL `experimental_extract` call and validates the result through
 * {@link FreeformUiSpecSchema}. Called ONLY when the caller did not supply
 * `--spec` — a provided spec bypasses this entirely (zero extra extract
 * calls). `onTelemetry` (optional) receives the real usage/latency reading
 * so benchmark consumers can account for the extraction pass.
 */
export async function extractFreeformUiSpec(
  prompt: string,
  extractModel: Experimental_ExtractionModelV4,
  onTelemetry?: ExtractTelemetrySink,
): Promise<FreeformUiSpec> {
  const modelId =
    typeof (extractModel as { modelId?: unknown }).modelId === "string"
      ? (extractModel as { modelId: string }).modelId
      : "unknown";
  const startedAt = Date.now();
  let result;
  try {
    result = await experimental_extract({
      model: extractModel,
      state: prompt,
      fields: buildExtractionFields() as never,
      maxRetries: 0,
      // Task 10D STEP 3 dogfood fix: the SDK's default reasoning "none" is
      // not directly supported by `gemini-3.5-flash` — the provider silently
      // mapped it to effort "minimal" while printing a compatibility warning
      // on every extraction call. Passing "minimal" explicitly produces the
      // IDENTICAL wire behavior with zero warning.
      reasoning: "minimal",
    });
  } catch (error) {
    if (error instanceof OrionError) {
      throw error;
    }
    // Transport-level refusals/blocks bubble with their real status — the
    // decision call-guard owns retry policy; extraction takes one clean shot.
    throw new OrionError(`Freeform extraction failed: ${(error as Error).message}`, {
      code: "EXTRACT_FAILED",
      details: { modelId },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
    });
  }
  onTelemetry?.({
    modelId,
    inputTokens: result.usage?.inputTokens,
    outputTokens: result.usage?.outputTokens,
    latencyMs: Date.now() - startedAt,
  });

  const answers = result.answers as unknown as Record<string, { value: unknown }>;
  const fieldsRaw = asString(requireValue(answers, FIELDS_JSON_FIELD));

  let fieldsParsed: unknown;
  try {
    fieldsParsed = JSON.parse(fieldsRaw);
  } catch {
    throw new OrionError("The extracted fields JSON is not valid JSON.", {
      code: "EXTRACT_INVALID",
      details: { field: FIELDS_JSON_FIELD },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "orion build --spec <file.json>",
    });
  }

  const spec = FreeformUiSpecSchema.safeParse({
    appTitle: asString(requireValue(answers, "appTitle"), "Orion App"),
    entityName: asString(requireValue(answers, "entityName"), "item").replace(/[^a-zA-Z0-9_]/g, ""),
    heading: asString(requireValue(answers, "heading"), "Workspace"),
    subtitle: asOptionalString(answers.subtitle?.value),
    inputPlaceholder: asString(requireValue(answers, "inputPlaceholder"), "Add an item"),
    submitLabel: asString(requireValue(answers, "submitLabel"), "Add"),
    emptyStateText: asString(requireValue(answers, "emptyStateText"), "Nothing here yet."),
    fields: fieldsParsed,
    filterLabels: Array.isArray(answers.filterLabels?.value)
      ? (answers.filterLabels.value as unknown[]).filter((v): v is string => typeof v === "string")
      : undefined,
  });

  if (!spec.success) {
    throw new OrionError("The extracted UI spec failed validation.", {
      code: "EXTRACT_INVALID",
      details: {
        issues: spec.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "orion build --spec <file.json>",
    });
  }
  return spec.data;
}
