import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { EXIT_CODES, OrionError, type OrionRecipe, type RecipeStep } from "@orionstack/core";
import { runPathTool } from "@orionstack/exec";
import { matchRecipeTarget } from "./matcher";
import { evaluatePredicate } from "./predicate";
import {
  assertExecAllowed,
  assertNoSymlinkPath,
  assertRemoveAllowed,
  assertWriteAllowed,
} from "./sandbox";
import { verifyTargetAssertions, type VerifyOutcome } from "./verifier";

/**
 * Recipe executor (Task 11A STEP 2).
 *
 * Executes the 7 finite deterministic step kinds against a project root —
 * arg-array interpolation only (never shell concatenation), capability
 * sandbox enforcement on every command and write, mandatory `verify[]`
 * gates after the steps. `--dry-run` composes the full plan and executes
 * nothing. Tests inject runners; production uses the audited cross-OS
 * spawn policy from `@orionstack/exec` (zero `DEP0190` warnings).
 */

/** Result of one external command execution. */
export interface RecipeExecResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Injectable command runner (tests replace the real spawn). */
export type RecipeExecRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number | undefined,
) => Promise<RecipeExecResult> | RecipeExecResult;

/** Injectable `decide_options` resolver (the HOST owns any decision model). */
export type RecipeOptionResolver = (
  adapterId: string | undefined,
  questions: readonly string[] | undefined,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

/**
 * Production command runner: project-local `.bin` shim first (POSIX shebang
 * or Windows `.cmd` via cmd.exe — zero `DEP0190` warnings), PATH fallback
 * second through the audited cross-OS spawn helper. `shell: false` always.
 */
export function createDefaultExecRunner(): RecipeExecRunner {
  return (command, args, cwd, timeoutMs) => {
    const binDir = join(cwd, "node_modules", ".bin");
    const posixShim = join(binDir, command);
    const windowsShim = `${posixShim}.cmd`;
    if (process.platform !== "win32" && existsSync(posixShim)) {
      const result = spawnSync(posixShim, [...args], {
        cwd,
        shell: false,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
      });
      if (result.error === undefined) {
        return {
          ok: result.status === 0,
          exitCode: result.status,
          stdout: result.stdout ?? "",
          stderr: result.stderr ?? "",
        };
      }
    }
    if (process.platform === "win32" && existsSync(windowsShim)) {
      const result = spawnSync(
        "cmd.exe",
        ["/d", "/s", "/c", `${command} ${args.join(" ")}`.trim()],
        {
          cwd,
          shell: false,
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: 64 * 1024 * 1024,
        },
      );
      if (result.error === undefined) {
        return {
          ok: result.status === 0,
          exitCode: result.status,
          stdout: result.stdout ?? "",
          stderr: result.stderr ?? "",
        };
      }
    }
    const pathResult = runPathTool(command, args, {
      cwd,
      timeoutMs,
      maxBufferBytes: 64 * 1024 * 1024,
    });
    return {
      ok: pathResult.status === 0,
      exitCode: pathResult.status,
      stdout: pathResult.stdout,
      stderr: pathResult.stderr,
    };
  };
}

/** Options for one recipe execution. */
export interface ExecuteRecipeOptions {
  /** Absolute project root (or staging directory) the recipe operates on. */
  readonly projectRoot: string;
  /** Decided option values (`{{options.x}}` interpolation source). */
  readonly options?: Readonly<Record<string, unknown>>;
  /** Compose the plan, execute nothing. */
  readonly dryRun?: boolean;
  /** Command runner override (tests). */
  readonly execRunner?: RecipeExecRunner;
  /** `decide_options` resolver override (host-owned decision flow). */
  readonly optionResolver?: RecipeOptionResolver;
  /**
   * Files earlier steps/phases of the SAME run already wrote — later steps
   * may update them even with `overwrite: "never"` semantics at the target
   * boundary (loop-owned paths, mirrored from the decision loop).
   */
  readonly ownedPaths?: ReadonlySet<string>;
  /**
   * Base directory of the loaded recipe document (asset resolution for
   * `write_file.assetPath`). The loader supplies it; monorepo callers may
   * point it at the raw recipes tree.
   */
  readonly recipeBaseDir?: string;
}

/** The planned work for one target (dry-run reports this faithfully). */
export interface RecipePlanEntry {
  readonly step: RecipeStep;
  readonly selected: boolean;
  readonly reason: string;
}

/** Full result of one recipe execution. */
export interface ExecuteRecipeResult {
  readonly ok: boolean;
  readonly recipeId: string;
  readonly targetId: string;
  /** Executed/planned steps with selection reasons. */
  readonly plan: readonly RecipePlanEntry[];
  /** Files written, patched, or removed (real execution). */
  readonly touchedPaths: readonly string[];
  /** Verify-gate outcomes (empty under dry-run). */
  readonly verifyOutcomes: readonly VerifyOutcome[];
  /** Command output tail for diagnostics. */
  readonly output: string;
  /** True when nothing executed because the caller previewed only. */
  readonly dryRun: boolean;
}

/** Interpolates `{{options.x}}` into one arg and `{{...options.x}}` into many. */
export function interpolateArgs(
  args: readonly string[],
  options: Readonly<Record<string, unknown>>,
): readonly string[] {
  const out: string[] = [];
  for (const arg of args) {
    const spread = /^\{\{\.\.\.options\.([A-Za-z0-9_]+)\}\}$/.exec(arg);
    if (spread !== null) {
      const value = options[spread[1] as string];
      if (Array.isArray(value)) {
        out.push(...value.map((entry) => stringifyScalar(entry)));
      } else if (value !== undefined) {
        out.push(stringifyScalar(value));
      }
      continue;
    }
    const single = /\{\{options\.([A-Za-z0-9_]+)\}\}/g;
    let replaced = arg;
    replaced = replaced.replaceAll(single, (_full, key: string) => {
      const value = options[key];
      // Task 11D STEP 1: an unresolved option is a RECIPE BUG, never a
      // silent "" — the Antigravity dogfood wrote `"compilerOptions": ""`
      // into tsconfig.json because the runner omitted the option.
      if (value === undefined) {
        throw new OrionError(
          `Interpolation token "{{options.${key}}}" has no matching option — the runner must declare every option the recipe interpolates.`,
          {
            code: "CONFIG_INVALID",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            details: { token: `options.${key}`, availableKeys: Object.keys(options) },
            fixCommand: "Pass the missing option to the recipe runner (or fix the recipe).",
          },
        );
      }
      return stringifyScalar(value);
    });
    out.push(replaced);
  }
  return out;
}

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

/**
 * Deep value interpolation for non-arg surfaces (patch_json merge values,
 * write_file content, verify paths): a string that IS exactly
 * `{{options.x}}` resolves to the raw option value (any JSON type);
 * strings CONTAINING the token get inline substitution; objects and arrays
 * recurse. Unresolved tokens collapse to "".
 */
export function interpolateValue(
  value: unknown,
  options: Readonly<Record<string, unknown>>,
): unknown {
  if (typeof value === "string") {
    const full = /^\{\{options\.([A-Za-z0-9_]+)\}\}$/.exec(value);
    if (full !== null) {
      const resolved = options[full[1] as string];
      // Task 11D STEP 1: silent "" corrupted tsconfig.json's compilerOptions
      // on Windows (the runner omitted the option) — hard-fail instead.
      if (resolved === undefined) {
        throw new OrionError(
          `Interpolation token "{{options.${full[1]}}}" has no matching option — refusing to write an empty value.`,
          {
            code: "CONFIG_INVALID",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            details: {
              token: `options.${full[1]}`,
              availableKeys: Object.keys(options),
              target: JSON.stringify(value).slice(0, 120),
            },
            fixCommand: "Pass the missing option to the recipe runner (or fix the recipe).",
          },
        );
      }
      return resolved;
    }
    return value.replaceAll(/\{\{options\.([A-Za-z0-9_]+)\}\}/g, (_full, key: string) => {
      const resolved = options[key];
      if (resolved === undefined) {
        throw new OrionError(
          `Interpolation token "{{options.${key}}}" has no matching option — refusing to write an empty value.`,
          {
            code: "CONFIG_INVALID",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            details: { token: `options.${key}` },
          },
        );
      }
      return stringifyScalar(resolved);
    });
  }
  if (Array.isArray(value)) {
    return value.map((entry) => interpolateValue(entry, options));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, interpolateValue(entry, options)]),
    );
  }
  return value;
}

