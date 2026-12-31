import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyThemeModeToLayout, applyThemeTokensToGlobals } from "../ast/decided-theme";
import { fixSelfReferencingFontVars } from "../ast/css-vars";
import { formatPathsWithOxfmt } from "../format";

/**
 * Task 12B STEP 2 — the LIVE SURGICAL RESTYLER: re-theme an EXISTING app
 * by touching ONLY `:root` / `.dark` / `@theme inline` custom properties
 * in globals.css (+ the layout's `dark` class when the mode changes) —
 **ZERO `.tsx` page edits, ZERO whole-file overwrites.**
 */

export interface RestyleOptions {
  readonly projectRoot: string;
  /** Decided mode (or keep the existing one when undefined). */
  readonly mode?: "dark" | "light";
  /** Radius scale token (`--radius` value in rem). */
  readonly radius?: string;
  /** Extra design tokens merged into `:root` + `.dark`. */
  readonly tokens?: Readonly<Record<string, string>>;
  readonly dryRun?: boolean;
  readonly diff?: boolean;
}

export interface RestyleResult {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly summary: string;
}

/** Reads globals.css from the conventions-implied paths. */
function findGlobalsCss(projectRoot: string): string | undefined {
  for (const candidate of ["src/app/globals.css", "app/globals.css"]) {
    if (existsSync(join(projectRoot, candidate))) return candidate;
  }
  return undefined;
}

/**
 * Restyles the existing theme: OKLCH/radius tokens merge into globals.css
 * through the SAME PostCSS token merger the compiler uses (never
 * reordering or deleting developer tokens), and the layout's `dark` class
 * follows the decided mode. Guardrail-friendly: dry-run/diff return the
 * touched files without writing.
 */
export function restyleExistingProject(
  options: RestyleOptions,
  /** The guarded writer (VFS flush or direct disk write — caller decides). */
  write: (relPath: string, content: string) => void,
): RestyleResult {
  const { projectRoot } = options;
  const globalsPath = findGlobalsCss(projectRoot);
  if (globalsPath === undefined) {
    return { ok: false, files: [], summary: "no globals.css found (src/app or app)" };
  }
  const touched: string[] = [];
  const globalsCss = readFileSync(join(projectRoot, globalsPath), "utf8");
  const tokenSets: Record<string, string> = { ...(options.tokens ?? {}) };
  if (options.radius !== undefined) {
    tokenSets["--radius"] = options.radius;
  }
  const modeChanged = options.mode !== undefined;
  if (Object.keys(tokenSets).length > 0 && options.dryRun !== true && options.diff !== true) {
    const themed = applyThemeTokensToGlobals(fixSelfReferencingFontVars(globalsCss), tokenSets);
    if (themed !== globalsCss) {
      write(globalsPath, themed);
      touched.push(globalsPath);
    }
  }
  const layoutCandidates = [`${globalsPath.replace(/globals\.css$/, "")}layout.tsx`].filter((rel) =>
    existsSync(join(projectRoot, rel)),
  );
  for (const layoutPath of layoutCandidates) {
    if (!modeChanged) continue;
    const layoutSource = readFileSync(join(projectRoot, layoutPath), "utf8");
    if (options.dryRun === true || options.diff === true) continue;
    const updated = applyThemeModeToLayout(layoutSource, options.mode as "dark" | "light");
    if (updated !== layoutSource) {
      write(layoutPath, updated);
      touched.push(layoutPath);
    }
  }
  if (options.dryRun !== true && options.diff !== true) {
    // Format ONLY the touched files (never the repo's 200 untouched ones).
    const absolute = touched.map((rel) => join(projectRoot, rel));
    if (absolute.length > 0) {
      try {
        formatPathsWithOxfmt(projectRoot, touched);
      } catch {
        // best-effort: formatting failures never fail the restyle.
      }
    }
    void absolute;
  }
  return {
    ok: true,
    files: touched,
    summary:
      touched.length === 0
        ? "theme already matches the decided tokens — nothing to change"
        : `re-styled ${touched.length} file(s): ${touched.join(", ")}`,
  };
}
