import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { Project, SyntaxKind } from "ts-morph";
import { OrionError, OrionManifestSchema } from "@orionstack/core";
import { computeToolDescriptorHash } from "@orionstack/next";
import type { OrionToolDescriptor } from "@orionstack/next";
import { flushVfsWithGuardrails } from "./guardrails/flush";
import type { FlushOptions, FlushResult } from "./guardrails/flush";
import { camel } from "./internal/names";
import { readFileSyncSafe } from "./internal/reads";
import { VirtualFileSystem } from "./vfs";

/**
 * `orion sync` — the deterministic registry rebuild.
 *
 * 1. Scans `src/features/<feature>/mcp.ts` and extracts each feature's MCP tool
 *    descriptors via jiti runtime load (with `./dal` stubbed out, `./schema`
 *    loaded for real, and `zod`/`@orionstack/next` resolved from the project
 *    or the compiler's own install). Hand-written features compute their
 *    descriptors with `z.toJSONSchema`; compiler-generated features ship
 *    literals — both extract identically.
 * 2. Regenerates `.orion/generated/mcp-registry.ts` (descriptor literals),
 *    `.orion/generated/rpc-routers.ts` (feature api namespaces mapped to the
 *    CRUD verb convention), `.orion/generated/schema-registry.ts` (drizzle
 *    schema re-exports), and `.orion/generated/catalog-registry.ts` (parsed
 *    from `src/lib/ai/catalog.ts` when present) — the SAME formats the
 *    template's artifact generator emits.
 * 3. Rewrites `.orion/mcp-lock.json` with
 *    `@orionstack/next`'s `computeToolDescriptorHash` — ZERO hash-mismatch by
 *    construction (the same canonical-JSON SHA-256 implementation).
 * 4. Diffs the drizzle tables against the last snapshot (`.orion/schema-snapshot.json`)
 *    and surfaces dropped-table/column warnings as `unsafeChanges`.
 * 5. Updates `orion.json` (`features[]`, `updatedAt`) through the kernel
 *    manifest schema, then flushes EVERYTHING through the guarded writer
 *    (machine-owned files update in place; still previewed under --dry-run).
 */

/** Options for {@link runSync} (sync composes its own VFS). */
export interface SyncOptions extends Omit<FlushOptions, "vfs"> {
  readonly projectRoot: string;
}

/** A drizzle structural change versus the last snapshot. */
export interface DrizzleUnsafeChange {
  readonly kind: "column-dropped" | "table-dropped" | "type-changed";
  readonly detail: string;
}

/** Result of {@link runSync}. */
export interface SyncResult {
  /** Feature slugs discovered under src/features/<feature>/mcp.ts. */
  readonly features: readonly string[];
  /** Tool names that were (re)pinned into `.orion/mcp-lock.json`. */
  readonly tools: readonly string[];
  /** Drizzle structural warnings (dropped tables/columns vs snapshot). */
  readonly unsafeChanges: readonly DrizzleUnsafeChange[];
  /** Non-fatal warnings (missing manifest, unparseable catalog, ...). */
  readonly warnings: readonly string[];
  readonly flush: FlushResult;
}

/** Feature descriptor extraction result. */
interface FeatureTools {
  readonly feature: string;
  readonly descriptors: OrionToolDescriptor[];
  /** Exported `register*Tools(server, session)` function name (null when absent). */
  readonly registerFn: string | null;
}

/** Modules stubbed during descriptor extraction (register-only imports). */
const SYNC_STUB_MODULES = new Set(["server-only", "next/headers", "next/navigation", "next/cache"]);

const VERBS = new Set(["create", "delete", "list", "toggle", "update", "get"]);

/**
 * Runs the full sync: descriptor extraction → registry regeneration →
 * lockfile rewrite → snapshot diff → manifest update → guarded flush.
 */
