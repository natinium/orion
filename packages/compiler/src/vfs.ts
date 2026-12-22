import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

import { Volume, type IFs } from "memfs";
import { EXIT_CODES, OrionError } from "@orionstack/core";

/**
 * In-memory composition layer for every Orion compiler surface.
 *
 * Compilers NEVER write straight to disk: they compose the full intended
 * file set inside a `memfs` volume first, so `--dry-run` / `--diff` are
 * faithful previews and the guardrail flush chain is the ONLY disk writer.
 */

/** Windows drive-letter absolute paths (`C:\`, `C:/`). */
const DRIVE_LETTER_PATTERN = /^[a-zA-Z]:[\\/]/;

/** Windows UNC paths (`\\server\share`). */
const UNC_PATTERN = /^\\\\/;

/** Files larger than this are never copied into a VFS (binary/build junk). */
const MAX_COPY_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Read/write facade over a `memfs` volume. Paths are POSIX-style and always
 * interpreted relative to the volume root, mirroring how the flush chain
 * joins them onto a real project root.
 */
export class VirtualFileSystem {
  private readonly vol: IFs;

  constructor() {
    this.vol = new Volume() as unknown as IFs;
  }

  /** Whether `relPath` exists inside the volume. */
  exists(relPath: string): boolean {
    return this.vol.existsSync(toVolumePath(relPath));
  }

  /** Reads a UTF-8 file from the volume. */
  readFile(relPath: string): string {
    return this.vol.readFileSync(toVolumePath(relPath), { encoding: "utf8" }) as string;
  }

  /** Writes a UTF-8 file into the volume, creating parent directories. */
  writeFile(relPath: string, content: string): void {
    const volumePath = toVolumePath(relPath);
    const dir = dirname(volumePath);
    if (!this.vol.existsSync(dir)) {
      this.vol.mkdirSync(dir, { recursive: true });
    }
    this.vol.writeFileSync(volumePath, content, { encoding: "utf8" });
  }

  /** Lists every file in the volume as normalized relative POSIX paths. */
  listFiles(): string[] {
    return Object.keys(this.toJson()).sort();
  }

  /** Snapshot of every file (relative path → UTF-8 content). */
  toJson(): Record<string, string> {
    const json = this.vol.toJSON() as Record<string, string | null>;
    const files: Record<string, string> = {};
    for (const [key, value] of Object.entries(json)) {
      if (typeof value === "string") {
        files[key.replace(/^\//, "")] = value;
      }
    }
    return files;
  }
}

/** Normalizes a user-supplied relative path into a memfs volume path. */
function toVolumePath(relPath: string): string {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//, "");
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

/** Creates an empty {@link VirtualFileSystem}. */
export function createVfs(): VirtualFileSystem {
  return new VirtualFileSystem();
}

/**
 * Asserts `targetRelOrAbs` is a SAFE write destination under `rootDir`.
 *
 * Refuses (with `PATH_VIOLATION`, exit code 4):
 * 1. `..` traversal — the canonical path must stay strictly inside `rootDir`.
 * 2. Windows cross-drive escapes (`C:\…`, UNC `\\server\…`) that leave root.
 * 3. Writes THROUGH symlinks: every real-disk segment between `rootDir` and
 *    the target is `lstat`-ed; an existing symlink ancestor or target aborts
 *    the write before any byte touches disk.
 *
 * `rootDir` itself is intentionally not checked for symlinks (macOS `/tmp`
 * and `/var` are legitimate symlinked prefixes).
 */
export function assertSafeWritePath(rootDir: string, targetRelOrAbs: string): void {
  if (typeof targetRelOrAbs !== "string" || targetRelOrAbs.trim() === "") {
    throw pathViolation(targetRelOrAbs, "empty path");
  }

  const raw = targetRelOrAbs;
  if (DRIVE_LETTER_PATTERN.test(raw) || UNC_PATTERN.test(raw)) {
    const winResolved = resolve(rootDir, raw);
    if (!winResolved.startsWith(`${resolve(rootDir)}${sep}`)) {
      throw pathViolation(raw, "resolved path escapes the project root");
    }
  }

  if (raw.split(/[\\/]/).includes("..")) {
    throw pathViolation(raw, "`..` path traversal is not allowed");
  }

  const root = resolve(rootDir);
  const target = isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
  if (target === root || !target.startsWith(`${root}${sep}`)) {
    throw pathViolation(raw, "resolved path escapes the project root");
  }

  // Real-disk symlink refusal: lstat every existing segment from root down.
  const relativeSegments = target.slice(root.length + 1).split(sep);
  let probe = root;
  for (const segment of relativeSegments) {
    probe = `${probe}${sep}${segment}`;
    const stats = lstatSync(probe, { throwIfNoEntry: false });
    if (stats && stats.isSymbolicLink()) {
      throw pathViolation(raw, `path traverses the symlink "${probe}"`);
    }
  }
}

function pathViolation(rawPath: string, reason: string): OrionError {
  return new OrionError(`Refusing unsafe write path "${rawPath}": ${reason}.`, {
    code: "PATH_VIOLATION",
    details: { path: rawPath, reason },
    exitCode: EXIT_CODES.SECURITY_VIOLATION,
    fixCommand: "Write inside the project root and remove any symlinked paths in the way.",
  });
}

/**
 * Copies a real file into the vfs at `relPath`, refusing unsafe destinations.
 */
export function copyRealFileIntoVfs(
  vfs: VirtualFileSystem,
  rootDir: string,
  sourceAbsPath: string,
  relPath: string,
): void {
  assertSafeWritePath(rootDir, relPath);
  vfs.writeFile(normalizeRelPath(relPath), readFileSync(sourceAbsPath, "utf8"));
}

/**
 * Recursively walks a real directory, returning absolute UTF-8 file paths.
 * Directory-level exclusion happens first, so excluded trees are never
 * traversed, and oversized files are skipped (never copied into a VFS).
 */
export function walkRealDirectory(
  dir: string,
  options?: { excludeSegments?: readonly string[] },
): string[] {
  const exclude = new Set(options?.excludeSegments ?? []);
  const files: string[] = [];
  const stack: string[] = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (!existsSync(current)) {
      continue;
    }
    for (const dirent of readdirSync(current, { withFileTypes: true })) {
      const fullPath = `${current}/${dirent.name}`;
      if (dirent.isDirectory()) {
        if (!exclude.has(dirent.name)) {
          stack.push(fullPath);
        }
        continue;
      }
      if (dirent.isFile() && statSync(fullPath).size < MAX_COPY_FILE_BYTES) {
        files.push(fullPath);
      }
    }
  }
  return files.sort();
}

/**
 * Ensures the real parent directory of `absolutePath` exists (used by the
 * flush chain before writing).
 */
export function ensureRealDir(absolutePath: string): void {
  mkdirSync(dirname(absolutePath), { recursive: true });
}

/** Removes backslashes and a leading `./` from a relative path. */
export function normalizeRelPath(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\.\//, "");
}
