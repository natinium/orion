import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { Project } from "ts-morph";
import type { SourceFile } from "ts-morph";

/**
 * Fast deterministic AST + text scanner over a project's `src` tree.
 *
 * Everything is computed ONCE per scan and shared by every rule: raw text,
 * POSIX-relative paths, import specifiers, and lazily-parsed ts-morph source
 * files (in-memory — never resolves node_modules, never writes to disk).
 * All comparisons use POSIX separators so Linux/macOS/Windows produce
 * byte-identical findings.
 */

/** One scanned file: text + lazy AST + normalized metadata. */
export interface ScannedFile {
  /** POSIX-relative path from the project root (e.g. `src/app/api/mcp/route.ts`). */
  readonly relPath: string;
  /** CRLF-normalized file text (Windows checkouts produce identical scans). */
  readonly text: string;
  /** Import specifiers declared by this file (source order, deduped). */
  readonly imports: readonly string[];
  /** Lazy ts-morph source file — only parse when a rule needs the AST. */
  getSourceFile(): SourceFile;
}

/** Directory segments never scanned (build output, deps, caches). */
const SKIP_DIRS = new Set([
  ".git",
  ".next",
  ".orion",
  ".turbo",
  "dist",
  "node_modules",
  "playwright-report",
  "test-results",
]);

/** Extensions scanned by the static rules. */
const SCAN_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"]);

/** The scoped rule surfaces shared across rules. */
export interface ProjectScan {
  readonly projectRoot: string;
  /** Every scanned file under `src/`, sorted by POSIX path. */
  readonly files: readonly ScannedFile[];
  /** `src/proxy.ts` / `src/middleware.ts` when present. */
  readonly proxyFiles: readonly ScannedFile[];
  /** `next.config.{ts,mts,js,mjs}` when present. */
  readonly nextConfigFiles: readonly ScannedFile[];
  /** Files under `src/features/**`. */
  readonly featureFiles: readonly ScannedFile[];
  /** Files under `src/app/**`. */
  readonly appFiles: readonly ScannedFile[];
  /** Files under `src/components/**`. */
  readonly componentFiles: readonly ScannedFile[];
  /** Files under `src/db/**`. */
  readonly dbFiles: readonly ScannedFile[];
  /** Files under `src/lib/**`. */
  readonly libFiles: readonly ScannedFile[];
}

function walkFiles(rootDir: string, baseRel: string): string[] {
  const found: string[] = [];
  if (!existsSync(rootDir)) {
    return found;
  }
  const entries = readdirSync(rootDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = baseRel === "" ? entry.name : `${baseRel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      found.push(...walkFiles(join(rootDir, entry.name), rel));
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const dot = entry.name.lastIndexOf(".");
    if (dot === -1 || !SCAN_EXTENSIONS.has(entry.name.slice(dot))) {
      continue;
    }
    found.push(rel);
  }
  return found;
}

/**
 * Import specifier extraction without forcing a full AST parse: one regex
 * pass over import/export-from/dynamic-import/require specifiers. Rules that
 * need deeper analysis call `getSourceFile()` lazily.
 */
const SPECIFIER_PATTERN =
  /(?:import|export)[\s\S]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|require\s*\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g;

function extractSpecifiers(text: string): string[] {
  const imports: string[] = [];
  for (const match of text.matchAll(SPECIFIER_PATTERN)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (specifier !== undefined && !imports.includes(specifier)) {
      imports.push(specifier);
    }
  }
  return imports;
}

/**
 * Scans `<projectRoot>/src/**` (plus `next.config.*`) into the shared
 * {@link ProjectScan} consumed by every static rule.
 */
export function scanProject(projectRoot: string): ProjectScan {
  const project = new Project({ skipAddingFilesFromTsConfig: true, useInMemoryFileSystem: true });

  const makeFile = (relPath: string, rawText: string): ScannedFile => {
    const text = rawText.replace(/\r\n/g, "\n");
    let cached: SourceFile | null = null;
    return {
      getSourceFile(): SourceFile {
        if (cached === null) {
          cached = project.createSourceFile(relPath, text, { overwrite: true });
        }
        return cached;
      },
      imports: extractSpecifiers(text),
      relPath,
      text,
    };
  };

  const readIfPresent = (absPath: string): string | null => {
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      return null;
    }
    return readFileSync(absPath, "utf8");
  };

  const files = walkFiles(join(projectRoot, "src"), "src").map((relPath) =>
    makeFile(relPath, readIfPresent(join(projectRoot, ...relPath.split("/"))) ?? ""),
  );

  const nextConfigFiles: ScannedFile[] = [];
  for (const candidate of [
    "next.config.ts",
    "next.config.mts",
    "next.config.mjs",
    "next.config.js",
  ]) {
    const raw = readIfPresent(join(projectRoot, candidate));
    if (raw !== null) {
      nextConfigFiles.push(makeFile(candidate, raw));
      break;
    }
  }

  return {
    appFiles: files.filter((file) => file.relPath.startsWith("src/app/")),
    componentFiles: files.filter((file) => file.relPath.startsWith("src/components/")),
    dbFiles: files.filter((file) => file.relPath.startsWith("src/db/")),
    featureFiles: files.filter((file) => file.relPath.startsWith("src/features/")),
    files,
    libFiles: files.filter((file) => file.relPath.startsWith("src/lib/")),
    nextConfigFiles,
    projectRoot,
    proxyFiles: files.filter(
      (file) => file.relPath === "src/middleware.ts" || file.relPath === "src/proxy.ts",
    ),
  };
}

/** Converts an absolute or OS-separator path into a project-relative POSIX path. */
export function toPosixRel(projectRoot: string, filePath: string): string {
  // Split on BOTH separators so a Windows-style path stays meaningful even
  // when scanned on POSIX (and vice versa) — findings must be portable.
  const normalized = filePath.replace(/[\\/]+/g, "/");
  const rootNormalized = projectRoot.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const rel = normalized.startsWith(`${rootNormalized}/`)
    ? normalized.slice(rootNormalized.length + 1)
    : normalized;
  return posix.normalize(rel);
}

/** True when a POSIX rel path IS or lives under any of the given prefixes. */
export function isUnder(relPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));
}

/** Feature id from a `src/features/<id>/...` path, or null. */
export function featureIdOf(relPath: string): string | null {
  return /^src\/features\/([^/]+)\//.exec(relPath)?.[1] ?? null;
}

/** Reads one file's text under the project root (null when absent). */
export function readProjectFileText(projectRoot: string, relPath: string): string | null {
  const abs = join(projectRoot, ...relPath.split("/"));
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return null;
  }
  return readFileSync(abs, "utf8").replace(/\r\n/g, "\n");
}
