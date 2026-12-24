import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OptionAdapter, UnifiedOption } from "../types";
import { toGoogleKey } from "../google-contract";
import {
  extractDecidableProperties,
  loadDeclarationSourceFile,
  resolvePackageTypesFile,
} from "./dts-inspect";
import { NEXT_FALLBACK_VERSION, resolveInstalledVersion } from "../versions";

/**
 * `Next.js` option adapter — inspects the INSTALLED `next` package's
 * declaration files with `ts-morph` and reflects safe decidable
 * configuration options. Security-sensitive / routing-critical flags are
 * blocklisted outright, and nothing is marked `compilerSupported` until the
 * compiler mutator wires it — the decision model is never asked to choose a
 * flag Orion would silently drop.
 */

/** Flags Orion must never decide (security / routing / build identity). */
export const BLOCKLISTED_NEXT_KEYS: readonly string[] = [
  "distDir",
  "assetPrefix",
  "basePath",
  "headers",
  "rewrites",
  "redirects",
  "output",
  "env",
  "amp",
  "eslint",
  "typescript",
  "images",
  "experimental",
  "bundlePagesRouterDependencies",
  "excludeDefaultMomentLocales",
  "generateEtags",
  "poweredByHeader",
  "productionBrowserSourceMaps",
  "reactStrictMode",
];

/** Extraction interfaces searched (Next keeps NextConfig in config-shared). */
const CONFIG_INTERFACE_CANDIDATES = ["NextConfig"] as const;

/** Files (relative to the next package root) that may declare NextConfig. */
const DECLARATION_CANDIDATES = [
  "dist/server/config-shared.d.ts",
  "dist/server/config.d.ts",
] as const;

function extractNextConfigOptions(projectRoot: string): UnifiedOption[] {
  const version = resolveInstalledVersion(projectRoot, "next") ?? NEXT_FALLBACK_VERSION;

  // NextConfig lives in a config-shared declaration file, not the package
  // entry — probe the known locations directly from the package root.
  const typesFile = resolveNextDeclarationFile(projectRoot);
  if (typesFile === undefined) {
    return [];
  }
  const sourceFile = loadDeclarationSourceFile(typesFile);
  const collected: UnifiedOption[] = [];
  for (const interfaceName of CONFIG_INTERFACE_CANDIDATES) {
    const properties = extractDecidableProperties(sourceFile, interfaceName);
    for (const property of properties) {
      if ((BLOCKLISTED_NEXT_KEYS as readonly string[]).includes(property.name)) {
        continue;
      }
      // NextConfig is not wired by the UI emitter (categories stay honest).
      const compilerSupported = false;
      const base = {
        key: toGoogleKey(`next.${property.name}`),
        library: "nextjs" as const,
        libraryVersion: version,
        category: "nextjs_config" as const,
        instructions: `Decidable Next.js ${interfaceName}.${property.name} option, reflected from the installed next package declaration${
          property.jsdoc === undefined ? "" : `: ${property.jsdoc}`
        }.`,
        defaultValue: false,
        compilerSupported,
      };
      collected.push(
        property.kind === "boolean"
          ? {
              ...base,
              kind: "boolean" as const,
              criteria: {
                true: `enable ${property.name}`,
                false: `disable ${property.name}`,
              },
            }
          : {
              ...base,
              kind: "choice" as const,
              criteria: Object.fromEntries(
                (property.choices ?? []).map((choice) => [choice, `${property.name}: ${choice}`]),
              ),
              defaultValue: property.choices?.[0] ?? false,
            },
      );
    }
  }
  return collected;
}

/** Locates a NextConfig declaration file inside the installed next package. */
function resolveNextDeclarationFile(projectRoot: string): string | undefined {
  const typesEntry = resolvePackageTypesFile(projectRoot, "next");
  if (typesEntry === undefined) {
    return undefined;
  }
  // Walk from the resolved types entry up to the next package root.
  let current = typesEntry;
  for (let depth = 0; depth < 6; depth += 1) {
    current = dirnameSafe(current);
    if (current.split(/[\\/]/).pop() === "next") {
      for (const candidate of DECLARATION_CANDIDATES) {
        const full = join(current, candidate);
        if (existsSyncSafe(full)) {
          return full;
        }
      }
    }
  }
  return undefined;
}

function dirnameSafe(path: string): string {
  const parent = dirname(path);
  return parent === path ? path : parent;
}

function existsSyncSafe(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

/** The Next.js `OptionAdapter`. */
export function createNextjsAdapter(): OptionAdapter {
  return {
    id: "nextjs",
    async extract(projectRoot: string): Promise<UnifiedOption[]> {
      return extractNextConfigOptions(projectRoot);
    },
  };
}
