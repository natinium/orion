import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergeCssTokens } from "../ast/css-vars";
import { addPluginToConfig, exportSchemaInIndex } from "../ast/config-mutator";
import { validateCompatibility } from "../compatibility";
import { compileFeature } from "../compilers/feature-compiler";
import { compileUiCard, compileUiTable } from "../compilers/ui-compiler";
import { isContentSame } from "../guardrails/compare";
import { flushVfsWithGuardrails } from "../guardrails/flush";
import { camel, isValidSlug, pluralize, pascal, singularize, snake } from "../internal/names";
import { createVfs, walkRealDirectory } from "../vfs";
import {
  OrionFeatureCrudBlueprintSchema,
  OrionUiCardBlueprintSchema,
  OrionUiTableBlueprintSchema,
} from "@orionstack/core";
import { runSync } from "../sync";

/**
 * Branch-coverage edges for the compiler: every conditional the main suites
 * only hit on one side gets exercised here.
 */

describe("naming helpers (all branches)", () => {
  it("transforms slugs through every helper", () => {
    expect(pascal("next-web")).toBe("NextWeb");
    expect(pascal("single")).toBe("Single");
    expect(camel("next-web")).toBe("nextWeb");
    expect(camel("Single")).toBe("single");
    expect(snake("order-items")).toBe("order_items");
    expect(snake("plain")).toBe("plain");
    expect(pluralize("todo")).toBe("todos");
    expect(pluralize("todos")).toBe("todos");
    expect(singularize("todos")).toBe("todo");
    expect(singularize("invoice")).toBe("invoice");
    expect(singularize("s")).toBe("s");
    expect(isValidSlug("valid-slug")).toBe(true);
    expect(isValidSlug("Invalid")).toBe(false);
    expect(isValidSlug("1bad")).toBe(false);
  });
});

