import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import { resolvePackageRoot } from "../versions";

/**
 * Shared `.d.ts` inspection plumbing for the `ts-morph`-based adapters.
 *
 * Resolution rule (Task 04 Windows lesson): resolve the package ENTRY via
 * `createRequire(...).resolve()`, walk up to the package root, then read the
 * declared types entry from `package.json` (`types` / `exports`). Never
 * assume `<pkg>/package.json` is directly resolvable — many `exports` maps
 * forbid that subpath.
 */

/** Props that are function/callback-shaped and never decidable. */
const CALLBACK_NAME_PREFIXES = ["on", "get", "set"] as const;

/** A decidable property extracted from a `.d.ts` interface. */
export interface DtsPropertyOption {
  readonly name: string;
  readonly kind: "boolean" | "choice";
  /** Real JSDoc comment text (trimmed), when present. */
  readonly jsdoc: string | undefined;
  /** Literal union members for `choice` kinds (already sorted). */
  readonly choices: readonly string[] | undefined;
}

/**
 * Direct `node_modules` lookup used when runtime entry resolution is
 * forbidden. Some `exports` maps declare ONLY a `types` condition
 * (`{"." : {"types": "./index.d.ts"}}`), which makes
 * `createRequire().resolve()` throw `ERR_PACKAGE_PATH_NOT_EXPORTED` even
 * though the package is installed and fully inspectable. Bounded,
 * read-only, and manifest-name verified.
 */
function directNodeModulesRoot(base: string, packageName: string): string | undefined {
  const candidate = join(base, "node_modules", packageName);
  const manifestPath = join(candidate, "package.json");
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: string };
    if (manifest.name !== undefined && manifest.name !== packageName) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return candidate;
}

/**
 * Resolves the primary declaration file of an installed package. Returns
 * `undefined` when the package (or its declared types) cannot be found —
 * adapters then simply reflect nothing instead of guessing. When the
 * runtime entry cannot be resolved (types-only `exports` conditions), the
 * direct `node_modules` layout is consulted before giving up.
 */
export function resolvePackageTypesFile(
  projectRoot: string,
  packageName: string,
  resolveFrom?: string,
): string | undefined {
  const root =
    resolvePackageRoot(projectRoot, packageName, resolveFrom) ??
    directNodeModulesRoot(resolveFrom ?? projectRoot, packageName);
  if (root === undefined) {
    return undefined;
  }
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    types?: string;
    typings?: string;
    exports?: Record<string, unknown>;
  };
  const direct = manifest.types ?? manifest.typings;
  if (direct !== undefined) {
    const candidate = join(root, direct);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  // Walk the `.` export condition's `types` chain when declared there.
  const rootExport = manifest.exports?.["."];
  if (typeof rootExport === "string") {
    const candidate = join(root, rootExport.replace(/^\.\//, "")).replace(/\.js$/, ".d.ts");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  if (typeof rootExport === "object" && rootExport !== null) {
    const conditions = rootExport as { types?: string; import?: { types?: string } };
    const typesRef = conditions.types ?? conditions.import?.types;
    if (typesRef !== undefined) {
      const candidate = join(root, typesRef.replace(/^\.\//, ""));
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  // Last resort: the package root index declaration.
  const fallback = join(root, "dist", "index.d.ts");
  return existsSync(fallback) ? fallback : undefined;
}

/** Walk bound: enough coverage for dist trees without pathological scans. */
const MAX_DECLARATION_FILES = 250;
const MAX_DECLARATION_BYTES = 400_000;

/**
 * Bounded recursive walk of a package's declaration files, returning every
 * `.d.ts` whose source declares an interface matching `interfacePattern`.
 * TanStack v9 scatters `TableOptions_*` feature interfaces across the dist
 * tree, so a single-file lookup is not enough.
 */
export function findInterfaceDeclarationFiles(
  packageRoot: string,
  interfacePattern: RegExp,
  maxFiles = MAX_DECLARATION_FILES,
): readonly string[] {
  const matches: string[] = [];
  const queue: string[] = [packageRoot];
  let visited = 0;
  while (queue.length > 0 && visited < maxFiles) {
    const current = queue.shift() as string;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited >= maxFiles) {
        break;
      }
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") {
          continue;
        }
        queue.push(full);
        continue;
      }
      if (!entry.name.endsWith(".d.ts")) {
        continue;
      }
      visited += 1;
      try {
        if (statSync(full).size > MAX_DECLARATION_BYTES) {
          continue;
        }
        const source = readFileSync(full, "utf8");
        if (interfacePattern.test(source)) {
          matches.push(full);
        }
      } catch {
        continue;
      }
    }
  }
  return matches;
}

/** Parses a declaration file into an in-memory ts-morph project. */
export function loadDeclarationSourceFile(typesFile: string): SourceFile {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    skipLoadingLibFiles: true,
  });
  const source = readFileSync(typesFile, "utf8");
  // `.d.ts` files often `export ... from` relative modules — only the
  // interface SHAPES we read inline matter, so re-export limbs that fail to
  // resolve are harmless under `skipLoadingLibFiles`.
  return project.createSourceFile(typesFile.replaceAll("\\", "/"), source);
}

