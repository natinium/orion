import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import MiniSearch from "minisearch";
import { GOOGLE_KEY_PATTERN } from "../google-contract";

/**
 * Upstream shadcn catalog adapter (Task 11C STEP 1).
 *
 * Instead of inventing domain booleans (`has_priority_badges`), the Decision
 * Model selects DIRECTLY from the real upstream `shadcn` primitives and
 * blocks. The offline snapshot (`snapshots/shadcn-catalog.json`, captured
 * from `ui.shadcn.com/r/index.json`) keeps CI 100% deterministic; an
 * `--online` refresh can re-capture from upstream without touching tests.
 */

/** One catalog item exactly as snapshotted from upstream. */
export interface ShadcnCatalogItem {
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly category: string;
  readonly tags: readonly string[];
}

/** The full snapshot document. */
export interface ShadcnCatalog {
  readonly $comment: string;
  readonly snapshotVersion: number;
  readonly generatedFrom: string;
  readonly items: readonly ShadcnCatalogItem[];
}

/** The question key prefix for catalog component picks. */
export const SHADCN_CMP_KEY_PREFIX = "shadcn_cmp__";

/** Core anchor components ALWAYS included in the narrowed candidate set. */
export const SHADCN_CATALOG_ANCHORS: readonly string[] = [
  "card",
  "button",
  "input",
  "badge",
  "tabs",
  "checkbox",
  "select",
  "table",
  "calendar",
  "dialog",
];

/** Resolves the snapshot path beside THIS package (monorepo + published). */
function snapshotPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "snapshots", "shadcn-catalog.json"),
    join(here, "..", "snapshots", "shadcn-catalog.json"),
    join(here, "..", "..", "src", "snapshots", "shadcn-catalog.json"),
    // Published installs: probe @orionstack/adapters' sibling src tree via
    // createRequire as the LAST resort (handled below).
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  // Task 11C-Fix STEP 2: nested installs (packed @orionstack/cli outside
  // the monorepo) resolve @orionstack/adapters via createRequire from the
  // package ENTRY (exports maps expose only "." — the ./package.json
  // subpath throws), then prefer the SHIPPED dist copy, then the src tree.
  try {
    const req = createRequire(here + "/index.js");
    const entry = req.resolve("@orionstack/adapters");
    let dir = dirname(entry);
    for (;;) {
      const distCopy = join(dir, "dist", "snapshots", "shadcn-catalog.json");
      if (existsSync(distCopy)) {
        return distCopy;
      }
      const srcCopy = join(dir, "src", "snapshots", "shadcn-catalog.json");
      if (existsSync(srcCopy)) {
        return srcCopy;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    return candidates[0] as string;
  }
  // The entry walk-up found no copy — final fallback to the first probe.
  return candidates[0] as string;
}

/** Loads the offline catalog snapshot (throws with an actionable message when absent). */
export function loadShadcnCatalog(): ShadcnCatalog {
  const path = snapshotPath();
  if (!existsSync(path)) {
    throw new Error(
      `The shadcn catalog snapshot is missing at ${path} — regenerate with node scripts/generate-shadcn-catalog.mjs.`,
    );
  }
  return JSON.parse(readFileSync(path, "utf8")) as ShadcnCatalog;
}

/** Builds the Google-contract question key for one catalog component. */
export function catalogQuestionKey(name: string): string {
  const key = `${SHADCN_CMP_KEY_PREFIX}${name}`;
  if (!GOOGLE_KEY_PATTERN.test(key)) {
    throw new Error(`Catalog key "${key}" violates the Google key contract.`);
  }
  return key;
}

/** One narrowed candidate: component + its question key + why it matched. */
export interface NarrowedCatalogCandidate {
  readonly name: string;
  readonly key: string;
  readonly description: string;
  readonly category: string;
  /** True when included via the anchor list (not prompt-scored). */
  readonly anchor: boolean;
}

/**
 * Narrows the FULL catalog to the prompt-relevant candidates: MiniSearch
 * ranks every item against the prompt across name/description/category/tags,
 * and the core anchors always ride along. The result stays under
 * `maxComponents` so the Free Tier 50K TPM budget is never threatened.
 */
export function narrowShadcnCatalog(options: {
  readonly prompt: string;
  readonly catalog?: ShadcnCatalog;
  readonly maxComponents?: number;
  readonly alwaysInclude?: readonly string[];
}): readonly NarrowedCatalogCandidate[] {
  const catalog = options.catalog ?? loadShadcnCatalog();
  const maxComponents = options.maxComponents ?? 35;
  const anchors = [...new Set([...(options.alwaysInclude ?? []), ...SHADCN_CATALOG_ANCHORS])];

  // MiniSearch over name/description/category/tags.
  const search = new MiniSearch({
    fields: ["name", "description", "category", "tagsText"],
    storeFields: ["name"],
  }) as {
    addAll: (documents: readonly Record<string, string>[]) => void;
    search: (
      query: string,
      options?: { fuzzy?: number },
    ) => readonly { id: string; score: number }[];
  };
  const documents = catalog.items.map((item) => ({
    id: item.name,
    name: item.name,
    description: item.description,
    category: item.category,
    tagsText: item.tags.join(" "),
  }));
  search.addAll(documents);

  const scored = options.prompt.trim() === "" ? [] : search.search(options.prompt, { fuzzy: 0.2 });
  const ranked = scored
    .map((hit: { id: string }) => catalog.items.find((item) => item.name === hit.id))
    .filter((item): item is ShadcnCatalogItem => item !== undefined);

  const out: NarrowedCatalogCandidate[] = [];
  const seen = new Set<string>();
  const push = (item: ShadcnCatalogItem, anchor: boolean): void => {
    if (seen.has(item.name) || out.length >= maxComponents) {
      return;
    }
    seen.add(item.name);
    out.push({
      name: item.name,
      key: catalogQuestionKey(item.name),
      description: item.description,
      category: item.category,
      anchor,
    });
  };
  // Anchors first (stable order), then prompt-ranked candidates.
  for (const anchorName of anchors) {
    const item = catalog.items.find((candidate) => candidate.name === anchorName);
    if (item !== undefined) {
      push(item, true);
    }
  }
  for (const item of ranked) {
    push(item, false);
  }
  return out;
}

/** Converts narrowed candidates into keyed worker decision questions. */
export function candidatesToQuestions(candidates: readonly NarrowedCatalogCandidate[]): readonly {
  readonly key: string;
  readonly kind: "boolean";
  readonly instructions: string;
}[] {
  return candidates.map((candidate) => ({
    key: candidate.key,
    kind: "boolean" as const,
    instructions: `Should this UI use the shadcn "${candidate.name}" component? ${candidate.description}`,
  }));
}
