/**
 * `.env` merge guardrail: Orion NEVER edits existing env lines — secrets and
 * operator tweaks survive every compile/sync pass. Only keys that are
 * entirely missing from the existing file are appended, verbatim, in the
 * incoming file's order.
 */

/** Result of {@link mergeEnvFile}. */
export interface EnvMergeResult {
  /** Merged content (existing text preserved byte-for-byte, plus appends). */
  readonly addedKeys: readonly string[];
  readonly content: string;
}

/** Matches a single env assignment line (optional `export` prefix). */
const ENV_KEY_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * Merges `incoming` env assignments into `existing` content.
 *
 * - Existing lines (comments, blanks, quoted values, secrets) are preserved
 *   exactly; keys already present are NEVER overwritten.
 * - Missing keys are appended after the existing content, preserving the
 *   incoming file's order and spelling.
 */
export function mergeEnvFile(existing: string, incoming: string): EnvMergeResult {
  const existingKeys = new Set<string>();
  for (const line of existing.split("\n")) {
    const match = ENV_KEY_PATTERN.exec(line);
    if (match?.[1]) {
      existingKeys.add(match[1]);
    }
  }

  const appends: string[] = [];
  const addedKeys: string[] = [];
  for (const line of incoming.split("\n")) {
    const match = ENV_KEY_PATTERN.exec(line);
    if (!match?.[1] || existingKeys.has(match[1])) {
      continue;
    }
    existingKeys.add(match[1]);
    addedKeys.push(match[1]);
    appends.push(line);
  }

  if (appends.length === 0) {
    return { addedKeys, content: existing };
  }

  // existing already newline-terminated → append directly; otherwise one \n.
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  return {
    addedKeys,
    content: `${existing}${separator}${appends.join("\n")}\n`,
  };
}
