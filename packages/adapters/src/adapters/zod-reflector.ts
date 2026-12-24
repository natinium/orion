import {
  ZodBoolean,
  ZodEnum,
  ZodNumber,
  ZodObject,
  ZodOptional,
  ZodDefault,
  ZodNullable,
  type ZodType,
  type output,
} from "zod";
import type { OptionCategory, OptionLibrary, UnifiedOption } from "../types";
import { toGoogleKey } from "../google-contract";

/**
 * Zod universal reflector — walks any Zod object schema and reflects its
 * decidable leaves (`z.enum` → `choice`, `z.boolean` → `boolean`, bounded
 * `z.number` → `score`) into `UnifiedOption[]`, then unflattens decided
 * answers back into a typed object validated by `schema.parse()`.
 *
 * This is the escape hatch that keeps the structural grammar (Task 10B)
 * free of hand-written shadow enums: the grammar IS the schema, and the
 * questions are derived from it at runtime.
 */

/** Bounded numeric scale limit for `score` questions. */
const MAX_SCORE_STEPS = 255;

/** Options for {@link zodSchemaToOptions}. */
export interface ZodReflectOptions {
  /** Library namespace the schema belongs to (usually `grammar`). */
  readonly library?: OptionLibrary;
  /** Workflow category the questions belong to. */
  readonly category: OptionCategory;
  /** Key prefix, e.g. `layout` → `layout__root_shell`. */
  readonly prefix?: string;
  /** Restrict reflection to these schema paths (dead-option shield). */
  readonly supportedKeys?: readonly string[];
  /** Mark every reflected option compiler-supported (grammar is wired). */
  readonly compilerSupported?: boolean;
}

/** Leaf description of one reflected schema path. */
interface ReflectedLeaf {
  readonly path: readonly string[];
  readonly kind: "boolean" | "choice" | "score";
  readonly instructions: string;
  readonly choices?: readonly string[];
  readonly scoreRange?: { readonly min: number; readonly max: number };
  readonly defaultValue: unknown;
}

/** Unwraps optional/default/nullable wrappers to the inner type. */
function unwrap(type: ZodType): {
  readonly inner: ZodType;
  readonly hasDefault: boolean;
  readonly defaultValue?: unknown;
} {
  if (type instanceof ZodDefault) {
    const inner = unwrap(type.def.innerType as ZodType);
    return {
      inner: inner.inner,
      hasDefault: true,
      defaultValue: (type as unknown as { def: { defaultValue: unknown } }).def.defaultValue,
    };
  }
  if (type instanceof ZodOptional || type instanceof ZodNullable) {
    return { ...unwrap(type.def.innerType as ZodType), hasDefault: false };
  }
  return { inner: type, hasDefault: false };
}

/** Extracts a bounded numeric range when the number is explicitly bounded. */
function numberScoreRange(type: ZodNumber): { min: number; max: number } | undefined {
  let min: number | undefined;
  let max: number | undefined;
  for (const check of type.def.checks ?? []) {
    const def = (check as unknown as { _zod?: { def?: { check?: string; value?: number } } })._zod
      ?.def;
    if (def?.check === "greater_than" && typeof def.value === "number") {
      min = def.value;
    }
    if (def?.check === "less_than" && typeof def.value === "number") {
      max = def.value;
    }
  }
  if (min === undefined || max === undefined || min >= max) {
    return undefined;
  }
  const steps = max - min + 1;
  return steps <= MAX_SCORE_STEPS ? { min, max } : undefined;
}

/** Extracts a human instruction: explicit `.describe()` or the key path. */
function leafInstructions(
  path: readonly string[],
  described: string | undefined,
  kind: ReflectedLeaf["kind"],
  prefix?: string,
): string {
  const explicit = described?.trim();
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }
  const label = prefix === undefined ? path.join(".") : `${prefix}.${path.join(".")}`;
  if (kind === "boolean") {
    return `Decide whether ${label} applies to the composed UI.`;
  }
  if (kind === "choice") {
    return `Choose the best value for ${label} from the reflected schema enum.`;
  }
  return `Score ${label} on the reflected bounded scale.`;
}

