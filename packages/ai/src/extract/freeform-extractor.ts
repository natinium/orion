import type { Experimental_ExtractionModelV4 } from "@ai-sdk/provider";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { experimental_extract } from "ai";
import { z } from "zod";

/**
 * Freeform UI-spec extractor (Task 10B STEP 2, revised Task 10F STEP 3,
 * Task 10G STEP 1).
 *
 * When the calling harness did NOT supply `--spec`, the natural-language
 * prompt is distilled into a typed `FreeformUiSpec` via a REAL
 * `experimental_extract` call against the configured extraction model
 * (default `gemini-3.5-flash-lite` — fast, low-demand; falls back to
 * `gemini-3.5-flash` automatically when the caller did not pin a model;
 * `gemini-2.5-flash` is retired for new Google API users, verified live
 * 2026-12-24).
 * The extraction model only fills flat scalar/list fields (the AI SDK v4
 * extraction field set has no object/boolean variants) — the structured
 * `fields` array is extracted as a strict-JSON text field and validated by
 * Zod so nothing unverifiable reaches the compiler.
 *
 * Task 10F STEP 3 resilience: live Round 2 lost Attempt 3a immediately to a
 * `503 high demand` from `gemini-3.5-flash` and then paid `12.9s` on the
 * retry. The extraction call is now wrapped in jittered exponential backoff
 * (transient 429/5xx up to 3 attempts per model) with an automatic
 * `gemini-3.5-flash-lite` → `gemini-3.5-flash` model fallback before
 * `EXTRACT_FAILED` is thrown.
 *
 * Task 10G STEP 1 resilience: live Round 3 lost a whole build to
 * `EXTRACT_INCOMPLETE` because the model left the COSMETIC `appTitle` field
 * null. Missing optional cosmetic strings now fall back deterministically
 * (heading ← appTitle ← entity-derived; placeholder/submit/empty-state
 * defaults) — only STRUCTURAL fields (`entityName`, the fields JSON) remain
 * hard requirements. The same module also powers the MID-LOOP on-demand
 * Flash enrichment (`enrichDecidedFeatureText`): when the decision model
 * turns a feature ON whose domain labels are absent from the spec, the loop
 * asks the fast Flash tier for exactly those labels (context-accurate
 * `filterLabels` for an Invoice vs. a Todo, contextual enum badge values)
 * and falls back cleanly to the deterministic synthesis when Flash omits an
 * item or the call fails.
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
        "Strict JSON array of EVERY user-facing field an item of this app carries — " +
        "the emitted UI renders ONLY from this list, so completeness matters. " +
        'ALWAYS include the primary display text (e.g. a todo\'s "title", an ' +
        'invoice\'s "client", a hotel stay\'s "guest") and any completion/toggle ' +
        'state the UI should track (e.g. a todo\'s "done" as a boolean) whenever the ' +
        "app has them. EXCLUDE internal bookkeeping only: id and createdAt are managed " +
        "by the pipeline automatically — never list those. Example for a todo app with " +
        "priorities: " +
        '[{"name":"title","label":"Title","kind":"text"},{"name":"done","label":"Completed","kind":"boolean"},{"name":"priority","label":"Priority","kind":"enum","enumValues":["low","medium","high"]}]. ' +
        "When the prompt mentions priority/status/category badges or filter chips, extract " +
        "that classification as an enum field with its concrete values. When the prompt " +
        "mentions no item fields at all (a pure landing/dashboard page), return []. " +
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

/**
 * Deterministic heading fallback from the entity name (Task 10G STEP 1):
 * `todo` → `Todo Workspace`, `invoice` → `Invoice Workspace`. Cosmetic only —
 * the decision model and the spec always win when they supply real text.
 */
export function defaultHeadingFromEntity(entityName: string): string {
  const base = entityName.trim();
  if (base === "") {
    return "Workspace";
  }
  const cased = base.charAt(0).toUpperCase() + base.slice(1);
  return `${cased} Workspace`;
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

/** Retry/backoff knobs for the extraction call (Task 10F STEP 3). */
export interface ExtractRetryOptions {
  /** Attempts per model before giving up on it (default 3). */
  readonly maxAttempts?: number;
  /** Sleep override for deterministic backoff in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** PRNG override for deterministic jitter in tests. */
  readonly random?: () => number;
  /**
   * Fallback extraction model tried after the primary exhausts its retries
   * (the registry wires `gemini-3.5-flash` when the caller did not pin one).
   */
  readonly fallbackModel?: Experimental_ExtractionModelV4;
  /** Fallback model id (telemetry attribution). */
  readonly fallbackModelId?: string;
}

/** Base backoff for the first retry; doubles per attempt (400 → 800 → 1600ms). */
export const EXTRACT_BACKOFF_BASE_MS = 400;

/** Jitter window added on top of the exponential backoff. */
export const EXTRACT_BACKOFF_JITTER_MS = 250;

/** Default attempts per model before falling back / failing. */
export const DEFAULT_EXTRACT_ATTEMPTS = 3;

/**
 * Classifies a transport-level extraction failure as TRANSIENT (retryable):
 * Google 429 rate limits and 5xx availability errors including the live
 * Round 2 `503 ... model is currently experiencing high demand` payload.
 */
export function isTransientExtractError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b(408|429|500|502|503|504)\b|high demand|overloaded|rate.?limit|temporarily unavailable|service unavailable/i.test(
    message,
  );
}

