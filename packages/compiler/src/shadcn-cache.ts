import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { VirtualFileSystem } from "./vfs";

/**
 * `ShadcnRegistryCache` (Task 10B STEP 4).
 *
 * Components come straight from the OFFICIAL upstream shadcn registry —
 * never a custom Orion UI pack. Payloads are fetched from
 * `https://ui.shadcn.com/r/styles/<style>/<name>.json` (empirically verified
 * format for `new-york-v4`: `files[].content` is ready-to-write TSX importing
 * real `cn` / `radix-ui` packages, `dependencies` lists the npm packages the
 * CLI must install) and cached locally for <100ms repeat installs.
 *
 * - Cache hits are pure fs reads; misses go through an injectable `fetchFn`
 *   so Vitest unit tests stay 100% offline/deterministic.
 * - `@/registry/<style>/ui/<name>` import specifiers are rewritten to the
 *   project's `components.json` aliases (`@/components/ui`, `@/lib/utils`).
 * - Missing npm `dependencies` are collected so the caller can merge exact
 *   pinned versions into `package.json` and run `pnpm install`.
 */

/** Default registry style (shadcn v4 Tailwind-v4 era). */
export const DEFAULT_SHADCN_STYLE = "new-york-v4";

/** Official registry root (style + component name are appended). */
export const SHADCN_REGISTRY_BASE_URL = "https://ui.shadcn.com/r/styles";

/** One shadcn registry payload (subset the cache consumes). */
export interface ShadcnRegistryPayload {
  readonly name: string;
  readonly type?: string;
  readonly dependencies?: readonly string[];
  readonly registryDependencies?: readonly string[];
  readonly files: readonly {
    readonly path: string;
    readonly content: string;
    readonly type?: string;
    readonly target?: string;
  }[];
}

export interface ShadcnCacheOptions {
  /** Cache dir override (defaults to `$ORION_CACHE_DIR || ~/.cache/orion`). */
  readonly cacheDir?: string;
  /** Registry style (default `new-york-v4`). */
  readonly style?: string;
  /** Fetch override — tests inject an offline fake. */
  readonly fetchFn?: typeof fetch;
  /** Registry base-URL override (tests point at a fixture server). */
  readonly baseUrl?: string;
}

export interface ShadcnCacheFetchResult {
  readonly payload: ShadcnRegistryPayload;
  /** True when served from the local cache (no network). */
  readonly cacheHit: boolean;
}

/** Project alias set read from `components.json`. */
export interface ShadcnAliases {
  readonly components: string;
  readonly ui: string;
  readonly utils: string;
}

/** The components.json subset the cache consumes. */
interface ComponentsJson {
  readonly style?: string;
  readonly tailwind?: { readonly baseColor?: string };
  readonly aliases?: {
    readonly components?: string;
    readonly ui?: string;
    readonly utils?: string;
  };
}

/** Default cache dir: `$ORION_CACHE_DIR || ~/.cache/orion` + `shadcn/<style>-<base>`. */
export function defaultShadcnCacheDir(style: string, baseColor: string): string {
  const root = process.env["ORION_CACHE_DIR"] ?? join(homedir(), ".cache", "orion");
  return join(root, "shadcn", `${style}-${baseColor}`);
}

/** Maps a `components.json` style to its registry style directory. */
export function resolveShadcnStyle(manifest: ComponentsJson): string {
  const style = manifest.style ?? "new-york";
  return style === "default" || style === "new-york" ? DEFAULT_SHADCN_STYLE : style;
}

