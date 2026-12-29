import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_CODES, OrionError, type OrionRecipe } from "@orionstack/core";
import { orderRecipes } from "../dag";
import { matchRecipeTarget } from "../matcher";
import { evaluatePredicate } from "../predicate";

/** Builds a test recipe with the given hierarchical targets. */
function recipeWithTargets(
  id: string,
  targets: OrionRecipe["targets"],
  installsAfter?: readonly string[],
): OrionRecipe {
  return {
    id,
    version: "1.0.0",
    category: "test",
    description: `${id} recipe`,
    capabilities: { exec: [], write: ["**"] },
    ...(installsAfter === undefined ? {} : { installsAfter }),
    targets,
  };
}

describe("predicate evaluation", () => {
  const root = mkdtempSync(join(tmpdir(), "orion-recipes-predicate-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", dependencies: { react: "19.0.0" }, devDependencies: { vitest: "5.0.0" } }, null, 2)}\n`,
  );
  writeFileSync(join(root, "src", "marker.ts"), "export const marker = true;\n");

  it("hasDep / hasDevDep read the real manifest", () => {
    expect(evaluatePredicate(root, { kind: "hasDep", name: "react" })).toBe(true);
    expect(evaluatePredicate(root, { kind: "hasDep", name: "missing" })).toBe(false);
    expect(evaluatePredicate(root, { kind: "hasDevDep", name: "vitest" })).toBe(true);
    expect(evaluatePredicate(root, { kind: "hasDevDep", name: "react" })).toBe(false);
  });

  it("hasFile / hasAnyFile / fileContains probe the real tree", () => {
    expect(evaluatePredicate(root, { kind: "hasFile", path: "src/marker.ts" })).toBe(true);
    expect(
      evaluatePredicate(root, { kind: "hasAnyFile", paths: ["nope.ts", "src/marker.ts"] }),
    ).toBe(true);
    expect(
      evaluatePredicate(root, {
        kind: "fileContains",
        path: "src/marker.ts",
        needle: "marker = true",
      }),
    ).toBe(true);
  });

  it("nonEmpty handles files, dirs, and options: values", () => {
    expect(evaluatePredicate(root, { kind: "nonEmpty", path: "src/marker.ts" })).toBe(true);
    expect(
      evaluatePredicate(
        root,
        { kind: "nonEmpty", path: "options:components" },
        { components: ["button"] },
      ),
    ).toBe(true);
    expect(
      evaluatePredicate(root, { kind: "nonEmpty", path: "options:components" }, { components: [] }),
    ).toBe(false);
  });

  it("not / all / any compose", () => {
    expect(
      evaluatePredicate(root, { kind: "not", predicate: { kind: "hasDep", name: "missing" } }),
    ).toBe(true);
    expect(
      evaluatePredicate(root, {
        kind: "all",
        predicates: [
          { kind: "hasDep", name: "react" },
          { kind: "hasDevDep", name: "vitest" },
        ],
      }),
    ).toBe(true);
    expect(
      evaluatePredicate(root, {
        kind: "any",
        predicates: [
          { kind: "hasDep", name: "missing-a" },
          { kind: "hasDep", name: "missing-b" },
        ],
      }),
    ).toBe(false);
  });

  it("unreadable manifests degrade to false rather than throwing", () => {
    writeFileSync(join(root, "package.json"), "{broken json");
    expect(evaluatePredicate(root, { kind: "hasDep", name: "react" })).toBe(false);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
});

describe("hierarchical target matching", () => {
  const frameworkTarget = {
    id: "specific-framework",
    detect: { kind: "hasDep", name: "react" } as const,
    steps: [{ kind: "write_file" as const, id: "w", path: "src/specific.txt", content: "hi" }],
    verify: [{ kind: "file_exists" as const, path: "src/specific.txt" }],
  };
  const fallbackTarget = {
    id: "default",
    detect: { kind: "any", predicates: [{ kind: "hasFile", path: "package.json" }] } as const,
    steps: [],
    verify: [],
  };

  it("picks the FIRST matching target (specific before generic)", () => {
    const recipe = recipeWithTargets("hier", [frameworkTarget, fallbackTarget]);
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-matcher-"));
    try {
      writeFileSync(
        join(root, "package.json"),
        `${JSON.stringify({ dependencies: { react: "19" } })}\n`,
      );
      const match = matchRecipeTarget(recipe, root);
      expect(match.target.id).toBe("specific-framework");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls through to the generic target when the specific detect misses", () => {
    const recipe = recipeWithTargets("hier", [frameworkTarget, fallbackTarget]);
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-matcher-"));
    try {
      writeFileSync(join(root, "package.json"), `${JSON.stringify({})}\n`);
      const match = matchRecipeTarget(recipe, root);
      expect(match.target.id).toBe("default");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("throws RECIPE_NO_MATCHING_TARGET when nothing matches", () => {
    const recipe = recipeWithTargets("hier", [
      { id: "t", detect: { kind: "hasDep", name: "nothing" }, steps: [], verify: [] },
    ]);
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-matcher-"));
    try {
      try {
        matchRecipeTarget(recipe, root);
        expect.unreachable("no-match must throw");
      } catch (error) {
        expect(error).toBeInstanceOf(OrionError);
        expect((error as OrionError).code).toBe("RECIPE_NO_MATCHING_TARGET");
        expect((error as OrionError).exitCode).toBe(EXIT_CODES.VALIDATION_OR_MISSING_FLAGS);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("recipe DAG ordering", () => {
  it("orders by installsAfter and keeps stable insertion order for ties", () => {
    const a = recipeWithTargets("a", [], []);
    const b = recipeWithTargets("b", [], ["a"]);
    const c = recipeWithTargets("c", [], ["b"]);
    const ordered = orderRecipes([c, a, b]);
    expect(ordered.map((recipe) => recipe.id)).toEqual(["a", "b", "c"]);
  });

  it("ignores installsAfter entries outside the requested set", () => {
    const a = recipeWithTargets("a", [], []);
    const b = recipeWithTargets("b", [], ["ghost"]);
    expect(orderRecipes([b, a]).map((recipe) => recipe.id)).toEqual(["b", "a"]);
  });

  it("throws RECIPE_CYCLE_DETECTED on a dependency cycle", () => {
    const a = recipeWithTargets("a", [], ["b"]);
    const b = recipeWithTargets("b", [], ["a"]);
    try {
      orderRecipes([a, b]);
      expect.unreachable("cycle must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OrionError);
      expect((error as OrionError).code).toBe("RECIPE_CYCLE_DETECTED");
      expect((error as OrionError).exitCode).toBe(EXIT_CODES.VALIDATION_OR_MISSING_FLAGS);
    }
  });
});
