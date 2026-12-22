import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrionManifestSchema } from "@orionstack/core";
import {
  OrionFeatureCrudBlueprintSchema,
  OrionUiCardBlueprintSchema,
  OrionUiTableBlueprintSchema,
} from "@orionstack/core";
import { computeToolDescriptorHash } from "@orionstack/next";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileFeature } from "../compilers/feature-compiler";
import { compileUiCard, compileUiTable } from "../compilers/ui-compiler";
import { mergeCssTokens } from "../ast/css-vars";

/** Valid `feature.crud` blueprint for the invoices fixture. */
const INVOICES_BLUEPRINT = OrionFeatureCrudBlueprintSchema.parse({
  fields: [
    { name: "total", required: true, type: "integer" },
    { enumValues: ["draft", "paid", "void"], name: "status", required: true, type: "enum" },
    { name: "customer", required: true, type: "text" },
    { name: "paid", required: false, type: "boolean" },
    { name: "issuedAt", required: false, type: "timestamp" },
  ],
  kind: "feature.crud",
  name: "invoices",
  roles: ["user", "member"],
  tenantScoped: true,
  withForm: true,
  withMcp: true,
  withTable: true,
});

/**
 * Evaluates a generated descriptor-array TS literal WITHOUT eval: the
 * literal's nested values are JSON.stringify'd by the compiler, so quoting
 * the bare top-level keys yields valid JSON.
 */
function parseDescriptorArray(
  literal: string,
): { description: string; inputSchemaJson: unknown; name: string }[] {
  // Quote bare keys, then strip the generator's trailing commas so the
  // literal becomes strict JSON.
  const jsonified = literal
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
    .replace(/,([\s]*[}\]])/g, "$1");
  return JSON.parse(jsonified) as { description: string; inputSchemaJson: unknown; name: string }[];
}

