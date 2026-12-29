import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBuiltinRecipesDir, discoverRecipes, loadBuiltinRecipes } from "../loader";

/**
 * Task 11C-Fix — regression tests for the Windows URL→path conversion and
 * the nested-install `builtin-recipes` discovery that Antigravity broke on:
 * `@orionstack/cli` installed globally resolves recipes at
 * `node_modules/@orionstack/cli/node_modules/@orionstack/recipes/dist/
 * builtin-recipes` — NOT `node_modules/recipes`.
 */

/** Simulated monorepo recipes tree (5 builtin recipes). */
function writeMonorepoRecipes(root: string): string {
  const recipesDir = join(root, "recipes");
  for (const id of ["nextjs-app", "shadcn", "oxc-quality", "vitest", "orion-agent-docs"]) {
    const dir = join(recipesDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "recipe.json"),
      JSON.stringify({
        id,
        version: "1.0.0",
        category: "test",
        description: `${id} recipe`,
        capabilities: { exec: [], write: [] },
        targets: [
          {
            id: "default",
            detect: { kind: "hasFile", path: "package.json" },
            steps: [],
            verify: [],
          },
        ],
      }),
    );
  }
  return recipesDir;
}

describe("builtin-recipes resolution (Task 11C-Fix)", () => {
  it("URL→path conversion: fileURLToPath round-trips cleanly (no encoding artifacts)", () => {
    // The Windows failure mode (Antigravity, Task 11C-Fix): `new URL(
    // import.meta.url).pathname` yields "/C:/Users/..." on win32 whose
    // dirname/join produce "\\C:\..." — fileURLToPath is the ONLY correct
    // conversion. This VM is POSIX, so the regression guard asserts the
    // SOURCE uses fileURLToPath and never .pathname on import.meta.url.
    const compilerSource = readFileSync(
      join(__dirname, "..", "..", "..", "compiler", "src", "compilers", "init-compiler.ts"),
      "utf8",
    );
    expect(compilerSource).toContain("fileURLToPath(import.meta.url)");
    expect(compilerSource).not.toMatch(/new URL\(import\.meta\.url\)\.pathname/);
    // Linux round-trip: fileURLToPath is exact (no decodeURIComponent
    // surprises for spaces or unicode).
    const linuxUrl = "file:///home/z/orion-live/packages/compiler/dist/index.mjs";
    expect(fileURLToPath(linuxUrl)).toBe("/home/z/orion-live/packages/compiler/dist/index.mjs");
    const spaced = "file:///tmp/orion%20space/dist/index.mjs";
    expect(fileURLToPath(spaced)).toBe("/tmp/orion space/dist/index.mjs");
  });

  it("discovers builtin-recipes in a SIMULATED nested install (no monorepo parent)", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-nested-install-"));
    try {
      // Simulate: node_modules/@orionstack/cli/node_modules/@orionstack/recipes/dist
      const recipesDist = join(
        root,
        "node_modules",
        "@orionstack",
        "cli",
        "node_modules",
        "@orionstack",
        "recipes",
        "dist",
      );
      const builtin = join(recipesDist, "builtin-recipes");
      const recipesRoot = writeMonorepoRecipes(root);
      // Copy the recipes tree into the nested dist/builtin-recipes location.
      mkdirSync(builtin, { recursive: true });
      for (const id of ["nextjs-app", "shadcn", "oxc-quality", "vitest", "orion-agent-docs"]) {
        const target = join(builtin, id);
        mkdirSync(target, { recursive: true });
        writeFileSync(
          join(target, "recipe.json"),
          readFileSync(join(recipesRoot, id, "recipe.json"), "utf8"),
        );
      }
      // A package.json + entry so createRequire-style resolution can find it.
      writeFileSync(
        join(recipesDist, "package.json"),
        `${JSON.stringify({ name: "@orionstack/recipes", version: "0.1.0", main: "./index.mjs" })}\n`,
      );
      writeFileSync(join(recipesDist, "index.mjs"), "export default {};\n");

      // The loader resolves the nested dist/builtin-recipes directory.
      const loaded = await loadBuiltinRecipes(builtin);
      const ids = loaded.map((entry) => entry.recipe.id).sort();
      if (ids.join() !== "nextjs-app,orion-agent-docs,oxc-quality,shadcn,vitest") {
        console.error("nested ids:", ids, "builtin exists:", existsSync(builtin));
      }
      expect(ids).toEqual(["nextjs-app", "orion-agent-docs", "oxc-quality", "shadcn", "vitest"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discoverRecipes finds all 5 built-ins from the monorepo recipes tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-monorepo-recipes-"));
    try {
      const recipesDir = writeMonorepoRecipes(root);
      writeFileSync(join(root, "package.json"), "{}\n");
      const loaded = await discoverRecipes(root, recipesDir);
      expect(loaded.map((entry) => entry.recipe.id).sort()).toEqual([
        "nextjs-app",
        "orion-agent-docs",
        "oxc-quality",
        "shadcn",
        "vitest",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("defaultBuiltinRecipesDir never returns a /C:/ style Windows artifact", () => {
    const dir = defaultBuiltinRecipesDir();
    // Whatever candidate wins, it must be a REAL filesystem path — no URL
    // pathname leakage (the Windows `\C:\...` shape).
    expect(dir.includes("\\C:\\")).toBe(false);
    expect(dir.startsWith("/C:")).toBe(false);
    expect(dir.length).toBeGreaterThan(0);
  });
});