describe("vfs edges", () => {
  it("walkRealDirectory skips missing dirs and oversized files", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-walk-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "small.ts"), "export {};\n", "utf8");
      // 5 MB oversized file is skipped.
      const bigBuffer = Buffer.alloc(5 * 1024 * 1024, "x");
      writeFileSync(join(root, "src", "big.bin"), bigBuffer);
      const files = walkRealDirectory(join(root, "src"));
      expect(files.some((file) => file.endsWith("small.ts"))).toBe(true);
      expect(files.some((file) => file.endsWith("big.bin"))).toBe(false);
      expect(walkRealDirectory(join(root, "missing"))).toEqual([]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("vfs exists/read/write round-trip and volume snapshot", () => {
    const vfs = createVfs();
    expect(vfs.exists("src/a.ts")).toBe(false);
    vfs.writeFile("src/a.ts", "const a = 1;\n");
    expect(vfs.exists("src/a.ts")).toBe(true);
    expect(vfs.readFile("src/a.ts")).toBe("const a = 1;\n");
    expect(vfs.listFiles()).toEqual(["src/a.ts"]);
    expect(vfs.toJson()).toEqual({ "src/a.ts": "const a = 1;\n" });
    // Windows-style separators normalize.
    vfs.writeFile("src\\b\\c.ts", "ok\n");
    expect(vfs.exists("src/b/c.ts")).toBe(true);
    expect(vfs.exists("./src/a.ts")).toBe(true);
  });

  it("flush throws CONFIG_INVALID for an empty project root", async () => {
    const vfs = createVfs();
    vfs.writeFile("x.ts", "x\n");
    await expect(
      flushVfsWithGuardrails({ projectRoot: "  ", vfs, isTTY: false }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("machine-owned files are previewed (not written) under dry-run", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-machine-"));
    try {
      mkdirSync(join(root, ".orion/generated"), { recursive: true });
      writeFileSync(join(root, ".orion/generated/x.ts"), "old\n", "utf8");
      const vfs = createVfs();
      vfs.writeFile(".orion/generated/x.ts", "new\n");
      const result = await flushVfsWithGuardrails({ dryRun: true, projectRoot: root, vfs });
      expect(result.updated).toEqual([".orion/generated/x.ts"]);
      expect(readFileSync(join(root, ".orion/generated/x.ts"), "utf8")).toBe("old\n");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("compatibility edges", () => {
  it("skips framework validation when framework is absent", () => {
    const report = validateCompatibility({ db: "libsql", deploy: "docker" });
    expect(report.warnings).toEqual([]);
  });

  it("reports zero plugins without warnings", () => {
    const report = validateCompatibility({
      db: "libsql",
      deploy: "vercel",
      plugins: [],
      dependencies: {},
      devDependencies: {},
    });
    expect(report.warnings).toEqual([]);
  });
});

describe("compare edges (extension stripping)", () => {
  it("normalizes extension-bearing relative imports", () => {
    expect(
      isContentSame("import { a } from '@/lib/a';\n", "import { a } from '../lib/a.ts';\n", {
        filePath: "src/components/f.tsx",
        srcDir: "src",
      }),
    ).toBe(true);
    // Relative imports INSIDE src normalize (both resolve to src/lib/x).
    expect(
      isContentSame("import { x } from '@/lib/x';\n", "import { x } from '../../lib/x';\n", {
        filePath: "src/app/(dashboard)/f.tsx",
        srcDir: "src",
      }),
    ).toBe(true);
    // Relative imports OUTSIDE src keep their spelling (no normalization).
    expect(
      isContentSame("import { y } from '@/lib/y';\n", "import { y } from '../../lib/y';\n", {
        filePath: "src/app/f.tsx",
        srcDir: "src",
      }),
    ).toBe(false);
  });
});

describe("config-mutator error edges", () => {
  it("throws when the file is unreadable or plugins are not an array", () => {
    expect(() => addPluginToConfig(join(tmpdir(), "nope.config.ts"), "jobs")).toThrowError(
      /Could not read/,
    );
    const root = mkdtempSync(join(tmpdir(), "orion-mutator-edge-"));
    try {
      const badPath = join(root, "bad.config.ts");
      writeFileSync(
        badPath,
        [
          'import { defineOrionConfig } from "@orionstack/core";',
          "export default defineOrionConfig({",
          '  app: { name: "B", slug: "b" },',
          '  db: "libsql",',
          '  deploy: "vercel",',
          '  framework: "next",',
          "  plugins: { not: 'array' },",
          "});",
          "",
        ].join("\n"),
        "utf8",
      );
      expect(() => addPluginToConfig(badPath, "jobs")).toThrowError(/not an array literal/);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("leaves index files untouched when the export already exists", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-index-edge-"));
    try {
      const indexPath = join(root, "index.ts");
      writeFileSync(indexPath, 'export * from "./todos";\n', "utf8");
      expect(exportSchemaInIndex(indexPath, "todos")).toBe(false);
      expect(() => exportSchemaInIndex(join(root, "missing.ts"), "todos")).toThrowError(
        /Could not read/,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("css-vars edges", () => {
  it("creates :root and .dark blocks when missing", () => {
    const merged = mergeCssTokens('@import "tailwindcss";\n', {
      dark: { "--dark-only": "#111111" },
      root: { "--root-only": "#eeeeee" },
    });
    expect(merged).toContain("--root-only: #eeeeee");
    expect(merged).toContain("--dark-only: #111111");
    expect(merged).toContain(":root");
    expect(merged).toContain(".dark");
  });

  it("merges into an existing @theme block without duplicating it", () => {
    const merged = mergeCssTokens("@theme {\n  --radius-old: 0.5rem;\n}\n", {
      theme: { "--radius-old": "0.75rem", "--radius-new": "1rem" },
    });
    expect(merged.match(/@theme/g)).toHaveLength(1);
    expect(merged).toContain("--radius-old: 0.75rem");
    expect(merged).toContain("--radius-new: 1rem");
  });

  it("normalizes selector matching through selector-parser", () => {
    const merged = mergeCssTokens(":root , html {\n  --a: 1;\n}\n", {
      root: { "--a": "2" },
    });
    expect(merged).toContain("--a: 2");
    expect(merged.match(/:root/g)).toHaveLength(1);
  });
});

describe("template resolution edges", () => {
  it("honors ORION_TEMPLATE_DIR and reports bundled fallbacks", async () => {
    const templatesLoader = await import("../templates-loader");
    expect(templatesLoader.TEMPLATE_COPY_EXCLUDES).toContain("node_modules");
    // Environment-independent: the workspace root carries the manifest and
    // the template/next packages (CI checkouts are not named `orion-live`).
    const workspaceRoot = templatesLoader.resolveWorkspaceRoot();
    expect(workspaceRoot).not.toBeNull();
    expect(existsSync(`${workspaceRoot}/pnpm-workspace.yaml`)).toBe(true);
    expect(existsSync(`${workspaceRoot}/templates/next-web/package.json`)).toBe(true);
    expect(existsSync(`${workspaceRoot}/packages/next/src`)).toBe(true);
    const custom = mkdtempSync(join(tmpdir(), "orion-custom-template-"));
    try {
      writeFileSync(join(custom, "package.json"), "{}\n", "utf8");
      process.env.ORION_TEMPLATE_DIR = custom;
      expect(templatesLoader.resolveTemplateRoot()).toBe(custom);
      delete process.env.ORION_TEMPLATE_DIR;
    } finally {
      delete process.env.ORION_TEMPLATE_DIR;
      rmSync(custom, { force: true, recursive: true });
    }
  });
});

describe("format oxfmt edge", () => {
  it("is a no-op for an empty path list", async () => {
    const { formatPathsWithOxfmt } = await import("../format");
    expect(() => formatPathsWithOxfmt(tmpdir(), [])).not.toThrow();
  });
});

describe("ui compiler alternate branches", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-ui-edge-"));
    mkdirSync(join(projectRoot, "src/app"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/app/globals.css"),
      '@import "tailwindcss";\n\n@theme {\n  --radius-kept: 0.5rem;\n}\n\n:root {\n  color-scheme: light;\n}\n',
      "utf8",
    );
  });

  it("compiles a minimal table (no csv, no bulk) and a minimal card", async () => {
    const table = await compileUiTable({
      overwrite: true,
      projectRoot,
      blueprint: OrionUiTableBlueprintSchema.parse({
        bulkActions: false,
        columns: [{ key: "name", label: "Name" }],
        csvExport: false,
        kind: "ui.table",
        name: "minimal-table",
        preset: "compact-list",
        rowActions: [],
        serverPagination: false,
      }),
    });
    const tableSource = readFileSync(
      join(projectRoot, "src/components/minimal-table/table.tsx"),
      "utf8",
    );
    expect(tableSource).not.toContain("exportCsv");
    expect(tableSource).not.toContain("toggleSelected");
    expect(tableSource).toContain("No minimal-table rows yet.");
    expect(table.flush.written).toContain("src/components/minimal-table/table.tsx");

    const card = await compileUiCard({
      overwrite: true,
      projectRoot,
      blueprint: OrionUiCardBlueprintSchema.parse({
        actions: [],
        font: "mono",
        gradient: "cool-glass",
        kind: "ui.card",
        mediaAspect: "1:1",
        name: "minimal-card",
        preset: "linear-dark",
        radius: "2xl",
      }),
    });
    const cardSource = readFileSync(
      join(projectRoot, "src/components/minimal-card/card.tsx"),
      "utf8",
    );
    expect(cardSource).toContain("aspect-square");
    expect(cardSource).not.toContain("Bookmark");
    const globalsCss = readFileSync(join(projectRoot, "src/app/globals.css"), "utf8");
    expect(globalsCss).toContain("--radius-kept: 0.5rem");
    expect(globalsCss).toContain("--radius-minimal-card: 1.25rem");
    expect(globalsCss).toContain("--card-minimal-card-accent");
    expect(card.files).toContain("src/components/minimal-card/card.tsx");

    // Warm-glass dark tokens + 4:3 aspect via the other branch.
    await compileUiCard({
      overwrite: true,
      projectRoot,
      blueprint: OrionUiCardBlueprintSchema.parse({
        actions: ["edit", "read-more"],
        font: "inter-tight",
        gradient: "warm-glass",
        kind: "ui.card",
        mediaAspect: "4:3",
        name: "warm-card",
        preset: "vercel-mono",
        radius: "lg",
      }),
    });
    const warmSource = readFileSync(join(projectRoot, "src/components/warm-card/card.tsx"), "utf8");
    expect(warmSource).toContain("aspect-[4/3]");
    expect(warmSource).toContain("Read more");
    expect(table.flush.merged).toEqual([]);
  });

  it("escapes quotes in generated labels", async () => {
    await compileUiTable({
      overwrite: true,
      projectRoot,
      blueprint: OrionUiTableBlueprintSchema.parse({
        bulkActions: false,
        columns: [{ key: "quote", label: 'The "Total" column' }],
        csvExport: false,
        kind: "ui.table",
        name: "quote-table",
        preset: "vercel-mono",
        rowActions: [],
        serverPagination: false,
      }),
    });
    const source = readFileSync(join(projectRoot, "src/components/quote-table/table.tsx"), "utf8");
    expect(source).toContain("The &quot;Total&quot; column");
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });
});

describe("feature compiler alternate branches", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-feature-edge-"));
    const manifest = {
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: [],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: ["auth"],
      projectName: "feature-edge",
      reproducibleCommand: "x",
      updatedAt: new Date().toISOString(),
      version: "1",
    };
    writeFileSync(
      join(projectRoot, "orion.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("skips table/form/mcp layers when the blueprint disables them", async () => {
    const result = await compileFeature({
      projectRoot,
      blueprint: OrionFeatureCrudBlueprintSchema.parse({
        fields: [{ name: "title", required: true, type: "text" }],
        kind: "feature.crud",
        name: "notes",
        roles: ["user"],
        tenantScoped: false,
        withForm: false,
        withMcp: false,
        withTable: false,
      }),
    });
    expect(existsSync(join(projectRoot, "src/features/notes/table.tsx"))).toBe(false);
    expect(existsSync(join(projectRoot, "src/features/notes/form.tsx"))).toBe(false);
    expect(existsSync(join(projectRoot, "src/features/notes/mcp.ts"))).toBe(false);
    expect(existsSync(join(projectRoot, "src/features/notes/dal.ts"))).toBe(true);
    // tenantScoped=false: no userId column, index on createdAt.
    const drizzle = readFileSync(join(projectRoot, "src/db/schema/notes.ts"), "utf8");
    expect(drizzle).not.toContain("user_id");
    expect(drizzle).toContain('index("notes_created_at_idx").on(table.createdAt)');
    const dal = readFileSync(join(projectRoot, "src/features/notes/dal.ts"), "utf8");
    expect(dal).toContain("const conditions: SQL[] = [];");
    expect(dal).toContain("and(...conditions)");
    expect(dal).not.toContain("eq(notes.userId");
    // sync tracks MCP-able features — notes has no mcp.ts (withMcp: false).
    expect(result.sync.features).toEqual([]);
  });

  it("compiles an mcp feature without a boolean field (no toggle tool)", async () => {
    const result = await compileFeature({
      projectRoot,
      blueprint: OrionFeatureCrudBlueprintSchema.parse({
        fields: [
          { name: "quantity", required: true, type: "integer" },
          { enumValues: ["low", "high"], name: "priority", required: true, type: "enum" },
        ],
        kind: "feature.crud",
        name: "alerts",
        roles: ["user"],
        tenantScoped: true,
        withForm: true,
        withMcp: true,
        withTable: true,
      }),
    });
    const mcp = readFileSync(join(projectRoot, "src/features/alerts/mcp.ts"), "utf8");
    expect(mcp).toContain('"name": "list_alerts"');
    expect(mcp).toContain('"name": "create_alert"');
    expect(mcp).not.toContain("toggle_alert");
    const api = readFileSync(join(projectRoot, "src/features/alerts/api.ts"), "utf8");
    expect(api).not.toContain("export const toggleAlert");
    // Enum field drives the list filter; no text field → integer becomes the sample.
    const security = readFileSync(
      join(projectRoot, "src/features/alerts/__tests__/dal.security.test.ts"),
      "utf8",
    );
    expect(security).toContain("{ quantity: ");
    expect(result.sync.tools).toContain("list_alerts");
  });
});

describe("sync extra branches", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-sync-edge-"));
    const manifest = {
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: [],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: [],
      preset: "a0",
      projectName: "sync-edge",
      reproducibleCommand: "x",
      updatedAt: new Date().toISOString(),
      version: "1",
    };
    writeFileSync(
      join(projectRoot, "orion.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    // Feature with mcp.ts but NO api.ts and NO drizzle schema (registry gaps).
    mkdirSync(join(projectRoot, "src/features/bare"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/features/bare/mcp.ts"),
      [
        'import type { OrionToolDescriptor } from "@orionstack/next";',
        "export const bareToolDescriptors = [",
        "  { name: 'bare_tool', description: 'A bare tool.', inputSchemaJson: { type: 'object' } },",
        "] as const satisfies readonly OrionToolDescriptor[];",
        "",
      ].join("\n"),
      "utf8",
    );
    // Catalog present → catalog-registry regenerated.
    mkdirSync(join(projectRoot, "src/lib/ai"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/lib/ai/catalog.ts"),
      [
        'import { defineCatalog, defineSchema } from "@json-render/core";',
        "const schema = defineSchema((s) => ({",
        "  catalog: s.object({ components: s.map({ description: s.string(), id: s.string() }) }),",
        "  spec: s.object({ component: s.string(), props: s.record(s.any()) }),",
        "}));",
        "export const aiCatalog = defineCatalog(schema, {",
        "  components: {",
        '    MetricCard: { description: "Metric card.", id: "MetricCard" },',
        "  },",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("handles bare features and catalog parsing", async () => {
    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.features).toEqual(["bare"]);
    const routers = readFileSync(join(projectRoot, ".orion/generated/rpc-routers.ts"), "utf8");
    // No api.ts → empty verb map (raw entry, no exports).
    expect(routers).toContain('"bare": {  },');
    const catalog = readFileSync(join(projectRoot, ".orion/generated/catalog-registry.ts"), "utf8");
    expect(catalog).toContain('"MetricCard": { id: "MetricCard", description: "Metric card." }');
    expect(result.flush.written).toContain(".orion/generated/catalog-registry.ts");
  });

  it("throws MANIFEST_CORRUPT for a feature whose descriptors cannot be extracted", async () => {
    mkdirSync(join(projectRoot, "src/features/broken"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/features/broken/mcp.ts"),
      'import { missing } from "totally-unresolvable-package";\nvoid missing;\n',
      "utf8",
    );
    await expect(runSync({ projectRoot, isTTY: false })).rejects.toMatchObject({
      code: "MANIFEST_CORRUPT",
    });
    rmSync(join(projectRoot, "src/features/broken"), { force: true, recursive: true });
  });

  it("ignores malformed catalogs and non-ts schema files", async () => {
    mkdirSync(join(projectRoot, "src/db/schema"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/lib/ai/catalog.ts"),
      "export const broken = defineCatalog();\n",
      "utf8",
    );
    writeFileSync(join(projectRoot, "src/db/schema/notes.txt"), "not typescript\n", "utf8");
    const result = await runSync({ projectRoot, isTTY: false });
    expect(result.features).toEqual(["bare"]);
    // Malformed catalog → no catalog-registry write in this run.
    expect(result.flush.written).not.toContain(".orion/generated/catalog-registry.ts");
    rmSync(join(projectRoot, "src/db/schema/notes.txt"));
  });
});
