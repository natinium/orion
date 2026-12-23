import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OrionError, OrionManifestSchema, ORION_VERSION, PINNED_VERSIONS } from "@orionstack/core";
import { encodePreset } from "@orionstack/registry";
import type { PresetSelection } from "@orionstack/registry";
import { Project, SyntaxKind } from "ts-morph";
import { validateCompatibility } from "../compatibility";
import { camel } from "../internal/names";
import { normalizeRelPath } from "../vfs";
import { createVfs } from "../vfs";
import { walkRealDirectory } from "../vfs";
import { flushVfsWithGuardrails } from "../guardrails/flush";
import type { FlushOptions, FlushResult } from "../guardrails/flush";
import { TEMPLATE_COPY_EXCLUDES, resolveTemplateRoot } from "../templates-loader";
import type { VirtualFileSystem } from "../vfs";

/**
 * `init` compiler — composes a complete Orion application from the next-web
 * reference template inside a VFS, personalizes it (project name, database,
 * deploy target, preset, fresh `BETTER_AUTH_SECRET`), pins workspace
 * dependencies to the released `@orionstack/*` versions, and flushes through
 * the standard guardrail chain.
 */

/** Options for {@link compileInit} (init composes its own VFS). */
export interface InitOptions extends Omit<FlushOptions, "vfs"> {
  /** New project directory (absolute). Created when missing. */
  readonly projectRoot: string;
  /** Project name (also used as npm package name). */
  readonly projectName: string;
  /** Full preset selection (validated by the registry preset packer). */
  readonly preset: PresetSelection;
}

/** Result of {@link compileInit}. */
export interface InitResult {
  /** Guarded flush outcome. */
  readonly flush: FlushResult;
  /**
   * Set when the target sits inside an ancestor pnpm workspace: the nearest
   * ancestor directory containing `pnpm-workspace.yaml`. An isolated child
   * `pnpm-workspace.yaml` was written into the scaffold so installs stay
   * local to the app (Task 08 D3.2).
   */
  readonly parentWorkspace?: string;
  /** Encoded preset string (version char + base62 payload). */
  readonly preset: string;
  /** Fresh `BETTER_AUTH_SECRET` written into `.env` (exposed once, for logs). */
  readonly secret: string;
}

/** Files excluded from the template copy (never shipped into a scaffold). */
const TEMPLATE_FILE_EXCLUDES = new Set([".gitkeep"]);

/**
 * Isolated child workspace file written ONLY when a parent workspace was
 * detected (see {@link detectParentWorkspace}).
 */
const ISOLATED_WORKSPACE_FILE = [
  "# Orion scaffold isolation (written by `orion init`):",
  "# the scaffold sits inside a parent pnpm workspace — making this app its",
  "# own (empty) workspace root keeps `pnpm install` local to the app.",
  "packages: []",
  "",
].join("\n");

/**
 * Composes the init file set and flushes it with guardrails. In a fresh
 * directory every file is new (`flush.written`); over an existing project the
 * user-owned conflicts behave exactly like every other compiler surface.
 */
