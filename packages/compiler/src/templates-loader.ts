import { existsSync } from "node:fs";
import { dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { OrionError } from "@orionstack/core";

/**
 * Overlay resolution (Task 10D STEP 1).
 *
 * Orion no longer ships a vendored `templates/base` canvas: the scaffold
 * base comes from the OFFICIAL `create-next-app` CLI, and Orion layers a
 * MINIMAL overlay on top (shadcn config, `cn()` helper, canvas placeholder,
 * oxlint/oxfmt/vitest tooling, agent docs). This module resolves the overlay
 * directory in BOTH worlds:
 *
 * 1. Monorepo development/tests — `packages/compiler/overlays/` next to the
 *    workspace root.
 * 2. Published npm package — the sanitized copy ships inside `dist/`
 *    (`overlays/`), so consumers never depend on a repository checkout.
 */

/** Files shipped inside the overlay (verification + docs). */
export const OVERLAY_FILES = [
  "AGENTS-orion.md",
  "CLAUDE.md",
  "components.json",
  "src/app/globals.css",
  "src/app/page.tsx",
  "src/lib/utils.ts",
  "src/proxy.ts",
  "src/__tests__/base-smoke.test.tsx",
  "vitest.config.ts",
  "vitest.setup.ts",
  ".oxlintrc.json",
  ".oxfmtrc.json",
  ".agents/skills/orion/SKILL.md",
  ".claude/skills/orion/SKILL.md",
] as const;

/**
 * Binary file extensions copied byte-for-byte OUTSIDE the UTF-8 VFS (the
 * official scaffold's favicon and any font/image assets the official CLI
 * generates). Everything else flows through the guardrailed VFS as text.
 */
export const BINARY_SCAFFOLD_EXTENSIONS = new Set([
  ".ico",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".icns",
]);

/** True when a scaffold-relative path is a binary asset (never VFS'd). */
export function isBinaryScaffoldAsset(relPath: string): boolean {
  return BINARY_SCAFFOLD_EXTENSIONS.has(extname(relPath).toLowerCase());
}

/** Walks upward from `startDir` until `predicate` matches a directory. */
function findUp(startDir: string, predicate: (dir: string) => boolean): string | null {
  let current = startDir;
  for (;;) {
    if (predicate(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/** This package's own root (works from `src/` and from `dist/`). */
function compilerPackageRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  return findUp(dirname(thisFile), (dir) => existsSync(`${dir}/package.json`)) ?? dirname(thisFile);
}

/**
 * Monorepo workspace root (contains `pnpm-workspace.yaml`), or `null` when
 * the compiler is running from a published npm install.
 */
export function resolveWorkspaceRoot(): string | null {
  return findUp(compilerPackageRoot(), (dir) => existsSync(`${dir}/pnpm-workspace.yaml`));
}

/** Candidate list for the Orion overlay directory. */
function overlayCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.ORION_OVERLAY_DIR) {
    candidates.push(process.env.ORION_OVERLAY_DIR);
  }
  const workspaceRoot = resolveWorkspaceRoot();
  if (workspaceRoot) {
    candidates.push(`${workspaceRoot}/packages/compiler/overlays`);
  }
  candidates.push(`${compilerPackageRoot()}/dist/overlays`);
  candidates.push(`${compilerPackageRoot()}/overlays`);
  return candidates;
}

/**
 * Absolute path of the Orion overlay directory. Precedence:
 * `$ORION_OVERLAY_DIR` → monorepo workspace → bundled `dist/overlays` copy.
 */
export function resolveOverlayRoot(): string {
  for (const candidate of overlayCandidates()) {
    if (existsSync(`${candidate}/components.json`)) {
      return candidate;
    }
  }
  throw new OrionError("Could not locate the Orion overlay directory.", {
    code: "CONFIG_INVALID",
    details: { candidates: overlayCandidates() },
    fixCommand: "Rebuild @orionstack/compiler (pnpm build bundles dist/overlays).",
  });
}
