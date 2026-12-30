import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { minimatch } from "minimatch";
import type { OrionRecipe, RecipeTarget, VerifyAssertion } from "@orionstack/core";
import { evaluatePredicate } from "./predicate";
import { assertExecAllowed } from "./sandbox";
import { interpolateValue, type RecipeExecRunner } from "./executor";

export type { RecipeExecRunner };

/**
 * Verify-gate runner (Task 11A STEP 2).
 *
 * Executes a target's mandatory postcondition assertions and returns
 * per-assertion diagnostics. ANY failure means the setup is broken — the
 * caller MUST NOT proceed to downstream phases.
 */

/** One assertion outcome with human-readable diagnostics. */
export interface VerifyOutcome {
  readonly assertion: VerifyAssertion;
  readonly ok: boolean;
  readonly detail: string;
}

/** RFC 6901 JSON pointer lookup ("/a/b/0" style). */
function jsonPointerAt(document: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === "" || pointer === "/") {
    return { found: true, value: document };
  }
  let current: unknown = document;
  for (const rawSegment of pointer.split("/").slice(1)) {
    const segment = rawSegment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return { found: false };
      }
      current = current[index];
      continue;
    }
    if (typeof current === "object" && current !== null && segment in current) {
      current = (current as Record<string, unknown>)[segment];
      continue;
    }
    return { found: false };
  }
  return { found: true, value: current };
}

/** Every *.css file below the root excluding node_modules and dot-dirs. */
function findCssFiles(projectRoot: string, cssGlob: string | undefined): readonly string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) {
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith(".css")) {
        files.push(full);
      }
    }
  };
  if (cssGlob !== undefined) {
    const walkGlob = (dir: string, depth: number): void => {
      if (depth > 8) {
        return;
      }
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) {
          continue;
        }
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (
            entry.name === "node_modules" ||
            (entry.name.startsWith(".") && entry.name !== ".next" && entry.name !== "dist")
          ) {
            continue;
          }
          walkGlob(full, depth + 1);
          continue;
        }
        const rel = full
          .slice(projectRoot.length + 1)
          .split("\\")
          .join("/");
        if (entry.isFile() && minimatch(rel, cssGlob, { dot: true })) {
          files.push(full);
        }
      }
    };
    walkGlob(projectRoot, 0);
    return files;
  }
  walk(projectRoot, 0);
  return files;
}

/** Uncompiled at-rules that must never survive into built CSS output. */
const UNCOMPILED_DIRECTIVES = ["@theme", "@custom-variant", "@apply"] as const;

/** Human-safe scalar rendering (never "[object Object]"). */
function stringifyScalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Inline `{{options.x}}` substitution for a single path string. */
function interpolatePath(path: string, options: Readonly<Record<string, unknown>>): string {
  return path.replaceAll(/\{\{options\.([A-Za-z0-9_]+)\}\}/g, (_full, key: string) => {
    const value = options[key];
    if (value === undefined) {
      return "";
    }
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : JSON.stringify(value);
  });
}