export async function compileInit(options: InitOptions): Promise<InitResult> {
  const templateRoot = resolveTemplateRoot();
  const vfs = copyTemplateIntoVfs(templateRoot);

  const projectName = normalizeProjectName(options.projectName);
  const secret = randomBytes(32).toString("hex");
  const exampleSecret = randomBytes(32).toString("hex");
  const preset = encodePreset(options.preset);

  // Task 08 D3.2: scaffolding inside an ancestor pnpm workspace made
  // `pnpm install` in the new app resolve to the PARENT monorepo (empirically
  // verified with pnpm 10 — the child install runs the whole parent graph).
  // An isolated `packages: []` child workspace file makes the app its own
  // workspace root so installs stay local. Only written when a parent
  // workspace exists — templates/next-web inside Orion itself is untouched.
  const parentWorkspace = detectParentWorkspace(options.projectRoot);
  if (parentWorkspace !== undefined) {
    vfs.writeFile("pnpm-workspace.yaml", ISOLATED_WORKSPACE_FILE);
  }

  const packageJson = JSON.parse(vfs.readFile("package.json")) as Record<string, unknown>;
  packageJson["name"] = projectName;
  packageJson["version"] = "0.1.0";
  packageJson["dependencies"] = rewriteWorkspaceDeps(packageJson["dependencies"]);
  packageJson["devDependencies"] = rewriteWorkspaceDeps(packageJson["devDependencies"]);
  vfs.writeFile("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);

  rewriteOrionConfig(vfs, projectName, options.preset);
  writeEnvFile(vfs, ".env", secret, options.preset, projectName);
  writeEnvFile(vfs, ".env.example", exampleSecret, options.preset, projectName);
  rewriteStandaloneTsconfig(vfs);

  const pluginIds = collectTemplatePluginIds(vfs.readFile("orion.config.ts"));
  const features = collectTemplateFeatures(templateRoot);
  const manifest = OrionManifestSchema.parse({
    createdAt: new Date().toISOString(),
    db: options.preset.db,
    deploy: options.preset.deploy,
    features,
    framework: "next",
    orionVersion: ORION_VERSION,
    plugins: pluginIds,
    preset,
    projectName,
    reproducibleCommand: `pnpm dlx @orionstack/cli@${ORION_VERSION} init ${projectName} --db ${options.preset.db} --deploy ${options.preset.deploy} --preset ${preset}`,
    updatedAt: new Date().toISOString(),
    version: "1",
  });
  vfs.writeFile("orion.json", `${JSON.stringify(manifest, null, 2)}\n`);

  const dependencies = (packageJson["dependencies"] ?? {}) as Record<string, string>;
  const devDependencies = (packageJson["devDependencies"] ?? {}) as Record<string, string>;
  validateCompatibility({
    db: manifest.db,
    deploy: manifest.deploy,
    dependencies,
    devDependencies,
    framework: manifest.framework,
    plugins: pluginIds.map((id) => ({ id })),
  });

  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  return {
    flush,
    preset,
    secret,
    ...(parentWorkspace === undefined ? {} : { parentWorkspace }),
  };
}

/**
 * Walks upward from the target root (excluding the target itself) to find
 * the nearest ancestor directory containing `pnpm-workspace.yaml`.
 */
function detectParentWorkspace(projectRoot: string): string | undefined {
  let current = dirname(projectRoot);
  for (;;) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined; // filesystem root reached
    }
    current = parent;
  }
}

/** Copies the template tree into the VFS — agent docs included, .gitkeep dropped. */
function copyTemplateIntoVfs(templateRoot: string): VirtualFileSystem {
  const vfs = createVfs();
  for (const absolutePath of walkRealDirectory(templateRoot, {
    excludeSegments: TEMPLATE_COPY_EXCLUDES,
  })) {
    const relPath = normalizeRelPath(absolutePath.slice(templateRoot.length + 1));
    if (TEMPLATE_FILE_EXCLUDES.has(relPath)) {
      continue;
    }
    vfs.writeFile(relPath, readFileSync(absolutePath, "utf8"));
  }
  return vfs;
}

/** Manifest-compatible project name (lowercase alnum, dash, underscore). */
function normalizeProjectName(projectName: string): string {
  const normalized = projectName.trim().toLowerCase().replaceAll(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9-_]{0,62}$/.test(normalized)) {
    throw new OrionError(
      `Project name "${projectName}" must be lowercase alphanumeric with dashes or underscores (max 63 chars).`,
      { code: "CONFIG_INVALID" },
    );
  }
  return normalized;
}

/** Rewrites `workspace:*` deps into the pinned released versions. */
function rewriteWorkspaceDeps(deps: unknown): Record<string, string> {
  const rewritten: Record<string, string> = {};
  for (const [name, version] of Object.entries((deps ?? {}) as Record<string, string>)) {
    if (version === "workspace:*") {
      rewritten[name] = PINNED_VERSIONS[name as keyof typeof PINNED_VERSIONS] ?? "0.1.0";
      continue;
    }
    rewritten[name] = version;
  }
  return rewritten;
}

/**
 * Base compiler options inlined into every scaffolded app. The template
 * tsconfig `extends` the monorepo's `tsconfig.base.json`, which does not
 * exist outside the repository — scaffolded apps must be fully standalone.
 * Keep in sync with the root `tsconfig.base.json`.
 */
const STANDALONE_APP_COMPILER_OPTIONS: Record<string, unknown> = {
  target: "ES2022",
  lib: ["ES2022"],
  module: "ESNext",
  moduleResolution: "bundler",
  moduleDetection: "force",
  strict: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  esModuleInterop: true,
  skipLibCheck: true,
  forceConsistentCasingInFileNames: true,
  resolveJsonModule: true,
  declaration: true,
  noEmit: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noFallthroughCasesInSwitch: true,
};

/**
 * Replaces the template tsconfig's monorepo-relative `extends` with the
 * inlined standalone base options (template options win on conflicts).
 */