/** True when a property is function/callback-shaped by name or type text. */
export function isCallbackProperty(name: string, typeText: string): boolean {
  const lower = name.toLowerCase();
  if (CALLBACK_NAME_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  return /\(.*\)\s*=>/.test(typeText) || typeText.startsWith("(") || typeText.includes("Function");
}

/** True when the type is a bounded union of string literals (<= max). */
export function extractLiteralUnion(
  typeText: string,
  maxMembers = 32,
): readonly string[] | undefined {
  const inner = typeText.trim();
  if (!inner.includes("|")) {
    return undefined;
  }
  const members = inner
    .split("|")
    .map((part) => part.trim())
    .filter((part) => /^["'].{1,64}["']$/.test(part))
    .map((part) => part.slice(1, -1));
  const totalParts = inner.split("|").length;
  if (members.length !== totalParts || members.length < 2 || members.length > maxMembers) {
    return undefined;
  }
  return [...new Set(members)].sort((a, b) => a.localeCompare(b));
}

/** A property declaration shape (structural, avoids ts-morph generics). */
interface PropertyLike {
  readonly getJsDocs: () => readonly { readonly getText: () => string }[];
  readonly getName: () => string;
  readonly getType: () => { readonly getText: () => string };
  readonly getTypeNode: () => { readonly getText: () => string } | undefined;
}

/** Reads the real JSDoc comment of a property (trimmed single paragraph). */
function readPropertyJsdoc(property: PropertyLike): string | undefined {
  const docs = property.getJsDocs();
  const firstDoc = docs[0];
  if (firstDoc === undefined) {
    return undefined;
  }
  const text = firstDoc
    .getText()
    .trim()
    .replace(/^\/\*+/, "")
    .replace(/\*+\/$/, "")
    .trim();
  const lines = text
    .split("\n")
    .map((line: string) => line.replace(/^\s*\*?/, "").trim())
    .filter((line: string) => line !== "" && !line.startsWith("@"));
  return lines.length > 0 ? lines.join(" ").slice(0, 600) : undefined;
}

/**
 * Extracts decidable properties (boolean or bounded literal-union) from one
 * interface declaration, skipping callbacks and unbounded types.
 */
export function extractDecidableProperties(
  sourceFile: SourceFile,
  interfaceName: string,
): readonly DtsPropertyOption[] {
  const iface = sourceFile.getInterface(interfaceName);
  if (iface === undefined) {
    return [];
  }
  const options: DtsPropertyOption[] = [];
  const properties = iface.getProperties() as unknown as readonly PropertyLike[];
  for (const property of properties) {
    const name = property.getName();
    const typeText = property.getTypeNode()?.getText() ?? property.getType().getText();
    if (isCallbackProperty(name, typeText)) {
      continue;
    }
    if (typeText === "boolean" || typeText === "boolean | undefined") {
      options.push({
        name,
        kind: "boolean",
        jsdoc: readPropertyJsdoc(property),
        choices: undefined,
      });
      continue;
    }
    const choices = extractLiteralUnion(typeText);
    if (choices !== undefined) {
      options.push({ name, kind: "choice", jsdoc: readPropertyJsdoc(property), choices });
    }
  }
  return options;
}
