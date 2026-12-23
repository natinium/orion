import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { Project, SyntaxKind } from "ts-morph";
import { z } from "zod";
import { OrionError } from "@orionstack/core";

/**
 * Loads `orion.config.ts` from a Node CLI context — WITHOUT Next.js.
 *
 * Next configs import `@/…` aliases, `server-only`, and `next/*` server
 * modules that do not exist in a plain Node process, so the loader:
 *
 * 1. rewrites every import/export specifier via a narrow ts-morph pass:
 *    - `@/x` → the real file under the project's `src` dir,
 *    - `server-only`, `next/headers`, `next/navigation`, `next/cache` →
 *      tiny virtual stub modules written to a temp dir,
 *    - `@orionstack/core` / `@orionstack/next` → the first resolvable install
 *      (the project's own, or the compiler's workspace copy),
 * 2. stages the rewritten source in a temp dir (the user's file is NEVER
 *    touched),
 * 3. imports it with jiti (TypeScript transpile, no fsCache),
 * 4. validates the default export against the runtime config schema.
 */

/** Runtime-validated shape of a loaded `orion.config.ts` default export. */
export interface RuntimeOrionConfig {
  readonly app: { readonly name: string; readonly slug: string };
  readonly db: "libsql" | "postgres";
  readonly deploy: "docker" | "vercel";
  readonly framework: "next" | "tanstack-start";
  readonly plugins: readonly { readonly id: string; readonly version: string }[];
}

/** Result of {@link loadOrionConfig}. */
export interface LoadedOrionConfig {
  readonly config: RuntimeOrionConfig;
  /** Absolute path of the REAL (unstaged) config file. */
  readonly configPath: string;
}

const CONFIG_FILENAMES = [
  "orion.config.ts",
  "orion.config.mts",
  "orion.config.mjs",
  "orion.config.js",
] as const;

/** Modules stubbed out for CLI-context loading. */
const STUB_MODULES = new Set(["server-only", "next/headers", "next/navigation", "next/cache"]);

const runtimeConfigSchema = z
  .object({
    app: z.object({ name: z.string().min(1), slug: z.string().min(1) }),
    db: z.enum(["libsql", "postgres"]),
    deploy: z.enum(["docker", "vercel"]),
    framework: z.enum(["next", "tanstack-start"]).default("next"),
    plugins: z
      .array(z.object({ id: z.string().min(1), version: z.string().min(1) }).loose())
      .default([]),
  })
  .loose();

/** Locates the project's `orion.config.*` file, or throws `CONFIG_INVALID`. */
export function resolveConfigPath(projectRoot: string): string {
  for (const filename of CONFIG_FILENAMES) {
    const candidate = join(projectRoot, filename);
    if (readable(candidate)) {
      return candidate;
    }
  }
  throw new OrionError(`No orion.config.ts found in "${projectRoot}".`, {
    code: "CONFIG_INVALID",
    details: { projectRoot },
    fixCommand: "Run `orion init` to scaffold a project with an orion.config.ts.",
  });
}

function readable(path: string): boolean {
  try {
    readFileSync(path, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads and validates the project's Orion config. See module doc for the
 * full loader chain. Throws `CONFIG_INVALID` when the config is missing or
 * its default export does not satisfy the runtime schema.
 */
export async function loadOrionConfig(projectRoot: string): Promise<LoadedOrionConfig> {
  const configPath = resolveConfigPath(projectRoot);
  const stagedPath = stageRewrittenConfig(configPath, projectRoot);

  try {
    const jiti = createJiti(import.meta.url, {
      fsCache: false,
      interopDefault: true,
      moduleCache: false,
    });
    const mod = (await jiti.import(stagedPath, { default: true })) as unknown;

    const parsed = runtimeConfigSchema.safeParse(mod);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"} — ${issue.message}`)
        .join("; ");
      throw new OrionError(`orion.config.ts default export is invalid: ${issues}`, {
        code: "CONFIG_INVALID",
        details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) },
        fixCommand: "Fix the default export of orion.config.ts (see OrionConfigInput).",
      });
    }

    return { config: parsed.data as RuntimeOrionConfig, configPath };
  } finally {
    // The staged copy is disposable — the user's real config is never touched.
    rmSync(dirname(stagedPath), { force: true, recursive: true });
  }
}

/**
 * Rewrites the config's imports into CLI-loadable absolute specifiers and
 * stages the result in a fresh temp dir. Returns the staged file path.
 */
