import { describe, expect, it } from "vitest";
import { isBinaryScaffoldAsset } from "../templates-loader";

/**
 * Coverage edges for scaffold asset classification (Task 11A: the scaffold
 * comes entirely from official CLIs and the recipe chains — Orion ships
 * zero canvas files, so only the binary-asset classifier remains here).
 */

describe("scaffold asset classification", () => {
  it("classifies binary scaffold assets by extension", () => {
    expect(isBinaryScaffoldAsset("src/app/favicon.ico")).toBe(true);
    expect(isBinaryScaffoldAsset("public/fonts/Inter.woff2")).toBe(true);
    expect(isBinaryScaffoldAsset("src/app/page.tsx")).toBe(false);
    expect(isBinaryScaffoldAsset(".gitignore")).toBe(false);
    expect(isBinaryScaffoldAsset("src/app/globals.css")).toBe(false);
  });
});
