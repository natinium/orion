import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, OrionError, OrionRecipeSchema, type OrionRecipe } from "@orionstack/core";

/**
 * Recipe loader (Task 11A STEP 2).
 *
 * Discovers recipe documents from three sources, in priority order:
 * 1. BUNDLED built-ins — a directory the host passes (for the published
 *    package this is `dist/builtin-recipes/`, populated at build time).
 * 2. LOCAL project recipes — `<projectRoot>/.orion/recipes/*.{json,mjs,js}`.
 * 3. COMMUNITY packages — `node_modules` entries whose `package.json`
 *    declares an `orionRecipe` field (naming convention
 *    `orion-recipe-*` or scoped `@scope` + `/orion-recipe-*`).
 *
 * Every document passes through `OrionRecipeSchema` before it can execute.
 */

export interface LoadedRecipe {
  readonly recipe: OrionRecipe;
  /** Where the recipe document came from (diagnostics). */
  readonly source: "builtin" | "local" | "community";
  /** Package-relative directory (asset resolution base). */
  readonly baseDir: string;
}

/** Parses + validates one recipe document. */
function parseRecipeDocument(raw: string, origin: string): OrionRecipe {
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch (error) {
    throw new OrionError(`Recipe document at ${origin} is not valid JSON.`, {
      code: "CONFIG_INVALID",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { origin, cause: error instanceof Error ? error.message : String(error) },
    });
  }
  const parsed = OrionRecipeSchema.safeParse(document);
  if (!parsed.success) {
    throw new OrionError(`Recipe document at ${origin} failed schema validation.`, {
      code: "CONFIG_INVALID",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { origin, issues: parsed.error.issues.slice(0, 10) },
    });
  }
  return parsed.data;
}

/** Loads one recipe.json (or an ESM default export). */
async function loadRecipeAt(
  documentPath: string,
  source: LoadedRecipe["source"],
): Promise<LoadedRecipe> {
  const baseDir = dirname(documentPath);
  if (documentPath.endsWith(".json")) {
    return {
      recipe: parseRecipeDocument(readFileSync(documentPath, "utf8"), documentPath),
      source,
      baseDir,
    };
  }
  const imported = (await import(pathToFileURL(documentPath).href)) as {
    default?: unknown;
    recipe?: unknown;
  };
  const candidate = imported.default ?? imported.recipe;
  const parsed = OrionRecipeSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new OrionError(`Recipe module at ${documentPath} failed schema validation.`, {
      code: "CONFIG_INVALID",
      details: { issues: parsed.error.issues.slice(0, 10) },
    });
  }
  return { recipe: parsed.data, source, baseDir };
}

/** Loads every valid recipe document in a directory (non-recursive). */
async function loadRecipeDir(
  dir: string,
  source: LoadedRecipe["source"],
): Promise<readonly LoadedRecipe[]> {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return [];
  }
  const loaded: LoadedRecipe[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const recipeDir = join(dir, entry.name);
    const candidates = ["recipe.json", "index.mjs", "index.js"];
    for (const candidate of candidates) {
      const candidatePath = join(recipeDir, candidate);
      if (existsSync(candidatePath)) {
        loaded.push(await loadRecipeAt(candidatePath, source));
        break;
      }
    }
  }
  return loaded;
}

/** Discovers bundled built-in recipes from a host-provided directory. */
export async function loadBuiltinRecipes(builtinDir: string): Promise<readonly LoadedRecipe[]> {
  return loadRecipeDir(builtinDir, "builtin");
}

/**
 * Resolves the default built-in recipes directory for THIS package:
 * `dist/builtin-recipes` beside the running module (monorepo dev AND
 * published tarball), falling back to the top-level `recipes/` tree during
 * raw test runs.
 */
export function defaultBuiltinRecipesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Task 11C-Fix STEP 2 — candidate B is the AUTHORITATIVE nested-install
  // resolution: createRequire resolves `@orionstack/recipes`'s entry point
  // even inside `node_modules/@orionstack/cli/node_modules/@orionstack/
  // recipes/dist/` or `.pnpm/` layouts, where relative climbing resolves
  // to nonexistent sibling folders (the Antigravity Windows failure).
  try {
    const req = createRequire(import.meta.url);
    const entry = req.resolve("@orionstack/recipes");
    const nested = join(dirname(entry), "builtin-recipes");
    if (existsSync(nested) && statSync(nested).isDirectory()) {
      return nested;
    }
    // The entry may be the package root itself (main: ./index.mjs) — walk
    // up from it to find the dist/builtin-recipes sibling.
    let dir = dirname(entry);
    for (;;) {
      const candidate = join(dir, "dist", "builtin-recipes");
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        return candidate;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Self-resolution failure (unbundled Vitest src runs) falls through.
  }
  const candidates = [
    join(here, "builtin-recipes"),
    join(here, "..", "builtin-recipes"),
    join(here, "..", "..", "..", "recipes"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      return candidate;
    }
  }
  return candidates[0] as string;
}

/** Discovers local project recipes under `<projectRoot>/.orion/recipes`. */
export async function loadLocalRecipes(projectRoot: string): Promise<readonly LoadedRecipe[]> {
  return loadRecipeDir(join(projectRoot, ".orion", "recipes"), "local");
}

/**
 * Discovers community recipes in `node_modules`: any package declaring an
 * `orionRecipe` field in its `package.json`, under the `orion-recipe-*` or
 * `@*\/orion-recipe-*` naming convention.
 */
export async function loadCommunityRecipes(projectRoot: string): Promise<readonly LoadedRecipe[]> {
  const nodeModules = join(projectRoot, "node_modules");
  if (!existsSync(nodeModules)) {
    return [];
  }
  const loaded: LoadedRecipe[] = [];
  const considerPackage = async (packageDir: string): Promise<void> => {
    const manifestPath = join(packageDir, "package.json");
    if (!existsSync(manifestPath)) {
      return;
    }
    let manifest: { orionRecipe?: string; name?: string };
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      return;
    }
    if (manifest.orionRecipe === undefined) {
      return;
    }
    const documentPath = join(packageDir, manifest.orionRecipe);
    if (!existsSync(documentPath)) {
      return;
    }
    loaded.push(await loadRecipeAt(documentPath, "community"));
  };
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    if (entry.name.startsWith("@")) {
      const scopeDir = join(nodeModules, entry.name);
      for (const scoped of readdirSync(scopeDir, { withFileTypes: true })) {
        if (scoped.isDirectory()) {
          await considerPackage(join(scopeDir, scoped.name));
        }
      }
      continue;
    }
    await considerPackage(join(nodeModules, entry.name));
  }
  return loaded;
}

/** Full discovery: built-ins, then local, then community (later wins per id). */
export async function discoverRecipes(
  projectRoot: string,
  builtinDir: string = defaultBuiltinRecipesDir(),
): Promise<readonly LoadedRecipe[]> {
  const [builtin, local, community] = await Promise.all([
    loadBuiltinRecipes(builtinDir),
    loadLocalRecipes(projectRoot),
    loadCommunityRecipes(projectRoot),
  ]);
  const byId = new Map<string, LoadedRecipe>();
  for (const entry of [...builtin, ...local, ...community]) {
    byId.set(entry.recipe.id, entry);
  }
  return [...byId.values()];
}

/** createRequire bound to the loader (community package resolution). */
export function loaderRequire(): NodeRequire {
  return createRequire(fileURLToPath(import.meta.url));
}
