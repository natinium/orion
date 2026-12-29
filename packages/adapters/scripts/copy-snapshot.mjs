#!/usr/bin/env node
/** Copies the catalog snapshot into dist/ so the published package and the
 * packed CLI tarball resolve it from beside the compiled module. */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(pkgRoot, "src", "snapshots", "shadcn-catalog.json");
const target = join(pkgRoot, "dist", "snapshots", "shadcn-catalog.json");
mkdirSync(dirname(target), { recursive: true });
copyFileSync(src, target);
console.log("copy-snapshot: dist/snapshots/shadcn-catalog.json");