export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const projectRoot = options.projectRoot;
  const warnings: string[] = [];

  // ── Manifest ───────────────────────────────────────────────────────
  const manifestPath = join(projectRoot, "orion.json");
  const manifestRaw = readFileSyncSafe(manifestPath);
  if (manifestRaw === null) {
    throw new OrionError(`orion.json is missing in "${projectRoot}" — run \`orion init\` first.`, {
      code: "CONFIG_INVALID",
      fixCommand: "orion init",
    });
  }
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestRaw);
  } catch (cause) {
    throw new OrionError("orion.json is not valid JSON.", {
      cause,
      code: "MANIFEST_CORRUPT",
      fixCommand: "Fix orion.json or regenerate it with `orion init`.",
    });
  }
  const parsedManifest = OrionManifestSchema.safeParse(manifestJson);
  if (!parsedManifest.success) {
    throw new OrionError(`orion.json is not a valid Orion manifest (version 1).`, {
      code: "MANIFEST_CORRUPT",
      details: { issues: parsedManifest.error.issues.map((issue) => issue.path.join(".")) },
      fixCommand: "Fix orion.json or regenerate it with `orion init`.",
    });
  }

  // ── Feature discovery + descriptor extraction ──────────────────────
  const featuresDir = join(projectRoot, "src", "features");
  const features = existsSync(featuresDir)
    ? readdirSync(featuresDir, { withFileTypes: true })
        .filter(
          (dirent) => dirent.isDirectory() && existsSync(join(featuresDir, dirent.name, "mcp.ts")),
        )
        .map((dirent) => dirent.name)
        .sort()
    : [];

  const featureTools: FeatureTools[] = [];
  for (const feature of features) {
    try {
      const mcpSource = readFileSyncSafe(join(featuresDir, feature, "mcp.ts"));
      const registerMatch =
        mcpSource === null ? null : /export function (register\w*Tools)\s*\(/.exec(mcpSource);
      featureTools.push({
        descriptors: await extractDescriptors(join(featuresDir, feature, "mcp.ts"), projectRoot),
        feature,
        registerFn: registerMatch?.[1] ?? null,
      });
    } catch (cause) {
      throw new OrionError(`Failed to extract MCP descriptors from feature "${feature}".`, {
        cause,
        code: "MANIFEST_CORRUPT",
        details: { feature },
        fixCommand: "Check the feature's mcp.ts exports (ToolDescriptor-shaped arrays).",
      });
    }
  }

  const allDescriptors = featureTools.flatMap((entry) => entry.descriptors);

  // ── Generated registries ───────────────────────────────────────────
  const vfs = new VirtualFileSystem();
  vfs.writeFile(
    ".orion/generated/mcp-registry.ts",
    mcpRegistrySource(
      allDescriptors,
      featureTools
        .filter((entry) => entry.registerFn !== null)
        .map((entry) => ({ feature: entry.feature, registerFn: entry.registerFn as string })),
    ),
  );
  vfs.writeFile(".orion/generated/rpc-routers.ts", rpcRoutersSource(projectRoot, features));
  vfs.writeFile(".orion/generated/schema-registry.ts", schemaRegistrySource(projectRoot, features));
  const catalogSource = catalogRegistrySource(projectRoot);
  if (catalogSource !== null) {
    vfs.writeFile(".orion/generated/catalog-registry.ts", catalogSource);
  }

  // ── Lockfile (hash from @orionstack/next — zero mismatch) ──────────
  const lockfile: Record<string, string> = {};
  for (const descriptor of allDescriptors) {
    lockfile[descriptor.name] = computeToolDescriptorHash(descriptor);
  }
  vfs.writeFile(".orion/mcp-lock.json", `${JSON.stringify(lockfile, null, 2)}\n`);

  // ── Drizzle snapshot diff ──────────────────────────────────────────
  const currentTables = parseDrizzleTables(projectRoot);
  const snapshotPath = join(projectRoot, ".orion", "schema-snapshot.json");
  const previousRaw = readFileSyncSafe(snapshotPath);
  const unsafeChanges: DrizzleUnsafeChange[] = [];
  if (previousRaw !== null) {
    const previous = JSON.parse(previousRaw) as Record<string, Record<string, string>>;
    unsafeChanges.push(...diffTables(previous, currentTables));
  }
  vfs.writeFile(".orion/schema-snapshot.json", `${JSON.stringify(currentTables, null, 2)}\n`);

  // ── Manifest update ────────────────────────────────────────────────
  const nextManifest = OrionManifestSchema.parse({
    ...parsedManifest.data,
    features,
    updatedAt: new Date().toISOString(),
  });
  vfs.writeFile("orion.json", `${JSON.stringify(nextManifest, null, 2)}\n`);

  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  return {
    features,
    flush,
    tools: allDescriptors.map((descriptor) => descriptor.name),
    unsafeChanges,
    warnings,
  };
}

