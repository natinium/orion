#!/usr/bin/env node
/**
 * Copies Orion's runtime assets into `dist/` so the published
 * `@orionstack/compiler` package (and therefore the packed
 * `@orionstack/cli` tarball) works far outside the monorepo:
 *
 * 1. `packages/compiler/overlays` → `dist/overlays` (Task 10D STEP 1)
 *
 * The scaffold BASE itself is NOT bundled any more — it comes from the
 * official `create-next-app@16.5.3` dependency at `orion init` time.
 * `resolveOverlayRoot()` probes these candidate paths; this script
 * guarantees the bundled overlay copy exists after `pnpm build`.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const compilerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const EXCLUDED_DIRS = new Set([
  ".data",
  ".git",
  ".next",
  ".turbo",
  ".vitest",
  "coverage",
  "dist",
  "node_modules",
]);
const EXCLUDED_FILES = new Set([".gitkeep"]);

/** Recursively copies `from` → `to` skipping excluded names and symlinks. */
function copyTree(from, to) {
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

/** Copies `overlays/` into `dist/overlays` and verifies required files. */
function main() {
  const source = join(compilerRoot, "overlays");
  const target = join(compilerRoot, "dist", "overlays");
  if (!existsSync(source)) {
    console.error(`copy-assets: overlay source missing: ${source}`);
    process.exit(1);
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  copyTree(source, target);
  const required = [
    "components.json",
    "AGENTS-orion.md",
    "src/app/globals.css",
    "src/app/page.tsx",
    "src/lib/utils.ts",
    "vitest.config.ts",
    "vitest.setup.ts",
    ".agents/skills/orion/SKILL.md",
    ".claude/skills/orion/SKILL.md",
  ];
  for (const file of required) {
    if (!existsSync(join(target, file))) {
      console.error(`copy-assets: overlay copy missing required file: ${file}`);
      process.exit(1);
    }
  }
  const fileCount = countFiles(target);
  console.log(`copy-assets: overlays → dist/overlays (${fileCount} files)`);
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
