#!/usr/bin/env node
/**
 * Copies Orion's runtime assets into `dist/` so the published
 * `@orionstack/compiler` package (and therefore the packed
 * `@orionstack/cli` tarball) works far outside the monorepo:
 *
 * 1. `templates/next-web`  → `dist/template-next-web`  (sanitized reference app)
 * 2. `packages/next/src`   → `dist/orion-next`         (eject helper sources)
 *
 * `resolveTemplateRoot()` / `resolveOrionNextSrc()` already probe these
 * candidate paths; this script guarantees they exist after `pnpm build`.
 * Agent docs (`AGENTS.md`, `CLAUDE.md`) ship in the published template
 * (Task 08 D3.1 — every `orion init` project gets them) and `.gitkeep`
 * files are dropped from the copy.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        copyTree(join(from, entry.name), join(to, entry.name));
      }
      continue;
    }
    if (entry.isFile() && !EXCLUDED_FILES.has(entry.name)) {
      cpSync(join(from, entry.name), join(to, entry.name));
    }
  }
}

/** Removes any workspace-absolute path leaked into copied text assets. */
function scrubAbsolutePaths(rootDir) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const absolute = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      scrubAbsolutePaths(absolute);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const isText = /\.(json|ts|tsx|mjs|cjs|css|md|toml|yml|yaml|svg)$|\.env/.test(entry.name);
    if (!isText) {
      continue;
    }
    const content = readFileSync(absolute, "utf8");
    if (content.includes(workspaceRoot)) {
      writeFileSync(absolute, content.split(workspaceRoot).join("<ORION_WORKSPACE>"), "utf8");
    }
  }
}

function main() {
  const templateSource = join(workspaceRoot, "templates", "next-web");
  const nextSource = join(workspaceRoot, "packages", "next", "src");
  if (!existsSync(join(templateSource, "package.json"))) {
    throw new Error(`Template not found: ${templateSource}`);
  }
  if (!existsSync(join(nextSource, "index.ts"))) {
    throw new Error(`@orionstack/next sources not found: ${nextSource}`);
  }

  const templateTarget = join(compilerRoot, "dist", "template-next-web");
  const nextTarget = join(compilerRoot, "dist", "orion-next");
  rmSync(templateTarget, { force: true, recursive: true });
  rmSync(nextTarget, { force: true, recursive: true });

  copyTree(templateSource, templateTarget);
  scrubAbsolutePaths(templateTarget);
  cpSync(nextSource, nextTarget, { recursive: true });

  const count = (dir) => readdirSync(dir, { withFileTypes: true }).length;
  const rel = (dir) => relative(compilerRoot, dir);
  process.stdout.write(
    `copy-assets: ${rel(templateTarget)} (${count(templateTarget)} entries), ${rel(nextTarget)} (${count(nextTarget)} entries)\n`,
  );

  // Post-conditions: the sanitized copy must be complete and leak-free.
  const pkg = JSON.parse(readFileSync(join(templateTarget, "package.json"), "utf8"));
  if (typeof pkg.name !== "string" || !pkg.name.includes("template")) {
    throw new Error("template copy lost its package.json identity");
  }
  if (!statSync(join(nextTarget, "index.ts")).isFile()) {
    throw new Error("orion-next copy lost index.ts");
  }
}

main();