/** Deterministic default sleep (real timers). */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolves the wire model id from an extraction model instance. */
function modelIdOf(model: Experimental_ExtractionModelV4): string {
  return typeof (model as { modelId?: unknown }).modelId === "string"
    ? (model as { modelId: string }).modelId
    : "unknown";
}

interface ExtractCallOutcome {
  readonly answers: Record<string, { value: unknown }>;
  readonly usage: { inputTokens?: number; outputTokens?: number } | undefined;
}

/** Runs ONE `experimental_extract` call (no retry policy of its own). */
async function runExtractOnce(
  prompt: string,
  fields: Record<string, ExtractionFieldShape>,
  extractModel: Experimental_ExtractionModelV4,
): Promise<ExtractCallOutcome> {
  const result = await experimental_extract({
    model: extractModel,
    state: prompt,
    fields: fields as never,
    maxRetries: 0,
    // Task 10D STEP 3 dogfood fix: the SDK's default reasoning "none" is
    // not directly supported by `gemini-3.5-flash` — the provider silently
    // mapped it to effort "minimal" while printing a compatibility warning
    // on every extraction call. Passing "minimal" explicitly produces the
    // IDENTICAL wire behavior with zero warning.
    reasoning: "minimal",
  });
  return {
    answers: result.answers as unknown as Record<string, { value: unknown }>,
    usage: result.usage,
  };
}

/** Outcome of the shared model-retry extraction helper (10G STEP 1b). */
interface ModelRetryOutcome {
  readonly answers: Record<string, { value: unknown }>;
  readonly usage: { inputTokens?: number; outputTokens?: number } | undefined;
  /** Wire id of the model that actually produced the answers. */
  readonly modelId: string;
}

/** Builds the primary → fallback model chain from the retry options. */
function modelChain(
  extractModel: Experimental_ExtractionModelV4,
  retryOptions: ExtractRetryOptions,
): readonly { readonly model: Experimental_ExtractionModelV4; readonly id: string }[] {
  return [
    { model: extractModel, id: modelIdOf(extractModel) },
    ...(retryOptions.fallbackModel === undefined
      ? []
      : [
          {
            model: retryOptions.fallbackModel,
            id: retryOptions.fallbackModelId ?? modelIdOf(retryOptions.fallbackModel),
          },
        ]),
  ];
}

/**
 * Shared extraction machinery (Task 10G STEP 1b): ONE `experimental_extract`
 * call for the given field set with Task 10F STEP 3 resilience — transient
 * 429/5xx failures back off with jittered exponential delay (up to
 * `maxAttempts` per model), then the fallback model (when wired) takes a
 * full attempt budget before `EXTRACT_FAILED` is thrown. `onTelemetry`
 * receives the real usage/latency of the SUCCESSFUL pass, attributed to the
 * model that actually produced the answers.
 */
async function runExtractWithModelFallback(
  prompt: string,
  fields: Record<string, ExtractionFieldShape>,
  extractModel: Experimental_ExtractionModelV4,
  retryOptions: ExtractRetryOptions,
  onTelemetry?: ExtractTelemetrySink,
): Promise<ModelRetryOutcome> {
  const maxAttempts = Math.max(1, retryOptions.maxAttempts ?? DEFAULT_EXTRACT_ATTEMPTS);
  const sleep = retryOptions.sleep ?? defaultSleep;
  const random = retryOptions.random ?? Math.random;
  const models = modelChain(extractModel, retryOptions);

  const startedAt = Date.now();
  const failures: string[] = [];
  for (const entry of models) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const outcome = await runExtractOnce(prompt, fields, entry.model);
        onTelemetry?.({
          modelId: entry.id,
          inputTokens: outcome.usage?.inputTokens,
          outputTokens: outcome.usage?.outputTokens,
          latencyMs: Date.now() - startedAt,
        });
        return { ...outcome, modelId: entry.id };
      } catch (error) {
        // Validation errors mean the model ANSWERED but unusably — they carry
        // their own fix guidance and are never retried or masked.
        if (error instanceof OrionError) {
          throw error;
        }
        failures.push(`${entry.id} attempt ${attempt}: ${(error as Error).message}`);
        const transient = isTransientExtractError(error);
        const hasAttemptsLeft = attempt < maxAttempts;
        if (transient && hasAttemptsLeft) {
          const backoff =
            EXTRACT_BACKOFF_BASE_MS * 2 ** (attempt - 1) + random() * EXTRACT_BACKOFF_JITTER_MS;
          await sleep(backoff);
          continue;
        }
        // Non-transient (auth/contract) errors skip the remaining attempts on
        // THIS model and move straight to the fallback model, if any.
        break;
      }
    }
  }
  throw new OrionError(
    `Freeform extraction failed after ${failures.length} attempt(s) across ` +
      `${models.length} model(s): ${failures.join(" | ")}`,
    {
      code: "EXTRACT_FAILED",
      details: { attempts: failures.length, models: models.map((entry) => entry.id) },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
    },
  );
}

