import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrionManifestSchema } from "@orionstack/core";
import {
  PRESET_RADII,
  PRESET_STYLES,
  PRESET_THEMES,
  PRESET_FONTS,
  PRESET_DBS,
  PRESET_DEPLOYS,
} from "@orionstack/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadOrionConfig, resolveConfigPath } from "../config-loader";
import { compileInit } from "../compilers/init-compiler";

describe("compileInit", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-init-"));
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("compiles the template into a fresh project with pinned deps and secrets", async () => {
    const result = await compileInit({
      projectRoot,
      projectName: "acme web",
      preset: {
        db: PRESET_DBS[0]!,
        deploy: PRESET_DEPLOYS[0]!,
        font: PRESET_FONTS[0]!,
        radius: PRESET_RADII[1]!,
        style: PRESET_STYLES[0]!,
        theme: PRESET_THEMES[0]!,
      },
    });

    // Guarded flush: the template copy + generated files were written.
    expect(result.flush.dryRun).toBe(false);
    expect(result.flush.written.length).toBeGreaterThan(50);
    expect(result.flush.written).toContain("package.json");
    expect(result.flush.written).toContain("orion.json");
    expect(result.flush.written).toContain("orion.config.ts");
    expect(result.flush.written).toContain(".env");
    expect(result.flush.written).toContain(".env.example");
    expect(result.preset).toMatch(/^a[0-9a-zA-Z]+$/);
    expect(result.secret).toMatch(/^[0-9a-f]{64}$/);

    // package.json: name normalized (spaces → dash), workspace:* pinned.
    const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as {
      name: string;
      version: string;
      dependencies: Record<string, string>;
    };
    expect(packageJson.name).toBe("acme-web");
    expect(packageJson.version).toBe("0.1.0");
    expect(packageJson.dependencies["@orionstack/core"]).toBe("0.1.0");
    expect(packageJson.dependencies["@orionstack/next"]).toBe("0.1.0");
    expect(JSON.stringify(packageJson)).not.toContain("workspace:*");

    // .env + .env.example carry fresh cryptographic secrets (64 hex chars).
    const env = readFileSync(join(projectRoot, ".env"), "utf8");
    const envExample = readFileSync(join(projectRoot, ".env.example"), "utf8");
    const secretOf = (content: string) =>
      /BETTER_AUTH_SECRET=([0-9a-f]{64})/.exec(content)?.[1] ?? "";
    expect(secretOf(env)).toMatch(/^[0-9a-f]{64}$/);
    expect(secretOf(envExample)).toMatch(/^[0-9a-f]{64}$/);
    expect(secretOf(env)).not.toBe("");
    expect(env).toContain("DATABASE_URL=file:./.data/local.db");

    // orion.json: valid kernel manifest with template features + preset.
    const manifest = OrionManifestSchema.parse(
      JSON.parse(readFileSync(join(projectRoot, "orion.json"), "utf8")),
    );
    expect(manifest.projectName).toBe("acme-web");
    expect(manifest.features).toEqual(["todos"]);
    expect(manifest.plugins).toContain("auth");
    expect(manifest.reproducibleCommand).toContain("orionstack/cli@0.1.0");
    expect(manifest.preset).toBe(result.preset);

    // orion.config.ts was personalized (name/slug/db/deploy).
    const configSource = readFileSync(join(projectRoot, "orion.config.ts"), "utf8");
    expect(configSource).toContain('slug: "acme-web"');
    expect(configSource).toContain('name: "Acme Web"');
    expect(configSource).toContain('db: "libsql"');
    expect(configSource).toContain('deploy: "vercel"');
  });

  it("ships AGENTS.md + CLAUDE.md + llms.txt + .mcp.json and drops .gitkeep (Task 08 D3.1)", async () => {
    const agentRoot = mkdtempSync(join(tmpdir(), "orion-init-agents-"));
    try {
      const result = await compileInit({
        projectRoot: agentRoot,
        projectName: "agent-docs-app",
        preset: {
          db: "libsql",
          deploy: "vercel",
          font: "geist",
          radius: "md",
          style: "nova",
          theme: "neutral",
        },
      });
      expect(result.flush.written).toContain("AGENTS.md");
      expect(result.flush.written).toContain("CLAUDE.md");
      expect(existsSync(join(agentRoot, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(agentRoot, "CLAUDE.md"))).toBe(true);
      expect(existsSync(join(agentRoot, "public", "llms.txt"))).toBe(true);
      expect(existsSync(join(agentRoot, ".mcp.json"))).toBe(true);
      expect(result.flush.written).not.toContain(".gitkeep");
    } finally {
      rmSync(agentRoot, { force: true, recursive: true });
    }
  });

  it("detects an ancestor pnpm workspace and writes an isolated child workspace file (Task 08 D3.2)", async () => {
    const parent = mkdtempSync(join(tmpdir(), "orion-ws-parent-"));
    const child = join(parent, "apps", "inside-ws");
    mkdirSync(child, { recursive: true });
    writeFileSync(join(parent, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
    try {
      const result = await compileInit({
        projectRoot: child,
        projectName: "inside-ws",
        preset: {
          db: "libsql",
          deploy: "vercel",
          font: "geist",
          radius: "md",
          style: "nova",
          theme: "neutral",
        },
      });
      expect(result.parentWorkspace).toBe(parent);
      const workspaceFile = readFileSync(join(child, "pnpm-workspace.yaml"), "utf8");
      expect(workspaceFile).toContain("packages: []");
      // Isolation never trades away the agent docs.
      expect(existsSync(join(child, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(child, "CLAUDE.md"))).toBe(true);
    } finally {
      rmSync(parent, { force: true, recursive: true });
    }
  });

  it("writes NO workspace file when no ancestor workspace exists", async () => {
    const plain = mkdtempSync(join(tmpdir(), "orion-init-plain-"));
    try {
      const result = await compileInit({
        projectRoot: plain,
        projectName: "plain-app",
        preset: {
          db: "libsql",
          deploy: "vercel",
          font: "geist",
          radius: "md",
          style: "nova",
          theme: "neutral",
        },
      });
      expect(result.parentWorkspace).toBeUndefined();
      expect(existsSync(join(plain, "pnpm-workspace.yaml"))).toBe(false);
    } finally {
      rmSync(plain, { force: true, recursive: true });
    }
  });

  it("produces an orion.config.ts that loads cleanly via loadOrionConfig", async () => {
    const { config, configPath } = await loadOrionConfig(projectRoot);
    expect(configPath).toBe(join(projectRoot, "orion.config.ts"));
    expect(config.app.slug).toBe("acme-web");
    expect(config.db).toBe("libsql");
    expect(config.deploy).toBe("vercel");
    expect(config.framework).toBe("next");
    expect(config.plugins.length).toBe(10);
    expect(config.plugins.map((plugin) => plugin.id)).toContain("mcp");
  });

  it("rejects invalid project names with CONFIG_INVALID", async () => {
    await expect(
      compileInit({
        projectRoot: join(projectRoot, "nope"),
        projectName: "Bad Name!!",
        preset: {
          db: "libsql",
          deploy: "vercel",
          font: "geist",
          radius: "md",
          style: "nova",
          theme: "neutral",
        },
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rewrites postgres DATABASE_URL for postgres presets", async () => {
    const postgresRoot = mkdtempSync(join(tmpdir(), "orion-init-pg-"));
    try {
      const result = await compileInit({
        projectRoot: postgresRoot,
        projectName: "pg-app",
        preset: {
          db: "postgres",
          deploy: "docker",
          font: "mono",
          radius: "2xl",
          style: "vega",
          theme: "zinc",
        },
      });
      const env = readFileSync(join(postgresRoot, ".env"), "utf8");
      expect(env).toContain("DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pgApp");
      expect(result.preset).toMatch(/^a/);
      const manifest = JSON.parse(readFileSync(join(postgresRoot, "orion.json"), "utf8")) as {
        db: string;
        deploy: string;
      };
      expect(manifest.db).toBe("postgres");
      expect(manifest.deploy).toBe("docker");
    } finally {
      rmSync(postgresRoot, { force: true, recursive: true });
    }
  });

  it("merges over an existing project through the guardrails (env keys preserved)", async () => {
    // Simulate an operator-owned .env edit, then re-run init: the secret must
    // survive as an existing key (env-merge appends only missing keys).
    const envPath = join(projectRoot, ".env");
    const originalEnv = readFileSync(envPath, "utf8");
    const operatorEnv = originalEnv.replace(
      /BETTER_AUTH_SECRET=[0-9a-f]{64}/,
      "BETTER_AUTH_SECRET=operator-owned-secret",
    );
    const { writeFileSync } = await import("node:fs");
    writeFileSync(envPath, operatorEnv, "utf8");

    // Also conflict a user-owned file.
    const { writeFileSync: wf } = await import("node:fs");
    wf(join(projectRoot, "README.md"), "# operator customized\n", "utf8");

    const result = await compileInit({
      isTTY: false,
      overwrite: false,
      projectRoot,
      projectName: "acme web",
      preset: {
        db: "libsql",
        deploy: "vercel",
        font: "geist",
        radius: "md",
        style: "nova",
        theme: "neutral",
      },
    });

    // The operator's .env secret survives the re-init (existing keys are
    // never overwritten; identical regenerated files are skipped).
    const mergedEnv = readFileSync(envPath, "utf8");
    expect(mergedEnv).toContain("BETTER_AUTH_SECRET=operator-owned-secret");
    expect(result.flush.merged).toEqual([]);
    expect(result.flush.conflicts).toEqual([]);
    expect(result.flush.skipped).toContain(".env");
    // README.md is not part of the template copy — it stays untouched.
    expect(readFileSync(join(projectRoot, "README.md"), "utf8")).toBe("# operator customized\n");
  });
});

describe("loadOrionConfig (stubs, aliases, dynamic imports)", () => {
  let configRoot = "";

  beforeAll(async () => {
    configRoot = mkdtempSync(join(tmpdir(), "orion-config-load-"));
    const { writeFileSync } = await import("node:fs");
    mkdirSync(join(configRoot, "src", "lib"), { recursive: true });
    writeFileSync(
      join(configRoot, "src", "lib", "plugin-env.ts"),
      "export const pluginEnv = [{ name: 'SHARED_FLAG', required: false }];\n",
      "utf8",
    );
    // Config with a `@/` alias import, a dynamic import, and a server-only
    // import — every rewrite path the loader handles.
    writeFileSync(
      join(configRoot, "orion.config.ts"),
      [
        'import { defineOrionConfig, defineOrionPlugin } from "@orionstack/core";',
        'import "server-only";',
        'import { pluginEnv } from "@/lib/plugin-env";',
        "async function loadExtra(): Promise<{ id: string; version: string }> {",
        '  const mod = await import("./extra-plugin");',
        "  return { id: mod.extraPlugin.id, version: mod.extraPlugin.version };",
        "}",
        "const extraPlugin = { id: 'extra', version: '1.0.0' };",
        "void loadExtra;",
        "export default defineOrionConfig({",
        '  app: { name: "Config Loader", slug: "config-loader" },',
        '  db: "postgres",',
        '  deploy: "docker",',
        '  framework: "next",',
        "  plugins: [defineOrionPlugin({ id: 'auth', version: '1.0.0', env: pluginEnv })],",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(configRoot, { force: true, recursive: true });
  });

  it("resolves the config path and rejects missing configs", () => {
    expect(resolveConfigPath(configRoot)).toBe(join(configRoot, "orion.config.ts"));
    expect(() => resolveConfigPath(tmpdir())).toThrowError(/No orion\.config\.ts found/);
  });

  it("loads the config with stubs, aliases, and package rewrites", async () => {
    const { config } = await loadOrionConfig(configRoot);
    expect(config.app.slug).toBe("config-loader");
    expect(config.db).toBe("postgres");
    expect(config.deploy).toBe("docker");
    expect(config.plugins).toHaveLength(1);
    expect(config.plugins[0]?.id).toBe("auth");
  });

  it("throws CONFIG_INVALID when the default export is malformed", async () => {
    const badRoot = mkdtempSync(join(tmpdir(), "orion-config-bad-"));
    try {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(
        join(badRoot, "orion.config.ts"),
        'export default { app: { name: "x" } };\n',
        "utf8",
      );
      await expect(loadOrionConfig(badRoot)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    } finally {
      rmSync(badRoot, { force: true, recursive: true });
    }
  });
});

describe("template resolution", () => {
  it("resolves the bundled/monorepo template and next sources", async () => {
    const { resolveOrionNextSrc, resolveTemplateRoot } = await import("../templates-loader");
    expect(resolveTemplateRoot()).toContain("templates/next-web");
    expect(resolveOrionNextSrc()).toContain("packages/next/src");
  });
});

describe("ast config mutator (idempotent plugin/index edits)", () => {
  let mutateRoot = "";

  beforeAll(() => {
    mutateRoot = mkdtempSync(join(tmpdir(), "orion-mutator-"));
  });

  afterAll(() => {
    rmSync(mutateRoot, { force: true, recursive: true });
  });

  it("adds a plugin to an inline plugins array exactly once", async () => {
    const { addPluginToConfig } = await import("../ast/config-mutator");
    const { writeFileSync } = await import("node:fs");
    const configPath = join(mutateRoot, "orion.config.ts");
    writeFileSync(
      configPath,
      [
        'import { defineOrionConfig, defineOrionPlugin } from "@orionstack/core";',
        "export default defineOrionConfig({",
        '  app: { name: "Mutator", slug: "mutator" },',
        '  db: "libsql",',
        '  deploy: "vercel",',
        '  framework: "next",',
        "  plugins: [defineOrionPlugin({ id: 'auth', version: '1.0.0' })],",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    expect(addPluginToConfig(configPath, "jobs")).toBe(true);
    const source = readFileSync(configPath, "utf8");
    expect(source).toContain('id: "jobs"');
    expect(addPluginToConfig(configPath, "jobs")).toBe(false);
    expect(source.match(/id: "jobs"/g)).toHaveLength(1);
  });

  it("adds a plugin through a const-referenced plugins array and creates missing arrays", async () => {
    const { addPluginToConfig } = await import("../ast/config-mutator");
    const { writeFileSync } = await import("node:fs");
    const configPath = join(mutateRoot, "const-plugins.config.ts");
    writeFileSync(
      configPath,
      [
        'import { defineOrionConfig, defineOrionPlugin } from "@orionstack/core";',
        "const plugins = [defineOrionPlugin({ id: 'auth', version: '1.0.0' })] as const;",
        "export default defineOrionConfig({",
        '  app: { name: "Const", slug: "const" },',
        '  db: "libsql",',
        '  deploy: "vercel",',
        '  framework: "next",',
        "  plugins,",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    expect(addPluginToConfig(configPath, "audit")).toBe(true);
    expect(readFileSync(configPath, "utf8")).toContain('id: "audit"');

    const missingPath = join(mutateRoot, "no-plugins.config.ts");
    writeFileSync(
      missingPath,
      [
        'import { defineOrionConfig } from "@orionstack/core";',
        "export default defineOrionConfig({",
        '  app: { name: "None", slug: "none" },',
        '  db: "libsql",',
        '  deploy: "vercel",',
        '  framework: "next",',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    expect(addPluginToConfig(missingPath, "jobs")).toBe(true);
    expect(readFileSync(missingPath, "utf8")).toContain("plugins: []");
  });

  it("rejects configs without defineOrionConfig and adds index exports idempotently", async () => {
    const { addPluginToConfig, exportSchemaInIndex } = await import("../ast/config-mutator");
    const { writeFileSync } = await import("node:fs");
    const plainPath = join(mutateRoot, "plain.config.ts");
    writeFileSync(plainPath, "export default {};\n", "utf8");
    expect(() => addPluginToConfig(plainPath, "jobs")).toThrowError(/defineOrionConfig/);

    const indexPath = join(mutateRoot, "index.ts");
    writeFileSync(indexPath, 'export * from "./auth";\n', "utf8");
    expect(exportSchemaInIndex(indexPath, "todos")).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toContain('export * from "./todos";');
    expect(exportSchemaInIndex(indexPath, "todos")).toBe(false);
    expect(exportSchemaInIndex(indexPath, "./todos")).toBe(false);
  });
});

describe("formatPathsWithOxfmt", () => {
  it("is a graceful no-op without an oxfmt binary and formats when present", async () => {
    const { formatPathsWithOxfmt } = await import("../format");
    const emptyRoot = mkdtempSync(join(tmpdir(), "orion-fmt-"));
    try {
      expect(() => formatPathsWithOxfmt(emptyRoot, ["src/a.ts"])).not.toThrow();
      expect(() => formatPathsWithOxfmt(emptyRoot, [])).not.toThrow();
      // Monorepo template ships oxfmt — the spawn path must succeed silently.
      const { resolveTemplateRoot } = await import("../templates-loader");
      const templateRoot = resolveTemplateRoot();
      expect(existsSync(`${templateRoot}/node_modules/.bin/oxfmt`)).toBe(true);
      formatPathsWithOxfmt(templateRoot, ["orion.json"]);
    } finally {
      rmSync(emptyRoot, { force: true, recursive: true });
    }
  });
});
