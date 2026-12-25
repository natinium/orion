import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBinaryScaffoldAsset, resolveOverlayRoot } from "../templates-loader";

/**
 * Coverage edges for the overlay resolution chain (Task 10D STEP 1: the
 * scaffold base comes from the official create-next-app CLI; Orion ships
 * only the overlay).
 */

describe("resolveOverlayDir chain", () => {
  it("prefers ORION_OVERLAY_DIR over the monorepo layout", () => {
    // Point the env override at a copied overlay WITH the components.json marker.
    const custom = mkdtempSync(join(tmpdir(), "orion-comp-overlay-"));
    try {
      writeFileSync(join(custom, "components.json"), "{}", "utf8");
      process.env.ORION_OVERLAY_DIR = custom;
      const resolved = resolveOverlayRoot();
      expect(resolved).toBe(custom);
    } finally {
      delete process.env.ORION_OVERLAY_DIR;
      rmSync(custom, { force: true, recursive: true });
    }
  });

  it("falls back to the monorepo packages/compiler/overlays directory", () => {
    delete process.env.ORION_OVERLAY_DIR;
    const resolved = resolveOverlayRoot();
    expect(resolved).toBeDefined();
    expect(existsSync(join(resolved, "components.json"))).toBe(true);
    expect(existsSync(join(resolved, "src", "app", "page.tsx"))).toBe(true);
    expect(existsSync(join(resolved, "AGENTS-orion.md"))).toBe(true);
  });

  it("classifies binary scaffold assets by extension", () => {
    expect(isBinaryScaffoldAsset("src/app/favicon.ico")).toBe(true);
    expect(isBinaryScaffoldAsset("public/fonts/Inter.woff2")).toBe(true);
    expect(isBinaryScaffoldAsset("src/app/page.tsx")).toBe(false);
    expect(isBinaryScaffoldAsset(".gitignore")).toBe(false);
    expect(isBinaryScaffoldAsset("src/app/globals.css")).toBe(false);
  });
});