// ── Descriptor extraction (jiti runtime load with staged rewrites) ────

/**
 * Extracts the live MCP tool descriptors for EVERY feature under
 * `src/features/*` using the same jiti staged-rewrite loader the sync
 * engine uses. Standalone export consumed by `@orionstack/security`'s
 * lockfile-integrity stage — one implementation, zero drift.
 */
export async function extractFeatureToolDescriptors(
  projectRoot: string,
): Promise<{ feature: string; descriptors: OrionToolDescriptor[] }[]> {
  const featuresDir = join(projectRoot, "src", "features");
  const features = existsSync(featuresDir)
    ? readdirSync(featuresDir, { withFileTypes: true })
        .filter(
          (dirent) => dirent.isDirectory() && existsSync(join(featuresDir, dirent.name, "mcp.ts")),
        )
        .map((dirent) => dirent.name)
        .sort()
    : [];
  const extracted: { feature: string; descriptors: OrionToolDescriptor[] }[] = [];
  for (const feature of features) {
    extracted.push({
      descriptors: await extractDescriptors(join(featuresDir, feature, "mcp.ts"), projectRoot),
      feature,
    });
  }
  return extracted;
}

/**
 * Loads a feature's `mcp.ts` via jiti after rewriting its specifiers:
 * `./dal` (and any sibling module importing server infrastructure) is
 * stubbed, `zod`/`@orionstack/next` resolve from the project (or compiler
 * install), and `@/*` aliases resolve under the project's `src` dir.
 */
async function extractDescriptors(
  mcpPath: string,
  projectRoot: string,
): Promise<OrionToolDescriptor[]> {
  const source = readFileSync(mcpPath, "utf8");
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("mcp.ts", source);
  const featureDir = dirname(mcpPath);

  const stageDir = join(
    tmpdir(),
    `orion-sync-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(stageDir, { recursive: true });

  const rewrite = (specifier: string): string | null => {
    if (SYNC_STUB_MODULES.has(specifier)) {
      return pathToFileURL(createStub()).href;
    }
    if (specifier.startsWith("@/")) {
      const resolved = resolveUnderSrc(projectRoot, specifier.slice(2));
      return resolved === null ? null : pathToFileURL(resolved).href;
    }
    if (
      specifier === "zod" ||
      specifier === "@orionstack/next" ||
      specifier === "@orionstack/core"
    ) {
      const resolved = resolvePackage(specifier, projectRoot);
      return resolved === null ? null : pathToFileURL(resolved).href;
    }
    return null;
  };

  for (const declaration of sourceFile.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (specifier.startsWith("./")) {
      if (specifier === "./schema" || specifier === "./schema.ts") {
        // Pure-zod sibling: load the REAL file so z.toJSONSchema descriptors
        // stay byte-identical to the application's runtime output.
        const schemaTs = join(featureDir, "schema.ts");
        const schemaTsx = join(featureDir, "schema.tsx");
        declaration.setModuleSpecifier(
          pathToFileURL(existsSync(schemaTs) ? schemaTs : schemaTsx).href,
        );
        continue;
      }
      // dal/api/store siblings pull drizzle/db — irrelevant for descriptors.
      declaration.setModuleSpecifier(pathToFileURL(join(stageDir, "orion-dal-stub.mjs")).href);
      continue;
    }
    const replacement = rewrite(specifier);
    if (replacement !== null) {
      declaration.setModuleSpecifier(replacement);
    }
  }

  const stageMcp = join(stageDir, "mcp.ts");
  writeFileSync(stageMcp, sourceFile.getFullText(), "utf8");
  writeFileSync(
    join(stageDir, "orion-dal-stub.mjs"),
    "// Orion sync stub: dal layer is irrelevant for descriptor extraction.\nexport {};\n",
    "utf8",
  );

  try {
    const jiti = createJiti(import.meta.url, {
      fsCache: false,
      interopDefault: true,
      moduleCache: false,
    });
    const mod = (await jiti.import(stageMcp)) as Record<string, unknown>;
    const descriptors: OrionToolDescriptor[] = [];
    for (const [exportName, value] of Object.entries(mod)) {
      if (!exportName.toLowerCase().includes("tooldescriptors") || !Array.isArray(value)) {
        continue;
      }
      for (const candidate of value) {
        const descriptor = asDescriptor(candidate);
        if (descriptor) {
          descriptors.push(descriptor);
        }
      }
    }
    if (descriptors.length === 0) {
      throw new OrionError("No ToolDescriptor-shaped exports found.", {
        code: "MANIFEST_CORRUPT",
        details: { exports: Object.keys(mod) },
      });
    }
    return descriptors;
  } finally {
    rmSync(stageDir, { force: true, recursive: true });
  }
}

function asDescriptor(candidate: unknown): OrionToolDescriptor | null {
  if (typeof candidate !== "object" || candidate === null) {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  if (typeof record["name"] !== "string" || typeof record["description"] !== "string") {
    return null;
  }
  if (record["inputSchemaJson"] === undefined || typeof record["inputSchemaJson"] === "function") {
    return null;
  }
  return {
    description: record["description"],
    inputSchemaJson: record["inputSchemaJson"],
    name: record["name"],
  };
}

function createStub(): string {
  const dir = join(
    tmpdir(),
    `orion-sync-stub-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "server-only.mjs");
  writeFileSync(path, "// Orion sync stub (server-only guard).\nexport {};\n", "utf8");
  return path;
}