/**
 * Runs the REAL `experimental_extract` call with Task 10F STEP 3 resilience
 * (see {@link runExtractWithModelFallback} for the retry/fallback contract).
 */
export async function extractFreeformUiSpec(
  prompt: string,
  extractModel: Experimental_ExtractionModelV4,
  onTelemetry?: ExtractTelemetrySink,
  retryOptions: ExtractRetryOptions = {},
): Promise<FreeformUiSpec> {
  const outcome = await runExtractWithModelFallback(
    prompt,
    buildExtractionFields(),
    extractModel,
    retryOptions,
    onTelemetry,
  );
  return validateExtractedSpec(outcome.answers);
}

/**
 * Validates the extracted answers into a typed spec (Zod-gated).
 *
 * Task 10G STEP 1: the model leaving a COSMETIC string null/empty is no
 * longer fatal — every optional cosmetic field derives a deterministic
 * fallback (live Round 3 lost `EXTRACT_INCOMPLETE` on `appTitle`). Only the
 * STRUCTURAL fields (`entityName`, the fields JSON) remain hard failures.
 */
function validateExtractedSpec(answers: Record<string, { value: unknown }>): FreeformUiSpec {
  // A null/missing fields JSON degrades to "no custom fields" (the model was
  // instructed to return [] for none) — only an UNPARSEABLE answer is fatal.
  const rawFieldsValue = answers[FIELDS_JSON_FIELD]?.value;
  const fieldsRaw =
    rawFieldsValue === null || rawFieldsValue === undefined ? "[]" : asString(rawFieldsValue, "[]");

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

  const rawEntityName = asString(requireValue(answers, "entityName"), "item").replace(
    /[^a-zA-Z0-9_]/g,
    "",
  );
  const rawAppTitle = asOptionalString(answers.appTitle?.value);
  const rawHeading = asOptionalString(answers.heading?.value);
  // heading ← heading || appTitle || entity-derived; appTitle ← appTitle || heading.
  const heading = rawHeading ?? rawAppTitle ?? defaultHeadingFromEntity(rawEntityName);
  const appTitle = rawAppTitle ?? heading;

  const spec = FreeformUiSpecSchema.safeParse({
    appTitle,
    entityName: rawEntityName,
    heading,
    subtitle: asOptionalString(answers.subtitle?.value),
    inputPlaceholder: asOptionalString(answers.inputPlaceholder?.value) ?? "Add a new item...",
    submitLabel: asOptionalString(answers.submitLabel?.value) ?? "Add",
    emptyStateText: asOptionalString(answers.emptyStateText?.value) ?? "No items yet.",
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

// ── Task 10G STEP 1b — mid-loop on-demand Flash text enrichment ────────────

/** Which decided-feature text the loop still needs (Task 10G STEP 1b). */
export interface EnrichmentNeeds {
  /** Decided filter tabs but the spec carries no `filterLabels`. */
  readonly filterLabels: boolean;
  /** Decided priority/enum badges but the spec carries no enum field. */
  readonly enumField: boolean;
}

/** Context-accurate labels Flash supplied for the missing decided features. */
export interface FeatureTextEnrichment {
  readonly filterLabels?: readonly string[];
  readonly enumField?: FreeformUiField;
}

/** True when at least one enrichment need is flagged. */
export function hasEnrichmentNeeds(needs: EnrichmentNeeds): boolean {
  return needs.filterLabels || needs.enumField;
}

/** Enrichment extraction field for the missing filter-tab labels. */
const ENRICH_FILTER_FIELD: ExtractionFieldShape = {
  type: "list",
  items: "text",
  instructions:
    "Exactly 3 SHORT filter tab labels for THIS app, in order " +
    "(first = everything, second = not-done, third = done). " +
    "Example todo: All, Active, Done. Example invoice: All, Unpaid, Paid. " +
    "Derive them from the shared state's domain; return them ONLY when asked.",
};

/** Enrichment extraction field for the missing enum badge field (strict JSON). */
const ENRICH_ENUM_FIELD: ExtractionFieldShape = {
  type: "text",
  instructions:
    "Strict JSON object for the ONE classification entity field whose values render as " +
    'badges: {"name":"<camelCase identifier>","label":"<Human Label>","kind":"enum",' +
    '"enumValues":["<v1>","<v2>",...]}. Derive name/label/values from the app domain ' +
    "(todo → priority [low, medium, high]; invoice → status [draft, sent, paid]). " +
    "Return ONLY the JSON object.",
};

/**
 * Builds the enrichment field set for EXACTLY the missing needs — the Flash
 * call never carries fields the spec or a previous pass already supplied.
 */
function buildEnrichmentFields(missing: EnrichmentNeeds): Record<string, ExtractionFieldShape> {
  const fields: Record<string, ExtractionFieldShape> = {};
  if (missing.filterLabels) {
    fields["filterLabels"] = ENRICH_FILTER_FIELD;
  }
  if (missing.enumField) {
    fields["enumFieldJson"] = ENRICH_ENUM_FIELD;
  }
  return fields;
}

/** Validates the enriched filter labels (≥2 trimmed non-empty, ≤6, deduped). */
function validateEnrichedFilterLabels(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const labels = [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    ),
  ].slice(0, 6);
  return labels.length >= 2 ? labels : undefined;
}

/** Validates the enriched enum badge field (Zod-gated, enum kind required). */
function validateEnrichedEnumField(value: unknown): FreeformUiField | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  const result = FreeformUiFieldSchema.safeParse(parsed);
  if (!result.success || result.data.kind !== "enum") {
    return undefined;
  }
  const enumValues = (result.data.enumValues ?? []).map((entry) => entry.trim()).filter(Boolean);
  return enumValues.length === 0 ? undefined : { ...result.data, kind: "enum", enumValues };
}

/**
 * Mid-loop on-demand Flash text enrichment (Task 10G STEP 1b).
 *
 * When `gemini-decision-2` turns a feature ON whose domain text is absent
 * from the `FreeformUiSpec` (decided `filter_tabs` without `filterLabels`,
 * decided priority/enum badges without an enum field), the loop calls the
 * fast Flash tier for EXACTLY those missing labels — so an Invoice app gets
 * `["All", "Unpaid", "Paid"]` while a Todo app gets `["All", "Active",
 * "Done"]`. BEST-EFFORT by contract: every failure mode (transport death
 * after retries, omitted/invalid items) resolves to an omitted field and the
 * loop's deterministic `synthesizeUiSpecFields` defaults take over — a
 * cosmetic-label enrichment can never fail the build.
 */
export async function enrichDecidedFeatureText(params: {
  /** The original natural-language build request (domain context). */
  readonly prompt: string;
  /** The current spec (already-filtered fields provide entity context). */
  readonly spec: FreeformUiSpec;
  /** The missing needs (never call with both false — returns `{}`). */
  readonly missing: EnrichmentNeeds;
  /** The extraction model instance (gemini-3.5-flash-lite by default). */
  readonly extractModel: Experimental_ExtractionModelV4;
  /** Automatic fallback extraction model (registry-wired). */
  readonly fallbackModel?: Experimental_ExtractionModelV4;
  readonly fallbackModelId?: string;
  /** Telemetry sink for the enrichment call's real usage. */
  readonly onTelemetry?: ExtractTelemetrySink;
  /** Retry/backoff knobs forwarded to the shared extraction helper. */
  readonly retryOptions?: ExtractRetryOptions;
}): Promise<FeatureTextEnrichment> {
  const fields = buildEnrichmentFields(params.missing);
  if (Object.keys(fields).length === 0) {
    return {};
  }
  try {
    const outcome = await runExtractWithModelFallback(
      params.prompt,
      fields,
      params.extractModel,
      {
        ...params.retryOptions,
        ...(params.fallbackModel === undefined
          ? {}
          : {
              fallbackModel: params.fallbackModel,
              ...(params.fallbackModelId === undefined
                ? {}
                : { fallbackModelId: params.fallbackModelId }),
            }),
      },
      params.onTelemetry,
    );
    const answers = outcome.answers;
    return {
      ...(params.missing.filterLabels
        ? { filterLabels: validateEnrichedFilterLabels(answers["filterLabels"]?.value) }
        : {}),
      ...(params.missing.enumField
        ? { enumField: validateEnrichedEnumField(answers["enumFieldJson"]?.value) }
        : {}),
    };
  } catch {
    // Best-effort enrichment: the deterministic synthesis defaults are the
    // contract-guaranteed floor — Flash being unavailable must never break
    // a build over cosmetic labels.
    return {};
  }
}