function rewriteStandaloneTsconfig(vfs: VirtualFileSystem): void {
  if (!vfs.listFiles().includes("tsconfig.json")) {
    return;
  }
  const tsconfig = JSON.parse(vfs.readFile("tsconfig.json")) as {
    extends?: string;
    compilerOptions?: Record<string, unknown>;
  };
  const templateOptions = tsconfig.compilerOptions ?? {};
  delete tsconfig.extends;
  tsconfig.compilerOptions = { ...STANDALONE_APP_COMPILER_OPTIONS, ...templateOptions };
  vfs.writeFile("tsconfig.json", `${JSON.stringify(tsconfig, null, 2)}\n`);
}

/** Updates `app.name`/`app.slug`/`db`/`deploy` inside the template config. */
function rewriteOrionConfig(
  vfs: VirtualFileSystem,
  projectName: string,
  preset: PresetSelection,
): void {
  const source = vfs.readFile("orion.config.ts");
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("orion.config.ts", source);

  const configCall = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((call) => call.getExpression().getText() === "defineOrionConfig");
  if (!configCall) {
    throw new OrionError("Template orion.config.ts has no defineOrionConfig(...) call.", {
      code: "CONFIG_INVALID",
    });
  }
  const configObject = configCall
    .getArguments()[0]
    ?.asKindOrThrow(SyntaxKind.ObjectLiteralExpression);

  const appProperty = configObject
    ?.getProperty("app")
    ?.asKindOrThrow(SyntaxKind.PropertyAssignment);
  const appObject = appProperty
    ?.getInitializer()
    ?.asKindOrThrow(SyntaxKind.ObjectLiteralExpression);
  for (const property of appObject?.getProperties() ?? []) {
    const assignment = property.asKindOrThrow(SyntaxKind.PropertyAssignment);
    if (assignment.getName() === "name") {
      assignment.setInitializer(`"${titleCase(projectName)}"`);
    }
    if (assignment.getName() === "slug") {
      assignment.setInitializer(`"${projectName}"`);
    }
  }
  for (const key of ["db", "deploy"] as const) {
    const property = configObject?.getProperty(key)?.asKindOrThrow(SyntaxKind.PropertyAssignment);
    if (property) {
      property.setInitializer(`"${preset[key]}"`);
    }
  }

  vfs.writeFile("orion.config.ts", sourceFile.getFullText());
}

function titleCase(slug: string): string {
  return slug
    .split(/[-_]/)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

/** Writes `.env`-style files with the fresh secret and dialect-aware URL. */
function writeEnvFile(
  vfs: VirtualFileSystem,
  relPath: string,
  secret: string,
  preset: PresetSelection,
  projectName: string,
): void {
  const databaseUrl =
    preset.db === "postgres"
      ? `postgresql://postgres:postgres@localhost:5432/${camel(projectName).replaceAll("-", "_")}`
      : "file:./.data/local.db";
  const lines = [
    "# Orion application environment (generated by `orion init`).",
    "DATABASE_URL=" + databaseUrl,
    "BETTER_AUTH_SECRET=" + secret,
    "NEXT_PUBLIC_APP_URL=http://localhost:3000",
    "ORION_MCP_RESOURCE_URI=http://localhost:3000/api/mcp",
    "",
  ];
  vfs.writeFile(relPath, lines.join("\n"));
}

/** Extracts `defineOrionPlugin({ id: "..." })` ids from config source. */
function collectTemplatePluginIds(configSource: string): string[] {
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("orion.config.ts", configSource);
  const ids: string[] = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== "defineOrionPlugin") {
      continue;
    }
    const objectLiteral = call.getArguments()[0]?.asKind(SyntaxKind.ObjectLiteralExpression);
    const idProperty = objectLiteral
      ?.getProperty("id")
      ?.asKindOrThrow(SyntaxKind.PropertyAssignment);
    const initializer = idProperty?.getInitializer()?.asKind(SyntaxKind.StringLiteral);
    if (initializer) {
      ids.push(initializer.getLiteralText());
    }
  }
  return ids;
}

/** Features shipped by the template (dirs containing `mcp.ts`). */
function collectTemplateFeatures(templateRoot: string): string[] {
  const featuresDir = join(templateRoot, "src", "features");
  if (!existsSync(featuresDir)) {
    return [];
  }
  return readdirSync(featuresDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .filter((dirent) => existsSync(join(featuresDir, dirent.name, "mcp.ts")))
    .map((dirent) => dirent.name)
    .sort();
}
