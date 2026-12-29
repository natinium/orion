import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_CODES, OrionError, OrionRecipeSchema, type OrionRecipe } from "@orionstack/core";
import { discoverRecipes, loadCommunityRecipes, loadLocalRecipes } from "../loader";
import { evaluateAssertion } from "../verifier";

/** Silent runner for command assertions (unused by most verify tests). */
const noopRunner = () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" });

describe("verify assertions", () => {
  const root = mkdtempSync(join(tmpdir(), "orion-recipes-verify-"));
  mkdirSync(join(root, "built"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ dependencies: { alpha: "1.0.0" }, scripts: { build: "alpha build" } }, null, 2)}\n`,
  );
  writeFileSync(join(root, "built", "main.css"), ":root{--x:1}\n");

  it("json_path_equals resolves RFC 6901 pointers", async () => {
    const ok = await evaluateAssertion(
      root,
      {
        kind: "json_path_equals",
        path: "package.json",
        pointer: "/scripts/build",
        expected: "alpha build",
      },
      {},
      noopRunner,
    );
    expect(ok.ok).toBe(true);
    const missing = await evaluateAssertion(
      root,
      {
        kind: "json_path_equals",
        path: "package.json",
        pointer: "/scripts/missing",
        expected: "x",
      },
      {},
      noopRunner,
    );
    expect(missing.ok).toBe(false);
    const mismatch = await evaluateAssertion(
      root,
      {
        kind: "json_path_equals",
        path: "package.json",
        pointer: "/scripts/build",
        expected: "other",
      },
      {},
      noopRunner,
    );
    expect(mismatch.ok).toBe(false);
  });

  it("css_compiles_clean scans the provided glob", async () => {
    const ok = await evaluateAssertion(
      root,
      { kind: "css_compiles_clean", cssGlob: "built/**/*.css" },
      {},
      noopRunner,
    );
    expect(ok.ok).toBe(true);
    writeFileSync(join(root, "built", "raw.css"), "@theme { --y: 2; }\n");
    const dirty = await evaluateAssertion(
      root,
      { kind: "css_compiles_clean", cssGlob: "built/**/*.css" },
      {},
      noopRunner,
    );
    expect(dirty.ok).toBe(false);
    expect(dirty.detail).toContain("@theme");
    rmSync(join(root, "built", "raw.css"), { force: true });
  });

  it("css_compiles_clean fails loudly when the glob matches nothing", async () => {
    const outcome = await evaluateAssertion(
      root,
      { kind: "css_compiles_clean", cssGlob: "nowhere/**/*.css" },
      {},
      noopRunner,
    );
    expect(outcome.ok).toBe(false);
  });

  it("command_exit_0 reports non-zero exits with the output tail", async () => {
    const failing = await evaluateAssertion(
      root,
      { kind: "command_exit_0", command: "node", args: ["-e", "process.exit(2)"] },
      {},
      (_command, _args, _cwd) => {
        return { ok: false, exitCode: 2, stdout: "", stderr: "boom" };
      },
    );
    expect(failing.ok).toBe(false);
    expect(failing.detail).toContain("boom");
    expect(failing.detail).toContain("2");
  });

  it("file_exists supports anyOf candidates", async () => {
    const ok = await evaluateAssertion(
      root,
      { kind: "file_exists", anyOf: ["missing.md", "package.json"] },
      {},
      noopRunner,
    );
    expect(ok.ok).toBe(true);
    const bad = await evaluateAssertion(
      root,
      { kind: "file_exists", anyOf: ["missing.md", "also-missing.md"] },
      {},
      noopRunner,
    );
    expect(bad.ok).toBe(false);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
});

describe("recipe schema validation", () => {
  it("rejects malformed recipes with actionable issues", () => {
    const bad = OrionRecipeSchema.safeParse({
      id: "BAD ID",
      version: "1",
      category: "x",
      description: "y",
      capabilities: { exec: [], write: ["../escape"] },
      targets: [],
    });
    expect(bad.success).toBe(false);
    const good = OrionRecipeSchema.safeParse({
      id: "good-recipe",
      version: "1.0.0",
      category: "test",
      description: "d",
      capabilities: { exec: ["node"], write: ["src/**"] },
      targets: [
        {
          id: "t",
          detect: { kind: "hasFile", path: "package.json" },
          steps: [],
          verify: [{ kind: "file_exists", path: "package.json" }],
        },
      ],
    });
    expect(good.success).toBe(true);
  });

  it("rejects file_exists assertions with neither path nor anyOf", () => {
    const bad = OrionRecipeSchema.safeParse({
      id: "r",
      version: "1",
      category: "x",
      description: "y",
      capabilities: { exec: [], write: [] },
      targets: [
        {
          id: "t",
          detect: { kind: "hasFile", path: "a" },
          steps: [],
          verify: [{ kind: "file_exists" }],
        },
      ],
    });
    expect(bad.success).toBe(false);
  });
});

describe("recipe discovery", () => {
  it("loads local .orion/recipes JSON documents", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-loader-"));
    try {
      const localRecipe: OrionRecipe = {
        id: "local-recipe",
        version: "1.0.0",
        category: "test",
        description: "local",
        capabilities: { exec: [], write: ["out/**"] },
        targets: [
          {
            id: "default",
            detect: { kind: "hasFile", path: "package.json" },
            steps: [],
            verify: [],
          },
        ],
      };
      mkdirSync(join(root, ".orion", "recipes", "local-recipe"), { recursive: true });
      writeFileSync(
        join(root, ".orion", "recipes", "local-recipe", "recipe.json"),
        JSON.stringify(localRecipe),
      );
      const loaded = await loadLocalRecipes(root);
      expect(loaded.map((entry) => entry.recipe.id)).toEqual(["local-recipe"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("loads community node_modules packages declaring orionRecipe", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-community-"));
    try {
      const communityRecipe: OrionRecipe = {
        id: "community-recipe",
        version: "2.0.0",
        category: "test",
        description: "community",
        capabilities: { exec: [], write: [] },
        targets: [
          {
            id: "default",
            detect: { kind: "any", predicates: [{ kind: "hasFile", path: "package.json" }] },
            steps: [],
            verify: [],
          },
        ],
      };
      const pkgDir = join(root, "node_modules", "orion-recipe-demo");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: "orion-recipe-demo", orionRecipe: "./recipe.json" }),
      );
      writeFileSync(join(pkgDir, "recipe.json"), JSON.stringify(communityRecipe));
      const scopedDir = join(root, "node_modules", "@vendor", "orion-recipe-scoped");
      mkdirSync(scopedDir, { recursive: true });
      writeFileSync(
        join(scopedDir, "package.json"),
        JSON.stringify({ name: "@vendor/orion-recipe-scoped", orionRecipe: "./recipe.json" }),
      );
      writeFileSync(join(scopedDir, "recipe.json"), JSON.stringify(communityRecipe));
      const loaded = await loadCommunityRecipes(root);
      expect(loaded.map((entry) => entry.recipe.id).sort()).toEqual([
        "community-recipe",
        "community-recipe",
      ]);
      expect(loaded.every((entry) => entry.source === "community")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discoverRecipes merges sources with later-document wins per id", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-discover-"));
    try {
      writeFileSync(join(root, "package.json"), "{}\n");
      const builtinRecipe: OrionRecipe = {
        id: "shared-recipe",
        version: "1.0.0",
        category: "builtin",
        description: "builtin",
        capabilities: { exec: [], write: [] },
        targets: [
          {
            id: "default",
            detect: { kind: "hasFile", path: "package.json" },
            steps: [],
            verify: [],
          },
        ],
      };
      const builtinDir = join(root, "builtins");
      mkdirSync(join(builtinDir, "shared-recipe"), { recursive: true });
      writeFileSync(
        join(builtinDir, "shared-recipe", "recipe.json"),
        JSON.stringify(builtinRecipe),
      );
      const localOverride: OrionRecipe = {
        ...builtinRecipe,
        version: "9.9.9",
        category: "local",
      };
      mkdirSync(join(root, ".orion", "recipes", "shared-recipe"), { recursive: true });
      writeFileSync(
        join(root, ".orion", "recipes", "shared-recipe", "recipe.json"),
        JSON.stringify(localOverride),
      );
      const loaded = await discoverRecipes(root, builtinDir);
      const shared = loaded.find((entry) => entry.recipe.id === "shared-recipe");
      expect(shared?.recipe.version).toBe("9.9.9");
      expect(shared?.source).toBe("local");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects an invalid community recipe document instead of executing it", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-badcommunity-"));
    try {
      const pkgDir = join(root, "node_modules", "orion-recipe-broken");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: "orion-recipe-broken", orionRecipe: "./recipe.json" }),
      );
      writeFileSync(join(pkgDir, "recipe.json"), "{ not json");
      try {
        await loadCommunityRecipes(root);
        expect.unreachable("invalid community recipe must throw");
      } catch (error) {
        expect(error).toBeInstanceOf(OrionError);
        expect((error as OrionError).exitCode).toBe(EXIT_CODES.VALIDATION_OR_MISSING_FLAGS);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
