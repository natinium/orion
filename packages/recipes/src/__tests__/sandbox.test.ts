import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_CODES, OrionError, type OrionRecipe } from "@orionstack/core";
import {
  assertExecAllowed,
  assertNoSymlinkPath,
  assertPathInsideRoot,
  assertRemoveAllowed,
  assertWriteAllowed,
} from "../sandbox";

/** Minimal recipe shell with the capability set under test. */
function recipeWith(capabilities: Partial<OrionRecipe["capabilities"]>): OrionRecipe {
  return {
    id: "test-recipe",
    version: "1.0.0",
    category: "test",
    description: "test recipe",
    capabilities: {
      exec: ["allowed-bin"],
      write: ["src/**", "package.json"],
      ...capabilities,
    },
    targets: [],
  };
}

describe("sandbox", () => {
  const root = mkdtempSync(join(tmpdir(), "orion-recipes-sandbox-"));

  it("accepts a declared exec command and refuses an undeclared one", () => {
    const recipe = recipeWith({});
    expect(() => assertExecAllowed(recipe, "allowed-bin")).not.toThrow();
    try {
      assertExecAllowed(recipe, "undeclared-bin");
      expect.unreachable("undeclared exec must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OrionError);
      const orionError = error as OrionError;
      expect(orionError.code).toBe("RECIPE_CAPABILITY_DENIED");
      expect(orionError.exitCode).toBe(EXIT_CODES.SECURITY_VIOLATION);
    }
  });

  it("accepts write paths matching declared globs and refuses others", () => {
    const recipe = recipeWith({});
    expect(() => assertWriteAllowed(recipe, root, "src/components/ui/button.tsx")).not.toThrow();
    expect(() => assertWriteAllowed(recipe, root, "package.json")).not.toThrow();
    try {
      assertWriteAllowed(recipe, root, "README.md");
      expect.unreachable("undeclared write must throw");
    } catch (error) {
      expect((error as OrionError).code).toBe("RECIPE_CAPABILITY_DENIED");
    }
  });

  it("refuses dot-dot traversal inside a write path", () => {
    try {
      assertPathInsideRoot(root, "../../etc/passwd", "write path");
      expect.unreachable("traversal must throw");
    } catch (error) {
      expect((error as OrionError).code).toBe("RECIPE_CAPABILITY_DENIED");
      expect((error as OrionError).exitCode).toBe(EXIT_CODES.SECURITY_VIOLATION);
    }
  });

  it("refuses absolute paths outside the root", () => {
    try {
      assertPathInsideRoot(root, "/etc/passwd", "write path");
      expect.unreachable("absolute escape must throw");
    } catch (error) {
      expect((error as OrionError).code).toBe("RECIPE_CAPABILITY_DENIED");
    }
  });

  it("refuses writes through a symlinked ancestor", () => {
    const outside = mkdtempSync(join(tmpdir(), "orion-recipes-outside-"));
    const link = join(root, "link");
    try {
      symlinkSync(outside, link);
      expect(() => assertNoSymlinkPath(root, join(link, "child.txt"))).toThrow(OrionError);
    } finally {
      rmSync(link, { force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("routes removal checks through the write globs", () => {
    const recipe = recipeWith({});
    expect(() => assertRemoveAllowed(recipe, root, "src/old.ts")).not.toThrow();
    expect(() => assertRemoveAllowed(recipe, root, "unclaimed.bin")).toThrow(OrionError);
  });

  it("treats nested new directories under a declared glob as writable", () => {
    const recipe = recipeWith({});
    expect(() => assertWriteAllowed(recipe, root, "src/deep/nested/file.ts")).not.toThrow();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
});