function resolveUnderSrc(projectRoot: string, aliasPath: string): string | null {
  for (const candidate of [
    join(projectRoot, "src", aliasPath),
    join(projectRoot, "src", `${aliasPath}.ts`),
    join(projectRoot, "src", `${aliasPath}.tsx`),
    join(projectRoot, "src", aliasPath, "index.ts"),
  ]) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves a package ENTRY file (exports "." — the `/package.json` subpath is
 * routinely forbidden by export maps) from the target project first, then
 * from the compiler's own install. Falls back to the known monorepo sibling
 * layout so jiti NEVER resolves bare specifiers itself (its fallback
 * resolution breaks on Windows junctions).
 */
function resolvePackage(packageName: string, projectRoot: string): string | null {
  const siblings: Record<string, string> = {
    "@orionstack/core": "../../core/dist/index.mjs",
    "@orionstack/next": "../../next/dist/index.mjs",
  };
  const sibling = siblings[packageName];
  if (sibling) {
    try {
      const siblingPath = fileURLToPath(new URL(sibling, import.meta.url));
      if (existsSync(siblingPath)) {
        return siblingPath;
      }
    } catch {
      // fall through to require resolution
    }
  }
  for (const base of [join(projectRoot, "package.json"), fileURLToPath(import.meta.url)]) {
    try {
      const requireFrom = createRequire(pathToFileURL(base));
      return requireFrom.resolve(packageName);
    } catch {
      // try next base
    }
  }
  return null;
}

// ── Generated registry sources (formats match the template generator) ──

function mcpRegistrySource(
  descriptors: readonly OrionToolDescriptor[],
  features: readonly { readonly feature: string; readonly registerFn: string }[],
): string {
  const entries = descriptors
    .map((tool) => {
      const schema = JSON.stringify(tool.inputSchemaJson, null, 2)
        .split("\n")
        .map((line, index) => (index === 0 ? line : `    ${line}`))
        .join("\n");
      return `  {\n    name: ${JSON.stringify(tool.name)},\n    description: ${JSON.stringify(tool.description)},\n    inputSchemaJson: ${schema},\n  },`;
    })
    .join("\n");
  // Relative (not `@/`) so plain-Node consumers (tests, jiti, scripts) can
  // load the registry without tsconfig path-alias resolution.
  const registerImports = features
    .map(
      (entry) => `import { ${entry.registerFn} } from "../../src/features/${entry.feature}/mcp";`,
    )
    .join("\n");
  const registerCalls = features
    .map((entry) => `  ${entry.registerFn}(server, session);`)
    .join("\n");
  return [
    "/**",
    " * GENERATED FILE — do not edit by hand.",
    " * Regenerate with: `orion sync`.",
    " * Source of truth: src/features/<feature>/mcp.ts.",
    " */",
    'import type { McpServer } from "@modelcontextprotocol/server";',
    'import type { OrionSessionDto } from "@orionstack/core";',
    'import type { OrionToolDescriptor } from "@orionstack/next";',
    ...(registerImports === "" ? [] : ["", registerImports]),
    "",
    "export const mcpToolDescriptors = [",
    entries,
    "] as const satisfies readonly OrionToolDescriptor[];",
    "",
    "/**",
    " * Registers every discovered feature's MCP tools for one verified",
    " * session. The host route calls this instead of importing features",
    " * directly, so `orion g feature` + `orion sync` add tools without any",
    " * hand-edited route code.",
    " */",
    "export function registerGeneratedMcpTools(server: McpServer, session: OrionSessionDto): void {",
    registerCalls === "" ? "  // No features discovered yet." : registerCalls,
    "}",
    "",
  ].join("\n");
}

/** CRUD verb keys derived from a feature's exported procedure names. */
function apiExports(projectRoot: string, feature: string): Record<string, string> {
  const apiPath = join(projectRoot, "src", "features", feature, "api.ts");
  const source = readFileSyncSafe(apiPath);
  if (source === null) {
    return {};
  }
  const sourceFile = new Project({ useInMemoryFileSystem: true }).createSourceFile(
    "api.ts",
    source,
  );
  const entries: Record<string, string> = {};
  for (const statement of sourceFile.getVariableStatements()) {
    if (
      !(statement.getModifiers() ?? []).some(
        (modifier) => modifier.getKind() === SyntaxKind.ExportKeyword,
      )
    ) {
      continue;
    }
    const exportName = statement.getDeclarations()[0]?.getName();
    if (!exportName) {
      continue;
    }
    const verbKey = firstVerbWord(exportName);
    entries[verbKey ?? exportName] = exportName;
  }
  return entries;
}

function firstVerbWord(exportName: string): string | null {
  const lower = exportName.toLowerCase();
  for (const verb of VERBS) {
    if (lower.startsWith(verb)) {
      return verb;
    }
  }
  return null;
}

function rpcRoutersSource(projectRoot: string, features: readonly string[]): string {
  const imports: string[] = [];
  const blocks: string[] = [];
  for (const feature of features) {
    const namespace = `${camel(feature)}Api`;
    const entries = Object.entries(apiExports(projectRoot, feature))
      .map(([key, exportName]) => `${key}: ${namespace}.${exportName}`)
      .sort()
      .join(", ");
    imports.push(`import * as ${namespace} from "@/features/${feature}/api";`);
    blocks.push(`  ${JSON.stringify(feature)}: { ${entries} },`);
  }
  return [
    "/**",
    " * GENERATED FILE — do not edit by hand.",
    " * Regenerate with: `orion sync`.",
    " * Wire contract: consume via `import { generatedFeatureRouters }` in the",
    " * user router (src/lib/rpc/router.ts); verb keys follow the CRUD convention.",
    " */",
    "",
    ...imports,
    "",
    "export const generatedFeatureRouters = {",
    ...blocks,
    "};",
    "",
  ].join("\n");
}

function schemaRegistrySource(projectRoot: string, features: readonly string[]): string {
  const reexports = features
    .filter((feature) => existsSync(join(projectRoot, "src", "db", "schema", `${feature}.ts`)))
    .map((feature) => `export * from "@/db/schema/${feature}";`);
  return [
    "/**",
    " * GENERATED FILE — do not edit by hand.",
    " * Regenerate with: `orion sync`.",
    " */",
    "",
    ...(reexports.length > 0 ? [...reexports, ""] : []),
  ].join("\n");
}

/** Parses the template's `defineCatalog` components map statically. */
function catalogRegistrySource(projectRoot: string): string | null {
  const catalogPath = join(projectRoot, "src", "lib", "ai", "catalog.ts");
  const source = readFileSyncSafe(catalogPath);
  if (source === null) {
    return null;
  }
  try {
    const sourceFile = new Project({ useInMemoryFileSystem: true }).createSourceFile(
      "catalog.ts",
      source,
    );
    const call = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((entry) => entry.getExpression().getText() === "defineCatalog");
    const componentsObject = call
      ?.getArguments()[1]
      ?.asKind(SyntaxKind.ObjectLiteralExpression)
      ?.getProperty("components")
      ?.asKindOrThrow(SyntaxKind.PropertyAssignment)
      .getInitializer()
      ?.asKindOrThrow(SyntaxKind.ObjectLiteralExpression);
    if (!componentsObject) {
      return null;
    }
    const entries: string[] = [];
    for (const property of componentsObject.getProperties()) {
      const assignment = property.asKind(SyntaxKind.PropertyAssignment);
      const valueObject = assignment?.getInitializer()?.asKind(SyntaxKind.ObjectLiteralExpression);
      const id = stringProperty(valueObject, "id");
      const description = stringProperty(valueObject, "description");
      const name =
        assignment
          ?.getNameNode()
          .getText()
          .replaceAll(/^["']|["']$/g, "") ?? "";
      if (id && description && name) {
        entries.push(
          `  ${JSON.stringify(name)}: { id: ${JSON.stringify(id)}, description: ${JSON.stringify(description)} },`,
        );
      }
    }
    return [
      "/**",
      " * GENERATED FILE — do not edit by hand.",
      " * Regenerate with: `orion sync`.",
      " * Source of truth: src/lib/ai/catalog.ts (defineCatalog).",
      " */",
      "",
      "export interface CatalogRegistryEntry {",
      "  readonly description: string;",
      "  readonly id: string;",
      "}",
      "",
      "export const catalogRegistry: Readonly<Record<string, CatalogRegistryEntry>> = {",
      ...entries,
      "};",
      "",
    ].join("\n");
  } catch {
    return null;
  }
}

function stringProperty(
  object: import("ts-morph").ObjectLiteralExpression | undefined,
  name: string,
): string | null {
  const property = object?.getProperty(name)?.asKind(SyntaxKind.PropertyAssignment);
  const initializer = property?.getInitializer()?.asKind(SyntaxKind.StringLiteral);
  return initializer?.getLiteralText() ?? null;
}

// ── Drizzle snapshot diff ─────────────────────────────────────────────

/** Parses every `sqliteTable(...)` declaration under `src/db/schema/*.ts`. */
function parseDrizzleTables(projectRoot: string): Record<string, Record<string, string>> {
  const schemaDir = join(projectRoot, "src", "db", "schema");
  if (!existsSync(schemaDir)) {
    return {};
  }
  const tables: Record<string, Record<string, string>> = {};
  for (const dirent of readdirSync(schemaDir, { withFileTypes: true })) {
    if (!dirent.isFile() || !dirent.name.endsWith(".ts")) {
      continue;
    }
    const source = readFileSyncSafe(join(schemaDir, dirent.name));
    if (source === null) {
      continue;
    }
    const sourceFile = new Project({ useInMemoryFileSystem: true }).createSourceFile(
      dirent.name,
      source,
    );
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.getExpression().getText() !== "sqliteTable") {
        continue;
      }
      const nameLiteral = call.getArguments()[0]?.asKind(SyntaxKind.StringLiteral);
      const columnsObject = call.getArguments()[1]?.asKind(SyntaxKind.ObjectLiteralExpression);
      if (!nameLiteral || !columnsObject) {
        continue;
      }
      const columns: Record<string, string> = {};
      for (const property of columnsObject.getProperties()) {
        const assignment = property.asKind(SyntaxKind.PropertyAssignment);
        if (!assignment) {
          continue;
        }
        // Normalize CRLF → LF so snapshots stay platform-independent: git
        // autocrlf on Windows checks out schema sources with CRLF, and an
        // un-normalized multi-line initializer would report phantom
        // `type-changed` unsafe changes on every re-sync.
        columns[assignment.getName()] =
          assignment.getInitializer()?.getText().replace(/\r\n?/g, "\n").slice(0, 80) ?? "";
      }
      tables[nameLiteral.getLiteralText()] = columns;
    }
  }
  return tables;
}

function diffTables(
  previous: Record<string, Record<string, string>>,
  current: Record<string, Record<string, string>>,
): DrizzleUnsafeChange[] {
  const changes: DrizzleUnsafeChange[] = [];
  for (const [tableName, previousColumns] of Object.entries(previous)) {
    const currentColumns = current[tableName];
    if (!currentColumns) {
      changes.push({
        detail: `table "${tableName}" no longer exists in src/db/schema`,
        kind: "table-dropped",
      });
      continue;
    }
    for (const [columnName, previousType] of Object.entries(previousColumns)) {
      const currentType = currentColumns[columnName];
      if (currentType === undefined) {
        changes.push({
          detail: `column "${columnName}" dropped from table "${tableName}"`,
          kind: "column-dropped",
        });
      } else if (currentType !== previousType) {
        changes.push({
          detail: `column "${tableName}.${columnName}" definition changed`,
          kind: "type-changed",
        });
      }
    }
  }
  return changes;
}