/** Reads the project alias set from `components.json` (fail-fast). */
export function readShadcnAliases(projectRoot: string): ShadcnAliases {
  const manifestPath = join(projectRoot, "components.json");
  if (!existsSync(manifestPath)) {
    throw new OrionError("No components.json in this project — run `orion init` first.", {
      code: "CONFIG_INVALID",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand: "orion init my-app",
    });
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ComponentsJson;
  const aliases = manifest.aliases ?? {};
  if (aliases.ui === undefined || aliases.utils === undefined) {
    throw new OrionError("components.json is missing the ui/utils aliases.", {
      code: "CONFIG_INVALID",
      details: { aliases: Object.keys(aliases) },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
  }
  return {
    components: aliases.components ?? "@/components",
    ui: aliases.ui,
    utils: aliases.utils,
  };
}

/**
 * Rewrites registry-internal import specifiers onto the project's aliases:
 * `@/registry/<style>/ui/<x>` → `<ui-alias>/<x>`, `@/lib/utils` →
 * `<utils-alias>`. Real package imports (`cn`, `radix-ui`, …) pass through.
 */
export function rewriteRegistryImports(content: string, aliases: ShadcnAliases): string {
  return content
    .replace(/from ["']@\/registry\/[^"']+\/ui\/([^"']+)["']/g, `from "${aliases.ui}/$1"`)
    .replace(/from ["']@\/registry\/([^"']+)["']/g, `from "${aliases.components}/$1"`)
    .replace(/from ["']@\/lib\/utils["']/g, `from "${aliases.utils}"`);
}

/**
 * Lists the payload's npm dependencies missing from the project manifest
 * (dev + deps merged). `cn`/`radix-ui`-style real packages are included —
 * they are genuine upstream requirements.
 */
export function collectMissingDependencies(
  payload: ShadcnRegistryPayload,
  projectPackageJson: Record<string, unknown>,
): readonly string[] {
  const declared = new Set<string>();
  for (const section of ["dependencies", "devDependencies", "peerDependencies"] as const) {
    const block = projectPackageJson[section];
    if (typeof block === "object" && block !== null) {
      for (const name of Object.keys(block as Record<string, unknown>)) {
        declared.add(name);
      }
    }
  }
  return (payload.dependencies ?? []).filter((name) => !declared.has(name));
}

/**
 * Sanity check for a cached payload: must carry at least one file with real
 * component content (an export, well over a trivial stub's size). Catches
 * poisoned/stale cache entries (e.g. a placeholder `return null` stub
 * observed live from an earlier cache window) before they reach a project.
 */
function payloadLooksValid(payload: ShadcnRegistryPayload): boolean {
  const files = payload.files ?? [];
  if (files.length === 0) {
    return false;
  }
  return files.some(
    (file) =>
      typeof file.content === "string" &&
      file.content.length > 80 &&
      /export|function|const /.test(file.content),
  );
}

/** Local shadcn component payload cache. */
export class ShadcnRegistryCache {
  private readonly cacheDir: string;
  private readonly style: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly memory = new Map<string, ShadcnRegistryPayload>();

  constructor(options: ShadcnCacheOptions = {}) {
    this.style = options.style ?? DEFAULT_SHADCN_STYLE;
    this.cacheDir = options.cacheDir ?? defaultShadcnCacheDir(this.style, "neutral");
    this.baseUrl = options.baseUrl ?? SHADCN_REGISTRY_BASE_URL;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  /** Local cache path for one component payload. */
  private cachePath(name: string): string {
    return join(this.cacheDir, `${name}.json`);
  }

  /**
   * Fetches one component payload: memory → disk cache → official registry.
   * Cache writes are atomic (tmp + rename) so concurrent builds never see a
   * torn payload. A cache-hit payload that fails the sanity check (empty or
   * stub-like content) is discarded and re-fetched — a poisoned cache file
   * must never ship broken components (Task 10C live fix).
   */
  async fetchComponent(name: string): Promise<ShadcnCacheFetchResult> {
    const cached = this.memory.get(name);
    if (cached !== undefined) {
      return { payload: cached, cacheHit: true };
    }

    const path = this.cachePath(name);
    if (existsSync(path)) {
      const payload = JSON.parse(readFileSync(path, "utf8")) as ShadcnRegistryPayload;
      if (payloadLooksValid(payload)) {
        this.memory.set(name, payload);
        return { payload, cacheHit: true };
      }
      // Poisoned/stale cache entry — drop it and fall through to the network.
      rmSync(path, { force: true });
    }

    const url = `${this.baseUrl}/${this.style}/${name}.json`;
    const response = await this.fetchFn(url);
    if (!response.ok) {
      throw new OrionError(
        `shadcn registry fetch failed for "${name}" (HTTP ${response.status}).`,
        {
          code: "INTERNAL_ERROR",
          details: { url, status: response.status },
          exitCode: EXIT_CODES.RUNTIME_ERROR,
        },
      );
    }
    const payload = (await response.json()) as ShadcnRegistryPayload;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(payload), "utf8");
    renameSync(tmp, path);
    this.memory.set(name, payload);
    return { payload, cacheHit: false };
  }
}

/** Result of resolving a component set into VFS files. */
export interface InstallShadcnComponentsResult {
  /** Component names resolved (BFS over registryDependencies). */
  readonly components: readonly string[];
  /** Payload npm deps missing from the project (caller merges + installs). */
  readonly missingDependencies: readonly string[];
  /** How many payloads came from cache (speed telemetry). */
  readonly cacheHits: number;
}

/** Reads the project package.json (missing manifest → empty). */
function readProjectPackage(projectRoot: string): Record<string, unknown> {
  const path = join(projectRoot, "package.json");
  if (!existsSync(path)) {
    return {};
  }
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** Maps `@/…` alias specifiers to project-relative fs paths. */
function aliasToProjectPath(alias: string): string {
  return alias.replace(/^@\//, "src/");
}

/**
 * Resolves the required shadcn components into project-ready TSX files:
 * fetch (cached) → rewrite registry imports onto project aliases → stage in
 * the VFS under the `ui` alias path → collect missing npm deps. The caller
 * owns the actual flush + install decisions.
 */
export async function installShadcnComponents(options: {
  readonly projectRoot: string;
  readonly components: readonly string[];
  readonly vfs: VirtualFileSystem;
  readonly cache?: ShadcnRegistryCache;
  readonly fetchFn?: typeof fetch;
  readonly cacheDir?: string;
}): Promise<InstallShadcnComponentsResult> {
  const aliases = readShadcnAliases(options.projectRoot);
  const cache =
    options.cache ??
    new ShadcnRegistryCache({
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
      ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
      style: resolveShadcnStyle(
        JSON.parse(
          readFileSync(join(options.projectRoot, "components.json"), "utf8"),
        ) as ComponentsJson,
      ),
    });

  const missing = new Set<string>();
  const resolved: string[] = [];
  let cacheHits = 0;
  // The manifest never changes during resolution (the caller flushes + merges
  // later), so it is read ONCE instead of per payload.
  const projectPackage = readProjectPackage(options.projectRoot);
  // BFS in PARALLEL WAVES (Task 10E STEP 4b): every uncached component in the
  // current level is fetched concurrently instead of one-by-one, so a cold
  // cache pays one round-trip per dependency LEVEL, not per component.
  const seen = new Set<string>();
  let wave = [...new Set(options.components)];

  while (wave.length > 0) {
    const nextWave = new Set<string>();
    const results = await Promise.all(
      wave.map(async (name) => ({ name, ...(await cache.fetchComponent(name)) })),
    );
    for (const { name, payload, cacheHit } of results) {
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      resolved.push(name);
      if (cacheHit) {
        cacheHits += 1;
      }
      for (const dependency of collectMissingDependencies(payload, projectPackage)) {
        missing.add(dependency);
      }
      for (const file of payload.files) {
        // registry:ui payloads write under the project's ui alias path.
        const base = file.path.split("/").at(-1) ?? `${name}.tsx`;
        const targetPath = `${aliasToProjectPath(aliases.ui)}/${base}`;
        options.vfs.writeFile(targetPath, rewriteRegistryImports(file.content, aliases));
      }
      for (const dependency of payload.registryDependencies ?? []) {
        // registryDependencies reference other registry items by path or name.
        const dependencyName = dependency.split("/").at(-1) ?? dependency;
        if (!seen.has(dependencyName)) {
          nextWave.add(dependencyName);
        }
      }
    }
    wave = [...nextWave];
  }

  return {
    components: resolved,
    missingDependencies: [...missing].sort(),
    cacheHits,
  };
}
