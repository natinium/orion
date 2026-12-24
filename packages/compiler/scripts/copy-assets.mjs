#!/usr/bin/env node
/**
 * Copies Orion's runtime asset into `dist/` so the published
 * `@orionstack/compiler` package (and therefore the packed
 * `@orionstack/cli` tarball) works far outside the monorepo:
 *
 * 1. `templates/base` → `dist/template-base` (clean-room canvas)
 *
 * `resolveTemplateRoot()` already probes these candidate paths; this script
 * guarantees the bundled copy exists after `pnpm build`. Agent docs
 * (`AGENTS.md`, `CLAUDE.md`) ship inside the template and `.gitkeep` files
 * are dropped from the copy (Task 08 D3.1).
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const compilerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = resolve(compilerRoot, "..", "..");

const EXCLUDED_DIRS = new Set([
  ".data",
  ".git",
  ".next",
  ".turbo",
  ".vitest",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "test-results",
]);
const EXCLUDED_FILES = new Set([".gitkeep"]);

/** Recursively copies `from` → `to` skipping excluded names and symlinks. */
function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      copyTree(join(from, entry.name), join(to, entry.name));
      continue;
    }
    if (EXCLUDED_FILES.has(entry.name)) continue;
    if (!entry.isFile()) continue;
    cpSync(join(from, entry.name), join(to, entry.name), { force: true });
  }
}

/** Copies `templates/base` into `dist/template-base`. */
function main() {
  const source = join(workspaceRoot, "templates", "base");
  const target = join(compilerRoot, "dist", "template-base");
  if (!existsSync(source)) {
    console.error(`copy-assets: template source missing: ${source}`);
    process.exit(1);
  }
  rmSync(target, { recursive: true, force: true });
  copyTree(source, target);
  const fileCount = countFiles(target);
  console.log(`copy-assets: templates/base → dist/template-base (${fileCount} files)`);
}

function countFiles(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      count += countFiles(join(dir, entry.name));
    } else if (statSync(join(dir, entry.name)).isFile()) {
      count += 1;
    }
  }
  return count;
}

main();
