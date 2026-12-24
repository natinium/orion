import { createHash } from "node:crypto";
import { OrionError } from "@orionstack/core";
import type { UnifiedOption } from "./types";

/**
 * Google Decisions API contract — the hard validator every reflected option
 * must pass before it can reach `gemini-decision-2`.
 *
 * Enforced invariants (Google `v1beta/decisions` docs):
 * - question keys match `^[A-Za-z0-9_-]{1,64}$` (never `.`);
 * - `choice` questions carry 2..255 options, each label key <= 128 chars,
 *   with `"other"` as the catch-all (`"none_of_the_above"` is forbidden —
 *   Google sorts option labels alphabetically and surfaces the bias);
 * - `score` questions carry 2..255 levels;
 * - `instructions` carry full context (models never read keys) in positive
 *   phrasing.
 */

/** Google question-key pattern. */
export const GOOGLE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Catch-all option label required instead of `none_of_the_above`. */
export const OTHER_OPTION_LABEL = "other";

/** Forbidden catch-all label (alphabetical-sorting bias). */
const FORBIDDEN_CATCH_ALL = "none_of_the_above";

/** Hard bounds shared by `choice` and `score` criteria. */
export const MIN_CRITERIA = 2;
export const MAX_CRITERIA = 255;
export const MAX_OPTION_LABEL_LENGTH = 128;
export const MAX_KEY_LENGTH = 64;
export const MAX_INSTRUCTIONS_LENGTH = 2000;

/**
 * Normalizes a raw option path (`shadcn.button.variant`, camelCase segments,
 * stray symbols) into a Google-compliant key: separators become `__`, every
 * remaining character is in `[A-Za-z0-9_-]`, and anything longer than 64
 * chars is deterministically truncated with a content-hash suffix.
 */
export function toGoogleKey(rawKey: string): string {
  const cleaned = rawKey
    .replace(/[./:]+/g, "__")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/_{3,}/g, "__")
    .replace(/^_+/, "")
    .replace(/_+$/, "");
  const key = cleaned === "" ? "option" : cleaned;
  if (key.length <= MAX_KEY_LENGTH) {
    return key;
  }
  // Deterministic overflow: 54 chars + `__` + 8 hash chars = exactly 64.
  const hash = createHash("sha256").update(rawKey).digest("base64url").slice(0, 8);
  return `${key.slice(0, 54)}__${hash}`;
}

/**
 * Validates one option against the Google contract. Throws `OrionError`
 * (exit-code 2 class) with the offending key in details — an invalid option
 * must never silently reach a decision call.
 */
export function validateGoogleQuestion(option: UnifiedOption): void {
  const fail = (message: string, details: Record<string, unknown> = {}): OrionError =>
    new OrionError(`Google contract violation on "${option.key}": ${message}`, {
      code: "GOOGLE_CONTRACT_VIOLATION",
      details: { key: option.key, kind: option.kind, ...details },
    });

  if (!GOOGLE_KEY_PATTERN.test(option.key)) {
    throw fail(
      `key must match ${GOOGLE_KEY_PATTERN} (length ${option.key.length}) — run it through toGoogleKey().`,
    );
  }
  if (option.key.includes(FORBIDDEN_CATCH_ALL)) {
    throw fail(`key must not embed the forbidden catch-all "${FORBIDDEN_CATCH_ALL}".`);
  }
  if (option.instructions.trim() === "") {
    throw fail("instructions must be non-empty (models never read keys).");
  }
  if (option.instructions.length > MAX_INSTRUCTIONS_LENGTH) {
    throw fail(`instructions must stay <= ${MAX_INSTRUCTIONS_LENGTH} chars.`);
  }
  // Positive phrasing: reject instructions that OPEN with a negation (the
  // decision framing must lead with what to decide). Mid-sentence "don't" in
  // quoted upstream JSDoc is fine — the option framing stays positive.
  if (/^\s*(do not|don't|never)\b/i.test(option.instructions)) {
    throw fail("instructions must open with positive phrasing (no leading negation).");
  }

  if (option.kind === "choice") {
    const criteria = option.criteria;
    if (criteria === undefined || Array.isArray(criteria)) {
      throw fail("choice options need a label map (Record<string, string>).");
    }
    const labels = Object.keys(criteria);
    if (labels.length < MIN_CRITERIA || labels.length > MAX_CRITERIA) {
      throw fail(`choice needs ${MIN_CRITERIA}..${MAX_CRITERIA} options, found ${labels.length}.`);
    }
    for (const label of labels) {
      if (label.length > MAX_OPTION_LABEL_LENGTH) {
        throw fail(
          `option label "${label.slice(0, 40)}…" exceeds ${MAX_OPTION_LABEL_LENGTH} chars.`,
        );
      }
      if (label.toLowerCase() === FORBIDDEN_CATCH_ALL) {
        throw fail(`use "${OTHER_OPTION_LABEL}" instead of "${FORBIDDEN_CATCH_ALL}".`);
      }
    }
    return;
  }

  if (option.kind === "score") {
    const levels = Array.isArray(option.criteria)
      ? option.criteria.length
      : option.criteria === undefined
        ? 0
        : Object.keys(option.criteria).length;
    if (levels < MIN_CRITERIA || levels > MAX_CRITERIA) {
      throw fail(`score needs ${MIN_CRITERIA}..${MAX_CRITERIA} levels, found ${levels}.`);
    }
  }
}

/** Serialized question shape sent through Google `v1beta/decisions`. */
export interface GoogleQuestion {
  readonly key: string;
  readonly type: "noul" | "choice" | "score";
  readonly instructions: string;
  readonly criteria?: Record<string, string> | readonly string[];
}

/** Serialized question shape consumed by AI SDK `experimental_decide`. */
export interface AiSdkQuestion {
  readonly key: string;
  readonly type: "boolean" | "choice" | "score";
  readonly instructions: string;
  readonly criteria?: Record<string, string> | readonly string[];
  readonly defaultValue?: unknown;
}

/** Converts an option into the raw Google Decisions API question format. */
export function serializeForGoogleDecisions(option: UnifiedOption): GoogleQuestion {
  validateGoogleQuestion(option);
  return {
    key: option.key,
    type: option.kind === "boolean" ? "noul" : option.kind,
    instructions: option.instructions,
    ...(option.criteria === undefined ? {} : { criteria: option.criteria }),
  };
}

/** Converts an option into the AI SDK `experimental_decide` question format. */
export function serializeForAiSdkDecide(option: UnifiedOption): AiSdkQuestion {
  validateGoogleQuestion(option);
  return {
    key: option.key,
    type: option.kind,
    instructions: option.instructions,
    ...(option.criteria === undefined ? {} : { criteria: option.criteria }),
    defaultValue: option.defaultValue,
  };
}

/** Bulk-serializes validated options for a Google Decisions call. */
export function serializeOptionsForGoogleDecisions(
  options: readonly UnifiedOption[],
): GoogleQuestion[] {
  return options.map(serializeForGoogleDecisions);
}

/** Bulk-serializes validated options for an AI SDK `experimental_decide` call. */
export function serializeOptionsForAiSdkDecide(options: readonly UnifiedOption[]): AiSdkQuestion[] {
  return options.map(serializeForAiSdkDecide);
}
