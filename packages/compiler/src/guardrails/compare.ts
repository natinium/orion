/**
 * Content comparison for the guardrail flush chain.
 *
 * Two files are "the same" when they differ only by:
 * 1. line endings (CRLF vs LF),
 * 2. trailing whitespace,
 * 3. a missing/extra final newline,
 * 4. import specifier spelling (`@/lib/x` vs `./lib/x`) when both resolve to
 *    the same module inside the project's `src` directory.
 */
import { posixDirname, posixJoin } from "../internal/paths";

/** A single `import`/`export … from "specifier"` statement. */
const FROM_SPECIFIER_PATTERN =
  /(\b(?:import|export)\b[\s\S]*?\bfrom\s*|\bimport\s*\(\s*)(["'])([^"'\n]+)\2/g;

/** Options for {@link isContentSame}. */
export interface ContentCompareOptions {
  /** Project-relative path of the compared file (enables specifier mapping). */
  readonly filePath?: string;
  /** Project-relative src directory the `@/` alias maps to (default `src`). */
  readonly srcDir?: string;
}

/**
 * Returns true when `a` and `b` are semantically identical under the
 * normalization rules above. Without options, only whitespace-level
 * normalization applies (no import rewriting).
 */
export function isContentSame(a: string, b: string, options?: ContentCompareOptions): boolean {
  const normalizeOptions = {
    filePath: options?.filePath,
    srcDir: options?.srcDir ?? "src",
  };
  return normalizeForCompare(a, normalizeOptions) === normalizeForCompare(b, normalizeOptions);
}

interface NormalizeContext {
  readonly filePath?: string;
  readonly srcDir: string;
}

function normalizeForCompare(content: string, context: NormalizeContext): string {
  const withoutCarriageReturns = content.replaceAll("\r\n", "\n");
  const lines = withoutCarriageReturns.split("\n").map((line) => {
    const trimmedEnd = line.replace(/[ \t]+$/g, "");
    return context.filePath === undefined ? trimmedEnd : rewriteSpecifiers(trimmedEnd, context);
  });
  // Collapse a trailing-newline difference: no trailing "" is canonical.
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.join("\n");
}

function rewriteSpecifiers(line: string, context: NormalizeContext): string {
  if (!line.includes("'") && !line.includes('"')) {
    return line;
  }
  return line.replace(
    FROM_SPECIFIER_PATTERN,
    (match: string, prefix: string, quote: string, specifier: string) => {
      const canonical = canonicalSpecifier(specifier, context);
      return canonical === specifier ? match : `${prefix}${quote}${canonical}${quote}`;
    },
  );
}

/**
 * Maps a specifier to its canonical src-relative module id:
 * - `@/lib/a` (with `srcDir: "src"`) → `src/lib/a`
 * - `./lib/a` from `src/components/f.tsx` → `src/components/../lib/a`
 *   joined and expressed relative to the project root when under `src`.
 * Anything that does not resolve under `src` keeps its original spelling.
 */
function canonicalSpecifier(specifier: string, context: NormalizeContext): string {
  if (!context.filePath) {
    return specifier;
  }
  const stripped = specifier.replace(/\.(ts|tsx|mts|js|mjs|jsx)$/g, "");
  let candidate: string | null = null;

  if (stripped.startsWith("@/")) {
    candidate = `${context.srcDir}/${stripped.slice(2)}`;
  } else if (stripped.startsWith("./") || stripped.startsWith("../")) {
    const joined = posixJoin(posixDirname(context.filePath), stripped);
    if (joined.startsWith(`${context.srcDir}/`)) {
      candidate = joined;
    }
  }
  return candidate === null ? specifier : candidate;
}
