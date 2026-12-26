import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { createTwoFilesPatch } from "diff";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { assertSafeWritePath, ensureRealDir } from "../vfs";
import type { VirtualFileSystem } from "../vfs";
import { isContentSame } from "./compare";
import { mergeEnvFile } from "./env-merge";

/**
 * The ONLY writer allowed to touch real disk. Every compiler surface (init,
 * feature, ui, sync, eject) composes its intended file set in a VFS, then
 * flushes through these guardrails — the same mutation discipline as
 * shadcn-grade scaffolding tools, with Orion's explicit fail-fast semantics.
 */

/** A user-owned file whose disk content differs from the intended content. */
export interface FlushConflict {
  /** Project-relative path. */
  readonly path: string;
  /** Unified diff (existing → intended). */
  readonly diff: string;
}

/** Full outcome of a guarded flush. */
export interface FlushResult {
  /** Files created (or planned, under `--dry-run`/`--diff`). */
  readonly written: readonly string[];
  /** Files already identical on disk (no write needed). */
  readonly skipped: readonly string[];
  /** `.env*` files whose missing keys were appended (secrets preserved). */
  readonly merged: readonly { readonly addedKeys: readonly string[]; readonly path: string }[];
  /** Machine-owned or explicitly `--overwrite` files updated in place. */
  readonly updated: readonly string[];
  /** User-owned conflicts (recorded under `--dry-run`/`--diff`). */
  readonly conflicts: readonly FlushConflict[];
  /** True when nothing was written because `--dry-run`/`--diff` was set. */
  readonly dryRun: boolean;
}

/** Prompt callback decision for a conflicting user-owned file. */
export type PromptOverwriteDecision = "abort" | "overwrite" | "skip";

/** TTY-aware prompt callback injected by the CLI. */
export type PromptOverwrite = (
  filePath: string,
  diffText: string,
) => PromptOverwriteDecision | Promise<PromptOverwriteDecision>;

/** Options for {@link flushVfsWithGuardrails}. */
export interface FlushOptions {
  /** Absolute project root every VFS path is joined onto. */
  readonly projectRoot: string;
  /** Composed file set (relative POSIX paths → intended UTF-8 content). */
  readonly vfs: VirtualFileSystem;
  /** Preview mode: touch zero disk files, still report planned writes. */
  readonly dryRun?: boolean;
  /** Implies `dryRun: true` and populates per-file unified diffs. */
  readonly diff?: boolean;
  /** Explicitly overwrite conflicting user-owned files. */
  readonly overwrite?: boolean;
  /** TTY probe override; defaults to `process.stdout.isTTY`. */
  readonly isTTY?: boolean;
  /** Interactive overwrite prompt (TTY only). */
  readonly promptOverwrite?: PromptOverwrite;
  /**
   * Allow in-place updates of machine-owned files (`.orion/**`, `orion.json`).
   * `true` for sync-style flows; user-owned files still go through conflicts.
   */
  readonly machineOwnedUpdate?: boolean;
  /**
   * Files the CURRENT decision-loop run already created/updated in earlier
   * steps (Task 10E STEP 2). A multi-step repair MUST be allowed to update
   * its own earlier output without `--overwrite` — these paths are classified
   * as loop-owned updates instead of user-owned conflicts. Pre-existing user
   * files are unaffected.
   */
  readonly loopOwnedPaths?: readonly string[];
  /**
   * Pristine post-`orion init` content hashes (Task 10G STEP 2), loaded from
   * `.orion/scaffold.json`. When the on-disk content of a conflicting target
   * still hashes to its recorded pristine value, the user has NOT edited it
   * since init and the Decision Loop may update it cleanly WITHOUT
   * `--overwrite`; a hash mismatch (manual user edit) keeps the strict
   * MISSING_REQUIRED_FLAGS conflict guard.
   */
  readonly pristineHashes?: Readonly<Record<string, string>>;
}

/** Internal classification of one VFS entry against real disk. */
type FlushAction =
  | { readonly kind: "create" }
  | { readonly kind: "skip" }
  | { readonly addedKeys: readonly string[]; readonly content: string; readonly kind: "merge" }
  | { readonly content: string; readonly kind: "machine-update" }
  | { readonly content: string; readonly diff: string; readonly kind: "conflict" };

/** Files Orion regenerates and therefore may update without prompting. */
function isMachineOwned(relPath: string): boolean {
  return relPath === "orion.json" || relPath.startsWith(".orion/");
}

/**
 * Marker line inside the machine-managed canvas smoke test. A disk file that
 * still carries it is Orion-generated output (not a user document), so the
 * Decision Loop may regenerate it with the new workspace (Task 10E STEP 3).
 */
export const GENERATED_CANVAS_TEST_MARKER = "Machine-managed by Orion";

/** Env files merge keys instead of conflicting. */
function isEnvFile(relPath: string): boolean {
  const base = relPath.split("/").pop() ?? relPath;
  return base.startsWith(".env");
}