/** Walks a schema object into reflected leaves (one nesting level deep). */
function walkSchema(
  type: ZodType,
  path: readonly string[],
  leaves: ReflectedLeaf[],
  prefix?: string,
): void {
  const { inner } = unwrap(type);
  if (inner instanceof ZodObject) {
    const shape = inner.def.shape as Record<string, ZodType>;
    for (const [key, child] of Object.entries(shape)) {
      walkSchema(child, [...path, key], leaves, prefix);
    }
    return;
  }
  const described = inner.description;
  if (inner instanceof ZodEnum) {
    const values = inner.options as readonly string[];
    leaves.push({
      path,
      kind: "choice",
      instructions: leafInstructions(path, described, "choice", prefix),
      choices: values,
      defaultValue: values[0],
    });
    return;
  }
  if (inner instanceof ZodBoolean) {
    leaves.push({
      path,
      kind: "boolean",
      instructions: leafInstructions(path, described, "boolean", prefix),
      defaultValue: false,
    });
    return;
  }
  if (inner instanceof ZodNumber) {
    const range = numberScoreRange(inner);
    if (range !== undefined) {
      leaves.push({
        path,
        kind: "score",
        instructions: leafInstructions(path, described, "score", prefix),
        scoreRange: range,
        defaultValue: range.min,
      });
    }
  }
}

/** Builds the `__`-joined google key for a schema path. */
function leafKey(prefix: string | undefined, path: readonly string[]): string {
  const raw = prefix === undefined ? path.join(".") : `${prefix}.${path.join(".")}`;
  return toGoogleKey(raw);
}

/**
 * Reflects a Zod schema into Google-compliant `UnifiedOption[]`. When
 * `supportedKeys` is provided, only those schema paths are reflected — the
 * dead-option shield at the grammar layer.
 */
export function zodSchemaToOptions(schema: ZodType, options: ZodReflectOptions): UnifiedOption[] {
  const leaves: ReflectedLeaf[] = [];
  walkSchema(schema, [], leaves, options.prefix);
  const {
    library = "grammar",
    category,
    prefix,
    supportedKeys,
    compilerSupported = true,
  } = options;
  const reflected: UnifiedOption[] = [];
  for (const leaf of leaves) {
    const key = leafKey(prefix, leaf.path);
    if (supportedKeys !== undefined && !supportedKeys.includes(key)) {
      continue;
    }
    reflected.push({
      key,
      library,
      libraryVersion: "grammar",
      category,
      kind: leaf.kind,
      instructions: leaf.instructions,
      criteria:
        leaf.kind === "choice"
          ? Object.fromEntries(
              (leaf.choices ?? []).map((choice) => [choice, `${leaf.path.join(".")}: ${choice}`]),
            )
          : leaf.kind === "score"
            ? Array.from(
                { length: (leaf.scoreRange?.max ?? 1) - (leaf.scoreRange?.min ?? 0) + 1 },
                (_, index) => String((leaf.scoreRange?.min ?? 0) + index),
              )
            : { true: "apply", false: "skip" },
      defaultValue: leaf.defaultValue,
      compilerSupported,
    });
  }
  return reflected;
}

/**
 * Unflattens decided answers (google keys → values) back into a typed
 * object matching the schema, validated through `schema.parse()`. Answers
 * missing for a path fall back to the schema default; unknown answers are
 * ignored (never leaked into the typed object).
 */
export function answersToTypedObject<T extends ZodType>(
  schema: T,
  answers: Readonly<Record<string, unknown>>,
  prefix?: string,
): output<T> {
  const leaves: ReflectedLeaf[] = [];
  walkSchema(schema, [], leaves);
  const raw: Record<string, unknown> = {};
  for (const leaf of leaves) {
    const key = leafKey(prefix, leaf.path);
    const answer = answers[key];
    if (answer === undefined) {
      continue;
    }
    let cursor = raw;
    const lastIndex = leaf.path.length - 1;
    for (let index = 0; index < lastIndex; index += 1) {
      const segment = leaf.path[index] ?? "";
      if (typeof cursor[segment] !== "object" || cursor[segment] === null) {
        cursor[segment] = {};
      }
      cursor = cursor[segment] as Record<string, unknown>;
    }
    const finalSegment = leaf.path[lastIndex] ?? "";
    cursor[finalSegment] = answer;
  }
  return schema.parse(raw) as output<T>;
}
