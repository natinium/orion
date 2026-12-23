import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractFeatureToolDescriptors, loadOrionConfig, resolveConfigPath } from "../index";
import { resolveTemplateRoot } from "../templates-loader";

/**
 * Coverage edges for the sync extractor, config loader, and template
 * resolution chains added/extended during Task 06.
 */

describe("extractFeatureToolDescriptors", () => {
  it("returns an empty list when src/features is absent", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-comp-extract-"));
    try {
      const result = await extractFeatureToolDescriptors(root);
      expect(result).toEqual([]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("extracts descriptors for every feature directory (sorted)", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-comp-extract2-"));
    try {
      const { mkdirSync } = await import("node:fs");
      for (const feature of ["alpha", "beta"]) {
        const dir = join(root, "src", "features", feature);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "mcp.ts"),
          [
            'import { z } from "zod";',
            'import { type OrionToolDescriptor } from "@orionstack/next";',
            `const json = z.toJSONSchema(z.object({ id: z.string() }), { io: "input" });`,
            `export const ${feature}ToolDescriptors = [`,
            "  { description: 'demo', inputSchemaJson: json, name: '" + feature + "_tool' },",
            "] as const satisfies readonly OrionToolDescriptor[];",
          ].join("\n"),
          "utf8",
        );
      }
      const result = await extractFeatureToolDescriptors(root);
      expect(result.map((entry) => entry.feature)).toEqual(["alpha", "beta"]);
      expect(result[0]?.descriptors[0]?.name).toBe("alpha_tool");
      expect(result[1]?.descriptors[0]?.name).toBe("beta_tool");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("resolveTemplateDir chain", () => {
  it("prefers ORION_TEMPLATE_DIR over the monorepo layout", () => {
    // Point the env override at a copied template WITH the orion.json marker.
    const custom = mkdtempSync(join(tmpdir(), "orion-comp-tpl-"));
    try {
      writeFileSync(join(custom, "package.json"), "{}", "utf8");
      process.env.ORION_TEMPLATE_DIR = custom;
      const resolved = resolveTemplateRoot();
      expect(resolved).toBe(custom);
    } finally {
      delete process.env.ORION_TEMPLATE_DIR;
      rmSync(custom, { force: true, recursive: true });
    }
  });

  it("falls back to the monorepo templates/next-web then the bundled dist copy", () => {
    delete process.env.ORION_TEMPLATE_DIR;
    const resolved = resolveTemplateRoot();
    expect(resolved).toBeDefined();
    expect(existsSync(join(resolved, "orion.json"))).toBe(true);
  });
});

describe("loadOrionConfig edges", () => {
  it("rejects a missing config file with CONFIG_INVALID", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-comp-cfg-"));
    try {
      await expect(loadOrionConfig(root)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("resolves an existing orion.config.ts path", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-comp-cfg2-"));
    try {
      writeFileSync(
        join(root, "orion.config.ts"),
        [
          'import { defineOrionConfig } from "@orionstack/core";',
          "export default defineOrionConfig({",
          '  app: { name: "Edge App", slug: "edge-app" },',
          '  db: "libsql",',
          '  deploy: "vercel",',
          '  framework: "next",',
          '  preset: "a0",',
          "  plugins: [],",
          "});",
        ].join("\n"),
        "utf8",
      );
      const path = resolveConfigPath(root);
      expect(path.endsWith("orion.config.ts")).toBe(true);
      const loaded = await loadOrionConfig(root);
      expect(loaded.config.app.slug).toBe("edge-app");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