describe("compileFeature", () => {
  let projectRoot = "";

  beforeAll(async () => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-feature-"));
    // sync requires a manifest: seed one (as `orion init` would have).
    const manifest = OrionManifestSchema.parse({
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: [],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: ["auth"],
      projectName: "feature-fixture",
      reproducibleCommand: "pnpm dlx @orionstack/cli@0.1.0 init feature-fixture",
      updatedAt: new Date().toISOString(),
      version: "1",
    });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(projectRoot, "orion.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("generates the full invoices vertical slice", async () => {
    const result = await compileFeature({ projectRoot, blueprint: INVOICES_BLUEPRINT });

    // Every generated file exists on disk after the flush.
    const expected = [
      "src/db/schema/invoices.ts",
      "src/features/invoices/schema.ts",
      "src/features/invoices/dal.ts",
      "src/features/invoices/api.ts",
      "src/features/invoices/queries.ts",
      "src/features/invoices/table.tsx",
      "src/features/invoices/form.tsx",
      "src/features/invoices/mcp.ts",
      "src/features/invoices/__tests__/dal.security.test.ts",
      "e2e/invoices.e2e.spec.ts",
      "src/app/(dashboard)/invoices/page.tsx",
    ];
    for (const relPath of expected) {
      expect(existsSync(join(projectRoot, relPath)), relPath).toBe(true);
    }
    expect(result.files).toContain("src/features/invoices/dal.ts");
    expect(result.flush.dryRun).toBe(false);
  });

  it("keeps the proven Task 03 runtime patterns in generated code", () => {
    const dal = readFileSync(join(projectRoot, "src/features/invoices/dal.ts"), "utf8");
    expect(dal.startsWith('import "server-only";')).toBe(true);
    expect(dal).toContain('code: "AUTH_FORBIDDEN"');
    expect(dal).toContain('"forbidden_or_not_found"');
    expect(dal).toContain("eq(invoices.userId, session.user.id)");

    const table = readFileSync(join(projectRoot, "src/features/invoices/table.tsx"), "utf8");
    expect(table.startsWith('"use client";')).toBe(true);
    expect(table).toContain("useLegacyTable");
    expect(table).toContain("LegacyColumnDef");

    const form = readFileSync(join(projectRoot, "src/features/invoices/form.tsx"), "utf8");
    expect(form.startsWith('"use client";')).toBe(true);
    expect(form).toContain("createInvoiceInputSchema");

    const queries = readFileSync(join(projectRoot, "src/features/invoices/queries.ts"), "utf8");
    expect(queries).toContain("RouterUtils<RouterClient<OrionRouter>>");

    const page = readFileSync(join(projectRoot, "src/app/(dashboard)/invoices/page.tsx"), "utf8");
    expect(page).toContain("getServerQueryClient");
    expect(page).toContain("OrionHydrate");
    expect(page).toContain('buildKey(["invoices", "list"]');

    const api = readFileSync(join(projectRoot, "src/features/invoices/api.ts"), "utf8");
    expect(api).toContain("AUTH_UNAUTHORIZED");
    expect(api).toContain("errors.AUTH_INFRA_ERROR");
  });

  it("emits MCP descriptors as lockfile-stable literals and syncs the lockfile", async () => {
    const mcpSource = readFileSync(join(projectRoot, "src/features/invoices/mcp.ts"), "utf8");
    expect(mcpSource).toContain('"name": "list_invoices"');
    expect(mcpSource).toContain('"name": "create_invoice"');
    expect(mcpSource).toContain('"name": "toggle_invoice"');
    expect(mcpSource).not.toContain("z.toJSONSchema"); // compile-time literals only

    // Descriptor digests computed from the literals match @orionstack/next.
    const registrySource = readFileSync(
      join(projectRoot, ".orion/generated/mcp-registry.ts"),
      "utf8",
    );
    expect(registrySource).toContain("list_invoices");
    expect(registrySource).toContain("toggle_invoice");

    const lock = JSON.parse(
      readFileSync(join(projectRoot, ".orion/mcp-lock.json"), "utf8"),
    ) as Record<string, string>;
    expect(Object.keys(lock).sort()).toEqual(["create_invoice", "list_invoices", "toggle_invoice"]);

    // verifyMcpLockfile passes against the generated registry descriptors.
    // The registry module pulls feature modules (dal → `server-only` → db),
    // so the test evaluates ONLY the generated descriptor array literal —
    // the exact runtime shape the route module imports.
    const { verifyMcpLockfile } = await import("@orionstack/next");
    const arrayMatch = /export const mcpToolDescriptors = (\[[\s\S]*?\]) as const satisfies/.exec(
      registrySource,
    );
    expect(arrayMatch).not.toBeNull();
    const descriptors = parseDescriptorArray(arrayMatch?.[1] ?? "[]");
    // Aggregator wiring: `orion sync` emits the per-feature register calls.
    expect(registrySource).toContain(
      'import { registerInvoicesTools } from "../../src/features/invoices/mcp";',
    );
    expect(registrySource).toContain("export function registerGeneratedMcpTools(");
    expect(registrySource).toContain("  registerInvoicesTools(server, session);");
    expect(descriptors.map((descriptor) => descriptor.name).sort()).toEqual([
      "create_invoice",
      "list_invoices",
      "toggle_invoice",
    ]);
    expect(() => verifyMcpLockfile(descriptors, lock)).not.toThrow();
    // Sanity: the lock digests come from the SAME canonical-JSON SHA-256.
    const createDescriptor = descriptors.find(
      (descriptor) => descriptor.name === "create_invoice",
    )!;
    expect(lock["create_invoice"]).toBe(computeToolDescriptorHash(createDescriptor));
  });

  it("registers the feature through generated registries without touching user routers", async () => {
    const routers = readFileSync(join(projectRoot, ".orion/generated/rpc-routers.ts"), "utf8");
    expect(routers).toContain("export const generatedFeatureRouters = {");
    expect(routers).toContain('import * as invoicesApi from "@/features/invoices/api";');
    expect(routers).toContain(
      '"invoices": { create: invoicesApi.createInvoice, delete: invoicesApi.deleteInvoice, list: invoicesApi.listInvoices, toggle: invoicesApi.toggleInvoice },',
    );

    const schemaRegistry = readFileSync(
      join(projectRoot, ".orion/generated/schema-registry.ts"),
      "utf8",
    );
    expect(schemaRegistry).toContain('export * from "@/db/schema/invoices";');

    const manifest = JSON.parse(readFileSync(join(projectRoot, "orion.json"), "utf8")) as {
      features: string[];
    };
    expect(manifest.features).toEqual(["invoices"]);
  });

  it("rejects invalid blueprints with CONFIG_INVALID", async () => {
    await expect(
      compileFeature({
        projectRoot,
        blueprint: OrionFeatureCrudBlueprintSchema.parse({
          fields: [{ name: "title", required: true, type: "text" }],
          kind: "feature.crud",
          name: "Not A Slug",
          roles: ["user"],
          tenantScoped: true,
          withForm: false,
          withMcp: false,
          withTable: false,
        }),
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("produces a self-contained security suite with feature DDL", () => {
    const security = readFileSync(
      join(projectRoot, "src/features/invoices/__tests__/dal.security.test.ts"),
      "utf8",
    );
    expect(security).toContain('CREATE TABLE IF NOT EXISTS "invoices"');
    expect(security).toContain("invariant 2 — cross-tenant IDOR");
    expect(security).toContain("AUTH_FORBIDDEN");
  });
});

describe("compileUiTable + compileUiCard", () => {
  let projectRoot = "";

  beforeAll(async () => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-ui-"));
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(projectRoot, "src/app"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/app/globals.css"),
      '@import "tailwindcss";\n\n:root {\n  color-scheme: light;\n}\n',
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("compiles a table surface with csv export and bulk selection", async () => {
    const result = await compileUiTable({
      // globals.css is user-owned: token merges surface as conflicts unless
      // the operator opts in (same semantics as shadcn-grade tools).
      overwrite: true,
      projectRoot,
      blueprint: OrionUiTableBlueprintSchema.parse({
        bulkActions: true,
        columns: [
          { key: "total", label: "Total", renderer: "mono" },
          { key: "status", label: "Status", renderer: "badge" },
        ],
        csvExport: true,
        kind: "ui.table",
        name: "invoices-table",
        preset: "admin-bulk-crud",
        rowActions: ["view", "delete"],
        serverPagination: true,
      }),
    });

    const table = readFileSync(
      join(projectRoot, "src/components/invoices-table/table.tsx"),
      "utf8",
    );
    expect(table.startsWith('"use client";')).toBe(true);
    expect(table).toContain("exportCsv");
    expect(table).toContain("toggleSelected");
    expect(table).toContain("useLegacyTable");
    expect(existsSync(join(projectRoot, "src/components/invoices-table/types.ts"))).toBe(true);
    expect(result.files).toContain("src/components/invoices-table/table.tsx");

    // PostCSS token merge landed in globals.css via @theme.
    const globalsCss = readFileSync(join(projectRoot, "src/app/globals.css"), "utf8");
    expect(globalsCss).toContain("@theme");
    expect(globalsCss).toContain("--radius-table");
    expect(globalsCss).toContain("color-scheme: light"); // existing tokens preserved
  });

  it("compiles a card surface with gradient tokens in :root and .dark", async () => {
    const result = await compileUiCard({
      overwrite: true,
      projectRoot,
      blueprint: OrionUiCardBlueprintSchema.parse({
        actions: ["bookmark", "share"],
        font: "geist",
        gradient: "warm-glass",
        kind: "ui.card",
        mediaAspect: "16:9",
        name: "release-card",
        preset: "apple-editorial",
        radius: "xl",
      }),
    });

    const card = readFileSync(join(projectRoot, "src/components/release-card/card.tsx"), "utf8");
    expect(card.startsWith('"use client";')).toBe(true);
    expect(card).toContain("apple-editorial");
    expect(card).toContain("aspect-video");

    const globalsCss = readFileSync(join(projectRoot, "src/app/globals.css"), "utf8");
    expect(globalsCss).toContain("--radius-release-card: 1rem");
    expect(globalsCss).toContain("--card-release-card-accent");
    expect(globalsCss).toContain(".dark");
    expect(globalsCss).toContain("color-scheme: light");
    expect(result.tokens).toContain("--radius-release-card");
    expect(result.flush.written).toContain("src/components/release-card/card.tsx");
  });

  it("rejects non-kebab names with CONFIG_INVALID", async () => {
    await expect(
      compileUiTable({
        projectRoot,
        blueprint: OrionUiTableBlueprintSchema.parse({
          bulkActions: false,
          columns: [{ key: "a", label: "A" }],
          csvExport: false,
          kind: "ui.table",
          name: "Bad Name",
          preset: "compact-list",
          rowActions: [],
          serverPagination: false,
        }),
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      compileUiCard({
        projectRoot,
        blueprint: OrionUiCardBlueprintSchema.parse({
          actions: [],
          font: "geist",
          gradient: "none",
          kind: "ui.card",
          mediaAspect: "none",
          name: "Bad Name",
          preset: "vercel-mono",
          radius: "md",
        }),
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});

describe("mergeCssTokens (direct)", () => {
  it("upserts declarations without deleting existing developer tokens", () => {
    const merged = mergeCssTokens(
      ":root {\n  --keep-me: 1px;\n}\n\n.dark {\n  --existing: red;\n}\n",
      {
        dark: { "--existing": "blue", "--new-dark": "#123456" },
        root: { "--keep-me": "2px", "--added": "#abcdef" },
        theme: { "--radius-demo": "0.75rem" },
      },
    );
    expect(merged).toContain("--keep-me: 2px");
    expect(merged).toContain("--added: #abcdef");
    expect(merged).toContain("--existing: blue");
    expect(merged).toContain("--new-dark: #123456");
    expect(merged).toContain("@theme {\n  --radius-demo: 0.75rem;\n}");
    // Nothing lost.
    expect(merged).toContain(":root");
    expect(merged).toContain(".dark");
  });
});
