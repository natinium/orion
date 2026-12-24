import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveTemplateRoot } from "../templates-loader";

/**
 * Coverage edges for the template resolution chain (v3: `templates/base`,
 * no v2 config/sync extractors anymore).
 */

describe("resolveTemplateDir chain", () => {
  it("prefers ORION_TEMPLATE_DIR over the monorepo layout", () => {
    // Point the env override at a copied template WITH the package.json marker.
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

  it("falls back to the monorepo templates/base canvas", () => {
    delete process.env.ORION_TEMPLATE_DIR;
    const resolved = resolveTemplateRoot();
    expect(resolved).toBeDefined();
    expect(existsSync(join(resolved, "components.json"))).toBe(true);
    expect(existsSync(join(resolved, "src", "app", "page.tsx"))).toBe(true);
  });
});
