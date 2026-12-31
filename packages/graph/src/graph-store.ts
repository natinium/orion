import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { DirectedGraph } from "graphology";
import pagerank from "graphology-metrics/centrality/pagerank.js";
import { ResolverFactory } from "unrs-resolver";
import { indexFileWithOxc, type IndexedFileFacts } from "./ast-indexer";
import { inspectProjectConventions } from "./project-conventions";
import type {
  ComponentInfo,
  IndexedFile,
  InsertionSlot,
  ProjectGraphResult,
  RouteInfo,
} from "./types";

/**
 * Task 12A STEP 1 — the incremental project graph. Read-only in memory by
 * default (`save: false` — inspection stays non-invasive on brownfield
 * repos); `save: true` persists `.orion/graph.json`. Re-runs SHA-256 every
 * file and parse ONLY created/modified ones (warm runs stay under ~10ms).
 */

const GRAPH_CACHE_VERSION = 1;
/** Extensions the indexer parses. */
const INDEXABLE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"]);
/** Directories never walked. */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  ".git",
  ".orion",
  "dist",
  "dist-types",
  "coverage",
  ".turbo",
  "out",
]);

interface GraphCacheFile {
  readonly sha256: string;
  readonly indexed: IndexedFileFacts;
}

interface GraphCache {
  readonly version: number;
  readonly rootConventions: unknown;
  readonly files: Record<string, GraphCacheFile>;
}

/** Lists all indexable files under root (bounded walk, skips build dirs). */
function walkSourceFiles(root: string, maxFiles = 2_000): readonly string[] {
  const out: string[] = [];
  const queue: string[] = [root];
  for (;;) {
    const current = queue.shift();
    if (current === undefined || out.length >= maxFiles) break;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        queue.push(join(current, entry.name));
        continue;
      }
      if (
        entry.isFile() &&
        INDEXABLE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))
      ) {
        out.push(join(current, entry.name));
        if (out.length >= maxFiles) break;
      }
    }
  }
  return out.map((absolute) => relative(root, absolute).split("\\").join("/")).sort();
}

/** Derives the App-Router route a `page.tsx` renders. */
function routeForFile(appDir: string | undefined, relPath: string): string | undefined {
  if (appDir === undefined) return undefined;
  const appPrefix = appDir.split("\\").join("/") + "/";
  if (!relPath.startsWith(appPrefix) || !relPath.endsWith("page.tsx")) return undefined;
  const segments = relPath
    .slice(appPrefix.length, -"page.tsx".length)
    .split("/")
    .filter((segment) => segment !== "" && !/^\(.*\)$/.test(segment));
  if (segments.length === 0) return "/";
  return `/${segments.join("/")}`;
}

/** Builds (or loads) the unrs-resolver for this project's tsconfig paths. */
function createResolver(
  root: string,
  aliasBase: string,
  srcDir: boolean,
): ((importer: string, specifier: string) => string | undefined) | undefined {
  const tsconfigPath = join(root, "tsconfig.json");
  try {
    // Task 12A: the tsconfig `paths` entry (e.g. `~/*: ["./src/*"]`) maps to
    // unrs-resolver's `alias` option; `.tsx/.ts` must be listed EXPLICITLY
    // (the default extension list misses them for aliased specifiers).
    const aliasTarget = srcDir ? join(root, "src") : root;
    const factory = new ResolverFactory({
      ...(existsSync(tsconfigPath) ? { tsconfig: { configFile: tsconfigPath } } : {}),
      alias: { [aliasBase]: [aliasTarget] },
      extensions: [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".json"],
    });
    return (importer, specifier) => {
      try {
        const resolved = factory.sync(importer, specifier);
        if (resolved.path === undefined || resolved.error !== undefined) return undefined;
        const rel = relative(root, resolved.path).split("\\").join("/");
        return rel.startsWith("..") ? undefined : rel;
      } catch {
        return undefined;
      }
    };
  } catch {
    return undefined;
  }
}

export interface BuildProjectGraphOptions {
  /** Persist `.orion/graph.json` (ONLY when explicitly requested). */
  readonly save?: boolean;
  /** Absolute caller file (read-only check helpers). */
  readonly callerFile?: string;
}

/**
 * Builds the project graph: SHA-256 incremental cache, oxc parse of
 * changed files, graphology directed graph, PageRank centrality, and the
 * reverse-BFS impact helper. Read-only unless `save: true`.
 */