function stageRewrittenConfig(configPath: string, projectRoot: string): string {
  const source = readFileSync(configPath, "utf8");
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("orion.config.ts", source);
  const srcDir = join(projectRoot, "src");

  const rewrite = (specifier: string): string | null => {
    if (STUB_MODULES.has(specifier)) {
      return pathToFileURL(createStubModule(specifier)).href;
    }
    if (specifier.startsWith("@/")) {
      const resolved = resolveSrcAlias(srcDir, specifier.slice(2));
      return resolved === null ? null : pathToFileURL(resolved).href;
    }
    if (specifier === "@orionstack/core" || specifier === "@orionstack/next") {
      const resolved = resolvePackage(specifier, projectRoot);
      return resolved === null ? null : pathToFileURL(resolved).href;
    }
    return null;
  };

  for (const declaration of sourceFile.getImportDeclarations()) {
    const replacement = rewrite(declaration.getModuleSpecifierValue());
    if (replacement !== null) {
      declaration.setModuleSpecifier(replacement);
    }
  }
  for (const declaration of sourceFile.getExportDeclarations()) {
    const specifierValue = declaration.getModuleSpecifierValue();
    if (specifierValue === undefined) {
      continue;
    }
    const replacement = rewrite(specifierValue);
    if (replacement !== null) {
      declaration.setModuleSpecifier(replacement);
    }
  }
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getKind() !== SyntaxKind.ImportKeyword) {
      continue;
    }
    const literal = call.getArguments()[0]?.asKind(SyntaxKind.StringLiteral);
    if (!literal) {
      continue;
    }
    const replacement = rewrite(literal.getLiteralText());
    if (replacement !== null) {
      literal.setLiteralValue(replacement);
    }
  }

  // Stage INSIDE the project (under machine-owned `.orion/cache`) so any
  // unrewritten bare specifier (zod, plugin packages, ...) still resolves
  // through the app's own node_modules via normal walk-up. /tmp staging
  // cannot see the app's installs and breaks published-CLI runs.
  const stageDir = join(
    projectRoot,
    ".orion",
    "cache",
    `orion-config-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(stageDir, { recursive: true });
  const stagedPath = join(stageDir, "orion.config.ts");
  writeFileSync(stagedPath, sourceFile.getFullText(), "utf8");
  return stagedPath;
}

/** Extension candidates for an alias target under `src`. */
function resolveSrcAlias(srcDir: string, aliasPath: string): string | null {
  const base = join(srcDir, aliasPath);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.mjs`,
    `${base}.js`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (readable(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Resolves an Orion workspace package ENTRY from the project, else from here. */
function resolvePackage(packageName: string, projectRoot: string): string | null {
  const probes = [projectRoot, dirname(fileUrlToPathSafe(import.meta.url))];
  for (const probe of probes) {
    try {
      // Exports maps forbid "./package.json" subpaths — resolve the ENTRY.
      const requireFrom = createRequire(pathToFileURL(`${probe}/package.json`));
      return requireFrom.resolve(packageName);
    } catch {
      // try the next probe root
    }
  }
  return null;
}

function fileUrlToPathSafe(url: string): string {
  return url.startsWith("file:") ? new URL(url).pathname : url;
}

/** Writes a stub module for `next/*` / `server-only` and returns its path. */
function createStubModule(specifier: string): string {
  const safeName = specifier.replaceAll("/", "-");
  const dir = mkdtempSync(join(tmpdir(), "orion-stub-"));
  const path = join(dir, `${safeName}.mjs`);
  writeFileSync(path, stubSource(specifier), "utf8");
  return path;
}

function stubSource(specifier: string): string {
  switch (specifier) {
    case "server-only":
      return "// Orion CLI stub: the 'server-only' guard is a bundler-only concept.\nexport {};\n";
    case "next/headers":
      return [
        "// Orion CLI stub for next/headers (config loading runs outside RSC).",
        "export const cookies = () => ({ get: () => undefined, getAll: () => [] });",
        "export const headers = async () => new Headers();",
        "",
      ].join("\n");
    case "next/navigation":
      return [
        "// Orion CLI stub for next/navigation.",
        "export const notFound = () => undefined;",
        "export const redirect = () => undefined;",
        "",
      ].join("\n");
    case "next/cache":
      return [
        "// Orion CLI stub for next/cache.",
        "export const revalidatePath = () => undefined;",
        "export const revalidateTag = () => undefined;",
        "",
      ].join("\n");
    default:
      return "export {};\n";
  }
}
