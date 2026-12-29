/**
 * Canonical decision-answer readers (moved from loop/ui-tree.ts in Task 11C
 * STEP 2 — the loop modules retired, the wrapper-shape readers stay).
 *
 * Raw decision answers arrive as `{ probability }` / `{ choice }` wrapper
 * objects (or bare scalars from tests) — comparing against bare
 * `true`/strings never matches live wrappers (the Task 10F Round 2 bug),
 * so ALL reads go through these canonical readers.
 */

/** Canonical BOOLEAN reader: `{ probability }` wrappers AND bare booleans. */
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

/** Canonical CHOICE reader: `{ choice }` wrappers AND bare strings. */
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