/** Evaluates ONE assertion against the project. */
export async function evaluateAssertion(
  projectRoot: string,
  assertion: VerifyAssertion,
  options: Readonly<Record<string, unknown>>,
  runner: RecipeExecRunner,
): Promise<VerifyOutcome> {
  const fail = (detail: string): VerifyOutcome => ({ assertion, ok: false, detail });
  const pass = (detail: string): VerifyOutcome => ({ assertion, ok: true, detail });
  switch (assertion.kind) {
    case "file_exists": {
      // `path` asserts ONE file; `anyOf` asserts AT LEAST ONE candidate.
      // anyOf entries may carry `{{...options.x}}` spreads: each element of
      // the resolved option array becomes a candidate.
      if (assertion.anyOf === undefined) {
        const path = String(interpolatePath(assertion.path as string, options));
        return existsSync(join(projectRoot, path))
          ? pass(`${path} exists`)
          : fail(`${path} is missing`);
      }
      const candidates: string[] = [];
      for (const candidate of assertion.anyOf) {
        const spread = /^\{\{\.\.\.options\.([A-Za-z0-9_]+)\}\}$/.exec(candidate);
        if (spread !== null) {
          const value = options[spread[1] as string];
          if (Array.isArray(value)) {
            candidates.push(
              ...value.map((entry) =>
                typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean"
                  ? String(entry)
                  : JSON.stringify(entry),
              ),
            );
          } else if (value !== undefined) {
            candidates.push(
              typeof value === "string" || typeof value === "number" || typeof value === "boolean"
                ? String(value)
                : JSON.stringify(value),
            );
          }
          continue;
        }
        candidates.push(interpolatePath(candidate, options));
      }
      const existing = candidates.filter(
        (path) => path !== "" && existsSync(join(projectRoot, path)),
      );
      return existing.length > 0
        ? pass(`found: ${existing.join(", ")}`)
        : fail(`none of [${candidates.join(", ")}] exist`);
    }
    case "file_contains": {
      const path = join(projectRoot, assertion.path);
      if (!existsSync(path)) {
        return fail(`file missing: ${assertion.path}`);
      }
      const content = readFileSync(path, "utf8");
      const requiredAll = assertion.allOf?.map((needle) =>
        String(interpolateValue(needle, options)),
      );
      const requiredAny = assertion.anyOf?.map((needle) =>
        String(interpolateValue(needle, options)),
      );
      if (requiredAll !== undefined) {
        const missing = requiredAll.filter((needle) => !content.includes(needle));
        if (missing.length > 0) {
          return fail(`${assertion.path} missing required content: ${missing.join(" | ")}`);
        }
      }
      if (requiredAny !== undefined) {
        const found = requiredAny.some((needle) => content.includes(needle));
        if (!found) {
          return fail(
            `${assertion.path} carries none of the required alternatives: ${requiredAny.join(" | ")}`,
          );
        }
      }
      return pass(`${assertion.path} contains the required content`);
    }
    case "file_not_contains": {
      const path = join(projectRoot, assertion.path);
      if (!existsSync(path)) {
        return pass(`${assertion.path} absent — nothing forbidden to find`);
      }
      const content = readFileSync(path, "utf8");
      const forbidden = assertion.forbidden.map((needle) =>
        String(interpolateValue(needle, options)),
      );
      const violations = forbidden.filter((needle) => content.includes(needle));
      return violations.length === 0
        ? pass(`${assertion.path} free of forbidden content`)
        : fail(`${assertion.path} contains forbidden content: ${violations.join(" | ")}`);
    }
    case "json_has_dep": {
      const manifestPath = join(projectRoot, assertion.path);
      if (!existsSync(manifestPath)) {
        return fail(`manifest missing: ${assertion.path}`);
      }
      let manifest: Record<string, Record<string, string>>;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        return fail(`manifest unparseable: ${assertion.path}`);
      }
      const present = (name: string): boolean =>
        manifest.dependencies?.[name] !== undefined ||
        manifest.devDependencies?.[name] !== undefined;
      const requiredAll =
        assertion.allOf === undefined
          ? undefined
          : assertion.allOf.map((name) => String(interpolateValue(name, options)));
      const requiredAny =
        assertion.anyOf === undefined
          ? undefined
          : assertion.anyOf.map((name) => String(interpolateValue(name, options)));
      if (requiredAll !== undefined) {
        const missing = requiredAll.filter((name) => !present(name));
        if (missing.length > 0) {
          return fail(`${assertion.path} missing deps: ${missing.join(", ")}`);
        }
      }
      if (requiredAny !== undefined && !requiredAny.some((name) => present(name))) {
        return fail(
          `${assertion.path} carries none of the accepted deps: ${requiredAny.join(", ")}`,
        );
      }
      return pass(`${assertion.path} carries the required dependencies`);
    }
    case "json_path_equals": {
      const manifestPath = join(projectRoot, assertion.path);
      if (!existsSync(manifestPath)) {
        return fail(`file missing: ${assertion.path}`);
      }
      let document: unknown;
      try {
        document = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        return fail(`file unparseable JSON: ${assertion.path}`);
      }
      const resolved = jsonPointerAt(document, assertion.pointer);
      if (!resolved.found) {
        return fail(`pointer ${assertion.pointer} not found in ${assertion.path}`);
      }
      const expected = interpolateValue(assertion.expected, options);
      return JSON.stringify(resolved.value) === JSON.stringify(expected)
        ? pass(`${assertion.pointer} === ${stringifyScalar(expected)}`)
        : fail(
            `${assertion.pointer} is ${stringifyScalar(resolved.value)} but ${stringifyScalar(expected)} was required`,
          );
    }
    case "css_compiles_clean": {
      const files = findCssFiles(projectRoot, assertion.cssGlob);
      if (files.length === 0) {
        return fail(
          `no CSS files matched ${assertion.cssGlob ?? "**/*.css (default scan)"} — nothing to verify`,
        );
      }
      const offenders: string[] = [];
      for (const file of files) {
        const content = readFileSync(file, "utf8");
        for (const directive of UNCOMPILED_DIRECTIVES) {
          if (content.includes(directive)) {
            offenders.push(`${file.slice(projectRoot.length + 1)} (${directive})`);
          }
        }
      }
      return offenders.length === 0
        ? pass(`${files.length} CSS file(s) compile clean`)
        : fail(`uncompiled directives found in: ${offenders.join(", ")}`);
    }
    case "command_exit_0": {
      const result = await runner(assertion.command, [...assertion.args], projectRoot, undefined);
      return result.ok
        ? pass(`${assertion.command} exited 0`)
        : fail(
            `${assertion.command} exited ${result.exitCode}: ${(result.stderr || result.stdout).slice(-400)}`,
          );
    }
  }
}