/** Copies a recipe-relative asset byte-for-byte (binary-safe). */
function resolveAssetPath(assetPath: string, recipeBaseDir: string): string {
  // Assets live inside the recipe folder (bundled built-ins keep their
  // folder shape in dist/builtin-recipes/<recipe>/assets/...). The executor
  // probes the recipe base directory first, then this package's neighbors.
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(recipeBaseDir, assetPath),
    join(recipeBaseDir, "..", assetPath),
    join(here, assetPath),
    assetPath,
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new OrionError(`Recipe asset not found: ${assetPath}`, {
    code: "INTERNAL_ERROR",
    details: { assetPath, recipeBaseDir, probed: candidates },
  });
}

/** Deep merge: objects merge, arrays union (dedupe, insertion order), scalars replace. */
export function deepMergeJson(
  target: Record<string, unknown>,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    const existing = out[key];
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      typeof existing === "object" &&
      existing !== null &&
      !Array.isArray(existing)
    ) {
      out[key] = deepMergeJson(
        existing as Record<string, unknown>,
        value as Record<string, unknown>,
      );
      continue;
    }
    if (Array.isArray(value) && Array.isArray(existing)) {
      // Task 11E BUG 2: case-insensitive array union (the Windows dogfood
      // had duplicate "lib" entries: "DOM" vs "dom" from different patches).
      const seen = new Set<string>();
      const merged: unknown[] = [];
      for (const entry of [...existing, ...value]) {
        const normalized = typeof entry === "string" ? entry.toLowerCase() : JSON.stringify(entry);
        if (!seen.has(normalized)) {
          seen.add(normalized);
          merged.push(entry);
        }
      }
      out[key] = merged;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Executes one recipe against its matching target. */
export async function executeRecipe(
  recipe: OrionRecipe,
  execOptions: ExecuteRecipeOptions,
): Promise<ExecuteRecipeResult> {
  const matched = matchRecipeTarget(recipe, execOptions.projectRoot, execOptions.options ?? {});
  const match = matched.target;
  const options = execOptions.options ?? {};
  const dryRun = execOptions.dryRun === true;
  const runner = execOptions.execRunner ?? createDefaultExecRunner();
  const owned = execOptions.ownedPaths ?? new Set<string>();
  const plan: RecipePlanEntry[] = [];
  const touched: string[] = [];
  const outputLines: string[] = [];

  for (const step of match.steps) {
    const selected =
      step.when === undefined || evaluatePredicate(execOptions.projectRoot, step.when, options);
    plan.push({
      step,
      selected,
      reason:
        step.when === undefined
          ? "unconditional"
          : selected
            ? "predicate matched"
            : "predicate rejected",
    });
    if (!selected) {
      continue;
    }
    if (dryRun) {
      outputLines.push(`[dry-run] ${step.kind}:${step.id}`);
      continue;
    }
    switch (step.kind) {
      case "exec": {
        assertExecAllowed(recipe, step.command);
        const rawCwd = step.cwd === undefined ? "." : String(interpolateValue(step.cwd, options));
        const cwd = join(execOptions.projectRoot, rawCwd);
        assertNoSymlinkPath(execOptions.projectRoot, cwd);
        const args = interpolateArgs(step.args, options);
        const result = await runner(step.command, args, cwd, step.timeoutMs);
        if (!result.ok) {
          throw new OrionError(`Recipe step "${step.id}" failed (exit ${result.exitCode}).`, {
            code: "INTERNAL_ERROR",
            exitCode: EXIT_CODES.RUNTIME_ERROR,
            details: {
              recipeId: recipe.id,
              stepId: step.id,
              command: step.command,
              args,
              stdout: result.stdout.slice(-2000),
              stderr: result.stderr.slice(-2000),
            },
            fixCommand: `Re-run with --json to inspect the failing recipe step "${step.id}".`,
          });
        }
        outputLines.push(`${step.id}: exit 0`);
        break;
      }
      case "ensure_deps": {
        assertWriteAllowed(recipe, execOptions.projectRoot, "package.json");
        const manifestPath = join(execOptions.projectRoot, "package.json");
        const manifest = existsSync(manifestPath)
          ? (JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>)
          : {};
        const deps = { ...(manifest["dependencies"] as Record<string, string> | undefined) };
        const devDeps = { ...(manifest["devDependencies"] as Record<string, string> | undefined) };
        let changed = false;
        const interpolatedDeps = interpolateValue(step.dependencies ?? {}, options) as Record<
          string,
          string
        >;
        const interpolatedDevDeps = interpolateValue(step.devDependencies ?? {}, options) as Record<
          string,
          string
        >;
        for (const [name, version] of Object.entries(interpolatedDeps)) {
          if (deps[name] !== version) {
            deps[name] = version;
            changed = true;
          }
        }
        for (const [name, version] of Object.entries(interpolatedDevDeps)) {
          if (devDeps[name] !== version) {
            devDeps[name] = version;
            changed = true;
          }
        }
        if (changed) {
          const merged = {
            ...manifest,
            dependencies: sortRecord(deps),
            devDependencies: sortRecord(devDeps),
          };
          writeFileSync(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
          if (!touched.includes("package.json")) {
            touched.push("package.json");
          }
        }
        if (step.install === true) {
          const pmResult = runPathTool("pnpm", ["install", "--no-frozen-lockfile"], {
            cwd: execOptions.projectRoot,
            timeoutMs: 300_000,
          });
          if (pmResult.status !== 0) {
            throw new OrionError(`Recipe step "${step.id}" install failed.`, {
              code: "INTERNAL_ERROR",
              exitCode: EXIT_CODES.RUNTIME_ERROR,
              details: { stderr: pmResult.stderr.slice(-2000) },
            });
          }
          outputLines.push(`${step.id}: deps merged + installed`);
        } else {
          outputLines.push(`${step.id}: deps merged (install deferred)`);
        }
        break;
      }
      case "patch_json": {
        assertWriteAllowed(recipe, execOptions.projectRoot, step.path);
        const targetPath = join(execOptions.projectRoot, step.path);
        if (!existsSync(targetPath)) {
          throw new OrionError(`Recipe step "${step.id}": patch target missing (${step.path}).`, {
            code: "INTERNAL_ERROR",
            details: { path: step.path },
          });
        }
        const document = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
        const merged = deepMergeJson(
          document,
          interpolateValue(step.merge, options) as Record<string, unknown>,
        );
        writeFileSync(targetPath, `${JSON.stringify(merged, null, 2)}\n`);
        if (!touched.includes(step.path)) {
          touched.push(step.path);
        }
        outputLines.push(`${step.id}: patched ${step.path}`);
        break;
      }
      case "patch_css": {
        assertWriteAllowed(recipe, execOptions.projectRoot, step.path);
        const targetPath = join(execOptions.projectRoot, step.path);
        if (!existsSync(targetPath)) {
          throw new OrionError(`Recipe step "${step.id}": css target missing (${step.path}).`, {
            code: "INTERNAL_ERROR",
            details: { path: step.path },
          });
        }
        let content = readFileSync(targetPath, "utf8");
        if (step.mode === "ensure_import") {
          const lines = (step.imports ?? [])
            .filter((entry) => !content.includes(entry))
            .map((entry) => `@import "${entry}";`);
          if (lines.length > 0) {
            content = `${lines.join("\n")}\n${content}`;
          }
        } else {
          const tokens = step.tokens ?? {};
          for (const [token, value] of Object.entries(tokens)) {
            const declaration = `${token}: ${value};`;
            if (!content.includes(declaration)) {
              content = `${content.trimEnd()}\n  ${declaration}\n`;
            }
          }
        }
        writeFileSync(targetPath, content);
        if (!touched.includes(step.path)) {
          touched.push(step.path);
        }
        outputLines.push(`${step.id}: patched ${step.path} (${step.mode})`);
        break;
      }
      case "write_file": {
        assertWriteAllowed(recipe, execOptions.projectRoot, step.path);
        assertNoSymlinkPath(execOptions.projectRoot, join(execOptions.projectRoot, step.path));
        const targetPath = join(execOptions.projectRoot, step.path);
        const exists = existsSync(targetPath);
        const policy = step.overwrite ?? "if_pristine";
        const isOwned = owned.has(step.path.split("\\").join("/"));
        if (exists && policy === "never" && !isOwned) {
          outputLines.push(`${step.id}: skipped existing ${step.path}`);
          break;
        }
        if (exists && policy === "if_pristine" && !isOwned) {
          // Pristine policy without a recorded hash: refuse to clobber a
          // user-owned file. The host records pristine hashes at init.
          outputLines.push(`${step.id}: kept user-owned ${step.path}`);
          break;
        }
        mkdirSync(dirname(targetPath), { recursive: true });
        if (step.assetPath !== undefined) {
          const source = resolveAssetPath(
            step.assetPath,
            execOptions.recipeBaseDir ?? dirname(fileURLToPath(import.meta.url)),
          );
          writeFileSync(targetPath, readFileSync(source));
        } else if (step.content !== undefined) {
          writeFileSync(targetPath, String(interpolateValue(step.content, options)));
        } else {
          throw new OrionError(`Recipe step "${step.id}": write_file needs content or assetPath.`, {
            code: "INTERNAL_ERROR",
            details: { path: step.path },
          });
        }
        if (!touched.includes(step.path)) {
          touched.push(step.path);
        }
        outputLines.push(`${step.id}: wrote ${step.path}`);
        break;
      }
      case "remove_file": {
        assertRemoveAllowed(recipe, execOptions.projectRoot, step.path);
        const targetPath = join(execOptions.projectRoot, step.path);
        if (existsSync(targetPath)) {
          rmSync(targetPath, { force: true });
          if (!touched.includes(step.path)) {
            touched.push(step.path);
          }
          outputLines.push(`${step.id}: removed ${step.path}`);
        }
        break;
      }
      case "decide_options": {
        if (execOptions.optionResolver === undefined) {
          throw new OrionError(
            `Recipe step "${step.id}" requires a decide_options resolver but none was provided.`,
            { code: "MISSING_REQUIRED_FLAGS", exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS },
          );
        }
        const resolved = await execOptions.optionResolver(step.adapterId, step.questions);
        for (const [key, value] of Object.entries(resolved)) {
          (options as Record<string, unknown>)[key] = value;
        }
        outputLines.push(`${step.id}: resolved ${Object.keys(resolved).length} option(s)`);
        break;
      }
    }
  }

  if (dryRun) {
    return {
      ok: true,
      recipeId: recipe.id,
      targetId: match.id,
      plan,
      touchedPaths: [],
      verifyOutcomes: [],
      output: outputLines.join("\n"),
      dryRun: true,
    };
  }

  // STRICT GATE RULE: verify[] runs immediately after the target's steps.
  const outcomes = await verifyTargetAssertions(
    recipe,
    match,
    execOptions.projectRoot,
    runner,
    options,
  );
  const failed = outcomes.filter((outcome) => !outcome.ok);
  if (failed.length > 0) {
    throw new OrionError(
      `The recipe "${recipe.id}" (target "${match.id}") failed its verify gates.`,
      {
        code: "RECIPE_VERIFY_FAILED",
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        details: {
          recipeId: recipe.id,
          targetId: match.id,
          failedAssertions: failed.map((outcome) => ({
            kind: outcome.assertion.kind,
            detail: outcome.detail,
          })),
        },
        fixCommand: "Fix the reported postcondition failure, then re-run the recipe.",
      },
    );
  }

  return {
    ok: true,
    recipeId: recipe.id,
    targetId: match.id,
    plan,
    touchedPaths: touched,
    verifyOutcomes: outcomes,
    output: outputLines.join("\n"),
    dryRun: false,
  };
}

/** Sorts a record alphabetically (stable manifests). */
function sortRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((name) => [name, record[name] as string]),
  );
}

/** Lists a directory's immediate entries (loader/asset helpers). */
export function listDirEntries(dir: string): readonly string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** createRequire bound to this module (loader uses it for .mjs recipes). */
export function localRequire(): NodeRequire {
  return createRequire(fileURLToPath(import.meta.url));
}
