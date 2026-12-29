#!/usr/bin/env node
/**
 * Copies the top-level `recipes/*` documents into `dist/builtin-recipes/`
 * so the published `@orionstack/recipes` package (and therefore the packed
 * `@orionstack/cli` tarball) ships its built-in recipe library. Each recipe
 * folder keeps its npm-package shape (`package.json` + `recipe.json`), which
 * is exactly what the community loader also consumes — built-ins and
 * third-party recipes are the same artifact.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const monorepoRoot = resolve(packageRoot, "..", "..");
const source = join(monorepoRoot, "recipes");
const target = join(packageRoot, "dist", "builtin-recipes");

if (!existsSync(source)) {
  console.error(`copy-builtin-recipes: source missing: ${source}`);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });

const EXCLUDED = new Set(["node_modules", "dist", ".turbo"]);
let copied = 0;
for (const entry of readdirSync(source, { withFileTypes: true })) {
  if (!entry.isDirectory() || EXCLUDED.has(entry.name)) continue;
  const recipeDir = join(source, entry.name);
  if (!existsSync(join(recipeDir, "recipe.json"))) {
    console.error(`copy-builtin-recipes: ${entry.name} carries no recipe.json`);
    process.exit(1);
  }
  cpSync(recipeDir, join(target, entry.name), { recursive: true, force: true });
  copied += 1;
}
if (copied === 0) {
  console.error("copy-builtin-recipes: no recipe folders found");
  process.exit(1);
}
console.log(`copy-builtin-recipes: ${copied} recipes → dist/builtin-recipes/`);
