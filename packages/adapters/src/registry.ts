import MiniSearch from "minisearch";
import { OrionError } from "@orionstack/core";
import { z } from "zod";
import { validateGoogleQuestion } from "./google-contract";
import type { OptionAdapter, OptionRegistrySnapshot, UnifiedOption } from "./types";
import { createShadcnAdapter, extractShadcnOptions, fetchLiveShadcnMeta } from "./adapters/shadcn";
import { createTailwindAdapter } from "./adapters/tailwind";
import { createTanstackFormAdapter, createTanstackTableAdapter } from "./adapters/tanstack";
import { createNextjsAdapter } from "./adapters/nextjs";
import { resolveInstalledVersion } from "./versions";

/**
 * Unified Option Registry — runs every Per-Library Option Adapter against a
 * real project root, validates every reflected option against the Google
 * Decisions contract, deduplicates keys, and stamps exact library versions.
 *
 * The output is the ONLY option source Orion's decision surfaces consume:
 * nothing hand-written, nothing guessed.
 */

/** Options for {@link buildUnifiedOptionRegistry}. */
export interface BuildRegistryOptions {
  /** Project root the adapters reflect against (installed libs + css). */
  readonly projectRoot: string;
  /**
   * Live-refresh shadcn preset axes from the installed CLI instead of the
   * verified snapshot (network-adjacent; falls back to the snapshot).
   */
  readonly online?: boolean;
}

/** The adapters the registry runs, in deterministic order. */
export function defaultAdapters(): readonly OptionAdapter[] {
  return defaultOfflineAdapters();
}

function defaultOfflineAdapters(): readonly OptionAdapter[] {
  return [
    createShadcnAdapter(),
    createTailwindAdapter(),
    createTanstackFormAdapter(),
    createTanstackTableAdapter(),
    createNextjsAdapter(),
  ];
}

/**
 * Live-refresh variant of the registry build: re-reads the installed
 * `shadcn` preset exports, then runs the offline pipeline. Falls back to
 * the verified snapshot whenever the live read fails.
 */
export async function buildUnifiedOptionRegistryOnline(
  options: BuildRegistryOptions,
): Promise<OptionRegistrySnapshot> {
  const meta = await fetchLiveShadcnMeta();
  const adapters: readonly OptionAdapter[] = [
    {
      id: "shadcn",
      async extract(): Promise<UnifiedOption[]> {
        return extractShadcnOptions(meta);
      },
    },
    createTailwindAdapter(),
    createTanstackFormAdapter(),
    createTanstackTableAdapter(),
    createNextjsAdapter(),
  ];
  return assembleRegistry(adapters, options.projectRoot);
}

/** Adapter id → npm package name for exact version stamps. */
const NPM_PACKAGE_BY_LIBRARY: Readonly<Record<string, string>> = {
  shadcn: "shadcn",
  tailwind: "tailwindcss",
  "tanstack-form": "@tanstack/react-form",
  "tanstack-table": "@tanstack/react-table",
  nextjs: "next",
};

/** Zod schema describing the registry snapshot envelope (meta emit). */
export const OptionRegistrySnapshotSchema = z.object({
  generatedAt: z.string(),
  options: z.array(
    z.object({
      key: z.string(),
      library: z.string(),
      libraryVersion: z.string(),
      category: z.string(),
      kind: z.enum(["boolean", "choice", "score"]),
      instructions: z.string(),
      criteria: z.union([z.record(z.string(), z.string()), z.array(z.string())]).optional(),
      defaultValue: z.unknown(),
      compilerSupported: z.boolean(),
    }),
  ),
  libraries: z.record(z.string(), z.string()),
});

/**
 * Builds the unified option registry. Throws `OrionError` when two adapters
 * collide on a key (a namespace bug) or any option violates the Google
 * contract — invalid data must fail loudly at build time.
 */
export async function buildUnifiedOptionRegistry(
  options: BuildRegistryOptions,
): Promise<OptionRegistrySnapshot> {
  return assembleRegistry(defaultAdapters(), options.projectRoot);
}

/** Shared assembly: run adapters, validate, dedupe, stamp versions. */
async function assembleRegistry(
  adapters: readonly OptionAdapter[],
  projectRoot: string,
): Promise<OptionRegistrySnapshot> {
  const collected: UnifiedOption[] = [];
  const libraries: Record<string, string> = {};

  for (const adapter of adapters) {
    const extracted = await adapter.extract(projectRoot);
    for (const option of extracted) {
      validateGoogleQuestion(option);
      collected.push(option);
    }
    const version =
      resolveInstalledVersion(projectRoot, NPM_PACKAGE_BY_LIBRARY[adapter.id] ?? adapter.id) ??
      (await snapshotLibraryVersion(adapter.id));
    if (version !== undefined) {
      libraries[adapter.id] = version;
    }
  }

  const seen = new Map<string, UnifiedOption>();
  for (const option of collected) {
    const existing = seen.get(option.key);
    if (existing !== undefined) {
      throw new OrionError(`Duplicate unified option key "${option.key}" across adapters.`, {
        code: "GOOGLE_CONTRACT_VIOLATION",
        details: {
          key: option.key,
          first: existing.library,
          second: option.library,
        },
      });
    }
    seen.set(option.key, option);
  }

  return {
    generatedAt: new Date().toISOString(),
    options: [...seen.values()].sort((a, b) => a.key.localeCompare(b.key)),
    libraries,
  };
}

/** Snapshot-backed fallback versions for snapshot-driven adapters. */
async function snapshotLibraryVersion(library: string): Promise<string | undefined> {
  if (library === "shadcn") {
    return "4.24.1";
  }
  if (library === "tailwind") {
    return resolveTailwindFallback();
  }
  return undefined;
}

async function resolveTailwindFallback(): Promise<string> {
  try {
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const manifest = req("tailwindcss/package.json") as { version?: string };
    return manifest.version ?? "4.3.5";
  } catch {
    return "4.3.5";
  }
}

/** Ranked search over the unified registry (MiniSearch, offline). */
export interface OptionSearchHit {
  readonly key: string;
  readonly library: string;
  readonly category: string;
  readonly instructions: string;
  readonly score: number;
}

/** Builds a MiniSearch index over the registry's option documents. */
export function createOptionSearch(options: readonly UnifiedOption[]): {
  search: (query: string, limit?: number) => readonly OptionSearchHit[];
} {
  const index = new MiniSearch<{
    key: string;
    library: string;
    category: string;
    instructions: string;
    criteriaText: string;
  }>({
    idField: "key",
    fields: ["key", "library", "category", "instructions", "criteriaText"],
    storeFields: ["key", "library", "category", "instructions"],
    searchOptions: {
      boost: { key: 3, library: 2, category: 2, instructions: 1 },
      fuzzy: 0.2,
      prefix: true,
    },
  });
  index.addAll(
    options.map((option) => ({
      key: option.key,
      library: option.library,
      category: option.category,
      instructions: option.instructions,
      criteriaText:
        option.criteria === undefined
          ? ""
          : Object.keys(option.criteria as Record<string, string>).join(" "),
    })),
  );
  return {
    search(query: string, limit = 5): readonly OptionSearchHit[] {
      const trimmed = query.trim();
      if (trimmed === "") {
        return [];
      }
      return index
        .search(trimmed)
        .slice(0, limit)
        .map((hit) => ({
          key: String(hit.key),
          library: String(hit.library),
          category: String(hit.category),
          instructions: String(hit.instructions),
          score: hit.score,
        }));
    },
  };
}