export function buildProjectGraph(
  root: string,
  options: BuildProjectGraphOptions = {},
): ProjectGraphResult & {
  getImpactedFiles: (filePath: string) => readonly string[];
} {
  const startedAt = performance.now();
  const conventions = inspectProjectConventions(root);
  const cachePath = join(root, ".orion", "graph.json");
  let cache: GraphCache = { version: GRAPH_CACHE_VERSION, rootConventions: {}, files: {} };
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as GraphCache;
      if (parsed.version === GRAPH_CACHE_VERSION && typeof parsed.files === "object") {
        cache = parsed;
      }
    } catch {
      // Corrupted cache → full re-index.
    }
  }

  const resolveImport = createResolver(root, conventions.alias, conventions.srcDir);
  const files: Record<string, IndexedFile> = {};
  const slots: InsertionSlot[] = [];
  const routes: RouteInfo[] = [];
  const components: ComponentInfo[] = [];
  let parsedFiles = 0;
  let cachedHits = 0;

  const relPaths = walkSourceFiles(root);
  const graph = new DirectedGraph();
  // Pass 1: every file becomes a node FIRST, so import edges can attach
  // regardless of processing order.
  for (const relPath of relPaths) {
    graph.addNode(relPath);
  }
  for (const relPath of relPaths) {
    const absolute = join(root, relPath);
    const sha256 = createHash("sha256").update(readFileSync(absolute, "utf8")).digest("hex");
    const cached = cache.files[relPath];
    let facts: IndexedFileFacts;
    if (cached !== undefined && cached.sha256 === sha256) {
      facts = cached.indexed;
      cachedHits += 1;
    } else {
      facts = indexFileWithOxc(relPath, readFileSync(absolute, "utf8"), resolveImport, absolute);
      parsedFiles += 1;
      cache.files[relPath] = { sha256, indexed: facts };
    }
    const route = routeForFile(conventions.appDir, relPath);
    files[relPath] = {
      path: relPath,
      sha256,
      imports: facts.imports,
      components: facts.components,
      ...(facts.defaultExport === undefined ? {} : { defaultExport: facts.defaultExport }),
      ...(route === undefined ? {} : { route }),
      slots: facts.slots,
    };
    components.push(...facts.components);
    slots.push(...facts.slots);
    if (route !== undefined) {
      routes.push({ href: route, file: relPath });
    }
    for (const entry of facts.imports) {
      if (entry.resolved !== undefined && graph.hasNode(entry.resolved)) {
        graph.addEdge(relPath, entry.resolved, { kind: "IMPORTS" });
      }
    }
  }

  // PageRank centrality over the file-import graph.
  let topCentralFiles: readonly string[] = [];
  try {
    const ranks = pagerank(graph) as Record<string, number>;
    topCentralFiles = Object.entries(ranks)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 8)
      .map(([path]) => path)
      .filter((path) => graph.getNodeAttribute(path, "skip") !== true);
  } catch {
    topCentralFiles = [];
  }

  const durationMs = performance.now() - startedAt;
  if (options.save === true) {
    mkdirSync(dirname(cachePath), { recursive: true });
    const serialized: GraphCache = {
      version: GRAPH_CACHE_VERSION,
      rootConventions: conventions,
      files: cache.files,
    };
    writeFileSync(cachePath, `${JSON.stringify(serialized, null, 2)}\n`, "utf8");
  }

  return {
    conventions,
    routes,
    components,
    insertionSlots: slots,
    topCentralFiles,
    stats: {
      totalFiles: relPaths.length,
      parsedFiles,
      cachedHits,
      durationMs,
    },
    getImpactedFiles(filePath: string): readonly string[] {
      // Reverse BFS: everything that (transitively) imports this file.
      const normalized = filePath.split("\\").join("/");
      const impacted: string[] = [];
      if (!graph.hasNode(normalized)) return impacted;
      // Reverse-BFS impact (graphology-core inbound walk): every file that
      // TRANSITIVELY imports `normalized` is impacted by its change. The
      // IMPORTS edges point importer → imported, so inbound = importers.
      const queue: string[] = [normalized];
      const visited = new Set<string>([normalized]);
      for (;;) {
        const current = queue.shift();
        if (current === undefined) break;
        for (const neighbor of graph.inboundNeighbors(current)) {
          if (visited.has(neighbor)) continue;
          visited.add(neighbor);
          impacted.push(neighbor);
          queue.push(neighbor);
        }
      }
      return impacted;
    },
  };
}

/** Reads the tsconfig alias quickly (public re-export convenience). */
export function readAlias(root: string): string {
  return inspectProjectConventions(root).alias;
}