/** Runs every assertion for a target. Short-circuits on the FIRST failure. */
export async function verifyTargetAssertions(
  recipe: OrionRecipe,
  target: RecipeTarget,
  projectRoot: string,
  runner: RecipeExecRunner,
  options: Readonly<Record<string, unknown>> = {},
): Promise<readonly VerifyOutcome[]> {
  const outcomes: VerifyOutcome[] = [];
  for (const assertion of target.verify) {
    // Task 11D STEP 2: a when-gated assertion SKIPS cleanly when its
    // predicate is false (e.g. per-component file checks when the decided
    // component list is empty) — never a cryptic "none of [] exist".
    const whenValue = (assertion as { when?: unknown }).when;
    if (process.env["ORION_VERIFY_TRACE"] === "1") {
      console.error(
        `[verify] assertion ${assertion.kind} when=${JSON.stringify(whenValue ?? null)} nonEmpty=${JSON.stringify(
          (() => {
            try {
              return evaluatePredicate(projectRoot, whenValue as never, options);
            } catch (error) {
              return `THROWS: ${error instanceof Error ? error.message : String(error)}`;
            }
          })(),
        )} options-keys=${Object.keys(options).join(",")}`,
      );
    }
    if (
      whenValue !== undefined &&
      typeof whenValue === "object" &&
      !evaluatePredicate(projectRoot, whenValue as never, options)
    ) {
      continue;
    }
    // Verify-stage commands obey the SAME exec sandbox as steps.
    if (assertion.kind === "command_exit_0") {
      assertExecAllowed(recipe, assertion.command);
    }
    const outcome = await evaluateAssertion(projectRoot, assertion, options, runner);
    outcomes.push(outcome);
    if (!outcome.ok) {
      break;
    }
  }
  return outcomes;
}

/** Project manifest helper re-export for verifier consumers. */

/** Stat helper used by caller-side diagnostics. */
export function pathIsFile(absolutePath: string): boolean {
  try {
    return statSync(absolutePath).isFile();
  } catch {
    return false;
  }
}
