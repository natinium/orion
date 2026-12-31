import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackageManager, ProjectConventions, RouterKind, TailwindVersion } from "./types";

/**
 * Task 12A STEP 1 — the brownfield convention matrix. EVERY answer comes
 * from the repo on disk (lockfiles, tsconfig paths, components.json,
 * package.json scripts) — Orion adapts to existing projects instead of
 * assuming `src/app` + `@/*` + `pnpm` + Tailwind v4 + oxlint.
 */

const LOCKFILES: readonly { readonly file: string; readonly pm: PackageManager }[] = [
  { file: "pnpm-lock.yaml", pm: "pnpm" },
  { file: "package-lock.json", pm: "npm" },
  { file: "yarn.lock", pm: "yarn" },
  { file: "bun.lock", pm: "bun" },
  { file: "bun.lockb", pm: "bun" },
];

/** Strips JSONC comments + trailing commas safely (tsconfig/components.json). */
export function stripJsonc(source: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";
    if (inString) {
      out += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        index += 1;
      }
      index += 1;
      continue;
    }
    out += char;
  }
  // Trailing commas before } or ].
  return out.replaceAll(/,\s*([}\]])/g, "$1");
}

/** Parses a JSONC file, returning undefined when absent/unreadable. */
function readJsonc(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(stripJsonc(readFileSync(path, "utf8"))) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Detects the package manager: lockfile first, then `packageManager`. */
function detectPackageManager(root: string, manifest: Record<string, unknown>): PackageManager {
  for (const { file, pm } of LOCKFILES) {
    if (existsSync(join(root, file))) return pm;
  }
  const field = typeof manifest["packageManager"] === "string" ? manifest["packageManager"] : "";
  for (const pm of ["pnpm", "npm", "yarn", "bun"] as const) {
    if (field.startsWith(pm)) return pm;
  }
  return "pnpm";
}

/** Detects the router style + app dir (`src/app` vs `app`, pages, mixed). */
function detectRouter(root: string, srcDir: boolean): { router: RouterKind; appDir?: string } {
  const base = srcDir ? join(root, "src") : root;
  const appDir = join(base, "app");
  const pagesDir = join(base, "pages");
  const hasApp =
    existsSync(appDir) ||
    (srcDir && existsSync(join(root, "app"))) ||
    (!srcDir && existsSync(join(root, "src", "app")));
  const hasPages = existsSync(pagesDir);
  if (hasApp && existsSync(appDir)) {
    return { router: hasPages ? "mixed" : "app", appDir: srcDir ? "src/app" : "app" };
  }
  if (hasPages) {
    return { router: "pages", appDir: srcDir ? "src/pages" : "pages" };
  }
  return { router: "none", appDir: undefined };
}

/** Detects the Tailwind major from the dependency ranges. */
function detectTailwind(manifest: Record<string, unknown>): TailwindVersion {
  const depBlocks = ["dependencies", "devDependencies"] as const;
  for (const block of depBlocks) {
    const deps = (manifest[block] ?? {}) as Record<string, string>;
    const range = deps["tailwindcss"];
    if (range === undefined) continue;
    const major = Number.parseInt(range.replace(/[^0-9]/g, "").charAt(0) ?? "", 10);
    if (major === 4) return "v4";
    if (major === 3) return "v3";
  }
  return "none";
}

/** Reads the first `compilerOptions.paths` alias base (`@`, `~`, `#`). */
export function readTsAlias(root: string): string {
  const config = readJsonc(join(root, "tsconfig.json"));
  const paths = (config?.["compilerOptions"] as Record<string, unknown> | undefined)?.["paths"];
  if (paths !== null && typeof paths === "object") {
    const first = Object.keys(paths as Record<string, unknown>)[0];
    const match = /^(@|~|#)/.exec(first ?? "");
    if (match !== null) {
      return match[1] ?? "@";
    }
  }
  return "@";
}

/** Lists `.tsx` component names inside a directory (bounded, non-recursive). */
function listComponents(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".tsx")) {
      names.push(entry.name.replace(/\.tsx$/, ""));
    }
  }
  return names.sort();
}

/**
 * Inspects one project's brownfield conventions — lockfile-first package
 * manager, router/appDir, tsconfig alias, Tailwind major, existing shadcn
 * setup (primitives + custom components), and the toolchain matrix.
 */
export function inspectProjectConventions(root: string): ProjectConventions {
  const manifest = readJsonc(join(root, "package.json")) ?? {};
  const srcDir = existsSync(join(root, "src"));
  const { router, appDir } = detectRouter(root, srcDir);
  const manifestDeps = {
    ...((manifest["dependencies"] ?? {}) as Record<string, string>),
    ...((manifest["devDependencies"] ?? {}) as Record<string, string>),
  };
  const componentsJson = readJsonc(join(root, "components.json"));
  const shadcnAliases = (componentsJson?.["aliases"] ?? {}) as Record<string, string>;
  const hasShadcn = componentsJson !== undefined;
  const uiDir = srcDir ? "src/components/ui" : "components/ui";
  const componentsDir = srcDir ? "src/components" : "components";
  const libDir = srcDir ? "src/lib" : "lib";
  const scripts = (manifest["scripts"] ?? {}) as Record<string, string>;
  return {
    packageManager: detectPackageManager(root, manifest),
    router,
    ...(appDir === undefined ? {} : { appDir }),
    srcDir,
    isNext: manifestDeps["next"] !== undefined,
    alias: readTsAlias(root),
    tailwind: detectTailwind(manifest),
    hasShadcn,
    ...(componentsJson === undefined
      ? {}
      : {
          shadcnConfig: {
            ...(typeof componentsJson["style"] === "string"
              ? { style: componentsJson["style"] }
              : {}),
            ...(typeof componentsJson["css"] === "string" ? { css: componentsJson["css"] } : {}),
            ...(Object.keys(shadcnAliases).length > 0 ? { aliases: shadcnAliases } : {}),
          },
        }),
    uiDir,
    componentsDir,
    libDir,
    existingUiComponents: listComponents(join(root, uiDir)),
    existingCustomComponents: listComponents(join(root, componentsDir)).filter(
      (name) => !listComponents(join(root, uiDir)).includes(name),
    ),
    toolchain: {
      oxlint: existsSync(join(root, ".oxlintrc.json")) || manifestDeps["oxlint"] !== undefined,
      eslint:
        existsSync(join(root, "eslint.config.mjs")) ||
        existsSync(join(root, "eslint.config.js")) ||
        existsSync(join(root, ".eslintrc.json")) ||
        manifestDeps["eslint"] !== undefined,
      biome:
        existsSync(join(root, "biome.json")) ||
        existsSync(join(root, "biome.jsonc")) ||
        manifestDeps["@biomejs/biome"] !== undefined,
      prettier: manifestDeps["prettier"] !== undefined || existsSync(join(root, ".prettierrc")),
      oxfmt: manifestDeps["oxfmt"] !== undefined,
      vitest: manifestDeps["vitest"] !== undefined,
      playwright: manifestDeps["@playwright/test"] !== undefined,
    },
    scripts,
  };
}