/**
 * Marker inside the pristine base-canvas placeholder files ("Clean canvas:
 * Orion's decision loop replaces this page…"). A file still carrying it has
 * never been touched by the user, so the Decision Loop may replace it
 * without `--overwrite` (Task 10C live fix: the documented
 * `orion build "<prompt>"` happy path must work on a fresh canvas).
 */
const CANVAS_PLACEHOLDER_MARKER = "Orion's decision loop replaces this page";

/** True when the on-disk file is still the untouched canvas placeholder. */
function isPristineCanvasPlaceholder(diskContent: string): boolean {
  return diskContent.includes(CANVAS_PLACEHOLDER_MARKER);
}

/**
 * True when the intended package.json differs from disk ONLY by adding
 * dependency/devDependency entries (never editing or removing existing
 * ones) — the compiler's pinned dep merge. Additive-only merges are safe
 * to apply without prompting; any other delta stays a user-owned conflict.
 */
function isAdditiveDependencyMerge(diskContent: string, intended: string): boolean {
  try {
    const disk = JSON.parse(diskContent) as Record<string, unknown>;
    const next = JSON.parse(intended) as Record<string, unknown>;
    const depBlocks = ["dependencies", "devDependencies"] as const;
    for (const [section, block] of Object.entries(disk)) {
      if ((depBlocks as readonly string[]).includes(section)) continue;
      if (JSON.stringify(block) !== JSON.stringify(next[section])) return false;
    }
    for (const section of depBlocks) {
      const before = (disk[section] ?? {}) as Record<string, unknown>;
      const after = (next[section] ?? {}) as Record<string, unknown>;
      for (const [name, version] of Object.entries(before)) {
        if (after[name] !== version) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Files whose PRISTINE post-`orion init` SHA-256 rides `.orion/scaffold.json`
 * (Task 10G STEP 2). Shared by `orion init` (writes the hashes) and the build
 * compiler (loads + refreshes them after a successful build).
 */
export const PRISTINE_TRACKED_PATHS = [
  "src/app/page.tsx",
  "src/app/layout.tsx",
  "src/app/globals.css",
  "src/__tests__/base-smoke.test.tsx",
] as const;

/** SHA-256 of a UTF-8 file content (the pristine-hash primitive). */
export function sha256Hex(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * True when the on-disk content still matches the recorded PRISTINE
 * post-`orion init` hash (Task 10G STEP 2): the user never edited the file,
 * so Orion's own generated update may replace it without `--overwrite`.
 */
function isPristineRecordedContent(
  relPath: string,
  diskContent: string,
  pristineHashes: Readonly<Record<string, string>> | undefined,
): boolean {
  const pristine = pristineHashes?.[relPath];
  return pristine !== undefined && sha256Hex(diskContent) === pristine;
}

/**
 * Flushes the VFS onto disk under the full guardrail chain:
 *
 * 1. `assertSafeWritePath` on every target (traversal/symlink refusal).
 * 2. New files are written (or recorded, in dry-run).
 * 3. Identical files are skipped.
 * 4. `.env*` files are key-merged (existing secrets never touched).
 * 5. Machine-owned files (`.orion/**`, `orion.json`) update in place when
 *    `machineOwnedUpdate` is set.
 * 6. User-owned conflicts: `--dry-run`/`--diff` records diffs; non-TTY runs
 *    fail fast with exit code 2 listing EVERY conflicting file and an
 *    `--overwrite` hint; TTY runs consult the `promptOverwrite` callback
 *    (abort → exit code 3).
 */
export async function flushVfsWithGuardrails(options: FlushOptions): Promise<FlushResult> {
  const dryRun = options.dryRun === true || options.diff === true;
  const isTTY = options.isTTY ?? process.stdout.isTTY ?? false;
  const machineOwnedUpdate = options.machineOwnedUpdate ?? true;
  const loopOwned = new Set(
    (options.loopOwnedPaths ?? []).map((path) => path.replaceAll("\\", "/")),
  );
  const root = resolveRoot(options.projectRoot);

  // Pass 1 — classify every entry (no writes; unsafe paths abort here).
  const actions = new Map<string, FlushAction>();
  for (const relPath of options.vfs.listFiles()) {
    assertSafeWritePath(root, relPath);
    const intended = options.vfs.readFile(relPath);
    const targetAbsolute = `${root}${sep}${relPath}`;
    const diskExists = existsSync(targetAbsolute);

    if (!diskExists) {
      actions.set(relPath, { kind: "create" });
      continue;
    }

    const diskContent = readFileSync(targetAbsolute, "utf8");
    if (isContentSame(diskContent, intended, { filePath: relPath, srcDir: "src" })) {
      actions.set(relPath, { kind: "skip" });
      continue;
    }

    if (isEnvFile(relPath)) {
      const mergeResult = mergeEnvFile(diskContent, intended);
      actions.set(
        relPath,
        mergeResult.addedKeys.length === 0
          ? { kind: "skip" }
          : { content: mergeResult.content, kind: "merge", addedKeys: mergeResult.addedKeys },
      );
      continue;
    }

    if (isMachineOwned(relPath)) {
      actions.set(relPath, { content: intended, kind: "machine-update" });
      continue;
    }

    // Loop-owned: this run wrote the file in an earlier step — updating it
    // again is the repair path, not a user conflict (Task 10E STEP 2).
    if (loopOwned.has(relPath)) {
      actions.set(relPath, { content: intended, kind: "machine-update" });
      continue;
    }

    // The machine-managed canvas smoke test, the pristine canvas placeholder
    // and additive-only dependency merges are Orion-owned by contract —
    // replace/apply without prompting.
    if (
      (relPath === "src/__tests__/base-smoke.test.tsx" &&
        diskContent.includes(GENERATED_CANVAS_TEST_MARKER)) ||
      isPristineCanvasPlaceholder(diskContent) ||
      (relPath === "package.json" && isAdditiveDependencyMerge(diskContent, intended))
    ) {
      actions.set(relPath, { content: intended, kind: "machine-update" });
      continue;
    }

    // Pristine recorded content (Task 10G STEP 2): the disk file still hashes
    // to the `orion init` value — the user never touched it, so the guarded
    // update proceeds cleanly instead of demanding `--overwrite`.
    if (isPristineRecordedContent(relPath, diskContent, options.pristineHashes)) {
      actions.set(relPath, { content: intended, kind: "machine-update" });
      continue;
    }

    actions.set(relPath, {
      content: intended,
      diff: unifiedDiff(relPath, diskContent, intended),
      kind: "conflict",
    });
  }

  // Pass 2 — fail fast on unresolvable user-owned conflicts BEFORE writing.
  const conflictPaths = [...actions.entries()]
    .filter(([, action]) => action.kind === "conflict")
    .map(([relPath]) => relPath);
  if (conflictPaths.length > 0 && !dryRun && options.overwrite !== true) {
    if (!isTTY || options.promptOverwrite === undefined) {
      throw new OrionError(
        `Refusing to overwrite user-owned file(s): ${conflictPaths.join(", ")}.`,
        {
          code: "MISSING_REQUIRED_FLAGS",
          details: { conflictingFiles: conflictPaths },
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          fixCommand: "Re-run with --overwrite, or preview first with --diff.",
        },
      );
    }
  }

  // Pass 3 — execute.
  const written: string[] = [];
  const skipped: string[] = [];
  const merged: { addedKeys: readonly string[]; path: string }[] = [];
  const updated: string[] = [];
  const conflicts: FlushConflict[] = [];

  for (const [relPath, action] of actions.entries()) {
    const targetAbsolute = `${root}${sep}${relPath}`;
    switch (action.kind) {
      case "create": {
        if (!dryRun) {
          ensureRealDir(targetAbsolute);
          writeFileSync(targetAbsolute, options.vfs.readFile(relPath), "utf8");
        }
        written.push(relPath);
        continue;
      }
      case "skip": {
        skipped.push(relPath);
        continue;
      }
      case "merge": {
        if (!dryRun) {
          writeFileSync(targetAbsolute, action.content, "utf8");
        }
        merged.push({ addedKeys: action.addedKeys, path: relPath });
        continue;
      }
      case "machine-update": {
        if (machineOwnedUpdate && !dryRun) {
          writeFileSync(targetAbsolute, action.content, "utf8");
        }
        updated.push(relPath);
        continue;
      }
      case "conflict": {
        if (dryRun) {
          conflicts.push({ diff: action.diff, path: relPath });
          continue;
        }
        if (options.overwrite === true) {
          writeFileSync(targetAbsolute, action.content, "utf8");
          updated.push(relPath);
          continue;
        }
        // TTY + prompt callback (guaranteed by pass 2).
        const decision = await options.promptOverwrite!(relPath, action.diff);
        if (decision === "overwrite") {
          writeFileSync(targetAbsolute, action.content, "utf8");
          updated.push(relPath);
          continue;
        }
        if (decision === "skip") {
          skipped.push(relPath);
          continue;
        }
        throw new OrionError(`Aborted by the user at conflicting file "${relPath}".`, {
          code: "ABORTED",
          details: { conflictingFiles: conflictPaths },
          exitCode: EXIT_CODES.ABORTED_CONFIRMATION,
          fixCommand: "Re-run with --overwrite to accept Orion's version.",
        });
      }
    }
  }

  return { conflicts, dryRun, merged, skipped, updated, written };
}

/** Validates and resolves the project root up front. */
function resolveRoot(projectRoot: string): string {
  if (projectRoot.trim() === "") {
    throw new OrionError("projectRoot must be a non-empty directory.", {
      code: "CONFIG_INVALID",
    });
  }
  return resolve(projectRoot);
}

function unifiedDiff(relPath: string, diskContent: string, intendedContent: string): string {
  return createTwoFilesPatch(
    `a/${relPath}`,
    `b/${relPath}`,
    diskContent,
    intendedContent,
    "existing",
    "orion",
  );
}
