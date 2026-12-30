import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_CODES, OrionError, type OrionRecipe } from "@orionstack/core";
import {
  createDefaultExecRunner,
  deepMergeJson,
  executeRecipe,
  interpolateArgs,
  interpolateValue,
  type RecipeExecRunner,
} from "../executor";

/** A self-contained test recipe exercising every step kind. */
function fullRecipe(): OrionRecipe {
  return {
    id: "engine-test",
    version: "1.0.0",
    category: "test",
    description: "engine test recipe",
    capabilities: {
      exec: ["echo-bin"],
      write: ["src/**", "package.json", "styles/main.css", "docs/**"],
    },
    targets: [
      {
        id: "default",
        detect: { kind: "hasFile", path: "package.json" },
        steps: [
          { kind: "write_file", id: "write-doc", path: "docs/hello.md", content: "# hello\n" },
          {
            kind: "exec",
            id: "run-echo",
            command: "echo-bin",
            args: ["--name", "{{options.name}}", "{{...options.tags}}"],
          },
          {
            kind: "ensure_deps",
            id: "add-deps",
            dependencies: { "alpha-lib": "1.0.0" },
            devDependencies: { "beta-tool": "2.0.0" },
          },
          {
            kind: "patch_json",
            id: "patch-scripts",
            path: "package.json",
            merge: { scripts: { check: "alpha check" }, exclude: [".cache"] },
          },
          {
            kind: "patch_css",
            id: "ensure-import",
            path: "styles/main.css",
            mode: "ensure_import",
            imports: ["alpha/styles.css"],
          },
          { kind: "remove_file", id: "drop-legacy", path: "src/legacy.ts" },
        ],
        verify: [
          { kind: "file_exists", path: "docs/hello.md" },
          {
            kind: "json_has_dep",
            path: "package.json",
            allOf: ["alpha-lib"],
            anyOf: ["beta-tool", "not-installed"],
          },
          {
            kind: "file_contains",
            path: "styles/main.css",
            allOf: ['@import "alpha/styles.css";'],
          },
          { kind: "file_not_contains", path: "src/legacy.ts", forbidden: ["anything"] },
        ],
      },
    ],
  };
}

/** Seeds a tiny fake project for the executor tests. */
function seedProject(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-recipes-exec-"));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "styles"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", scripts: {} }, null, 2)}\n`,
  );
  writeFileSync(join(root, "styles", "main.css"), '@import "tailwind-style";\n');
  writeFileSync(join(root, "src", "legacy.ts"), "export const legacy = 1;\n");
  return root;
}

describe("interpolateArgs", () => {
  it("substitutes single values and spreads arrays", () => {
    const out = interpolateArgs(
      ["--name", "{{options.name}}", "{{...options.components}}", "--flag"],
      { name: "app", components: ["button", "card"] },
    );
    expect(out).toEqual(["--name", "app", "button", "card", "--flag"]);
  });

  it("throws CONFIG_INVALID when an interpolated option is missing (Task 11D STEP 1)", () => {
    expect(() =>
      interpolateArgs(["--config", "{{options.tsCompilerOptions}}"], { name: "app" }),
    ).toThrowError(/has no matching option/);
    expect(() => interpolateValue("{{options.missing}}", {})).toThrowError(
      /has no matching option/,
    );
    // Inline form throws too.
    expect(() => interpolateValue("prefix-{{options.missing}}", {})).toThrowError(
      /has no matching option/,
    );
  });

  it("interpolates inside longer arg strings", () => {
    expect(interpolateArgs(["prefix-{{options.name}}-suffix"], { name: "x" })).toEqual([
      "prefix-x-suffix",
    ]);
  });
});

describe("deepMergeJson", () => {
  it("merges objects, unions arrays, replaces scalars", () => {
    const merged = deepMergeJson(
      { a: { b: 1, keep: true }, list: ["x", "y"], flag: false },
      { a: { b: 2 }, list: ["y", "z"], flag: true },
    );
    expect(merged).toEqual({ a: { b: 2, keep: true }, list: ["x", "y", "z"], flag: true });
  });
});

describe("executeRecipe", () => {
  it("executes every step kind, then enforces the verify gates", async () => {
    const root = seedProject();
    const echo: RecipeExecRunner = (command: string, args: readonly string[]) => ({
      ok: true,
      exitCode: 0,
      stdout: `${command}: ${args.join(" ")}`,
      stderr: "",
    });
    const result = await executeRecipe(fullRecipe(), {
      projectRoot: root,
      options: { name: "demo", tags: ["fast", "clean"] },
      execRunner: echo,
    });
    expect(result.ok).toBe(true);
    expect(result.targetId).toBe("default");
    expect(result.touchedPaths).toContain("docs/hello.md");
    expect(result.touchedPaths).toContain("package.json");
    expect(result.touchedPaths).toContain("styles/main.css");
    expect(result.touchedPaths).toContain("src/legacy.ts");
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(manifest.dependencies["alpha-lib"]).toBe("1.0.0");
    expect(manifest.devDependencies["beta-tool"]).toBe("2.0.0");
    expect(manifest.scripts.check).toBe("alpha check");
    expect(manifest.exclude).toEqual([".cache"]);
    expect(readFileSync(join(root, "styles", "main.css"), "utf8")).toContain(
      '@import "alpha/styles.css";',
    );
    expect(existsSync(join(root, "src", "legacy.ts"))).toBe(false);
    expect(result.verifyOutcomes.every((outcome) => outcome.ok)).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("composes a faithful plan and touches nothing under dry-run", async () => {
    const root = seedProject();
    const result = await executeRecipe(fullRecipe(), {
      projectRoot: root,
      dryRun: true,
      options: { name: "demo", tags: [] },
    });
    expect(result.dryRun).toBe(true);
    expect(result.plan.length).toBe(fullRecipe().targets[0]?.steps.length);
    expect(result.plan.every((entry) => entry.selected)).toBe(true);
    expect(result.touchedPaths).toEqual([]);
    expect(existsSync(join(root, "docs"))).toBe(false);
    expect(existsSync(join(root, "src", "legacy.ts"))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("skips steps whose when-predicate rejects", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const withWhen = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [
            {
              kind: "write_file" as const,
              id: "gated",
              path: "docs/gated.md",
              content: "gated",
              when: { kind: "hasDep" as const, name: "definitely-absent" },
            },
          ],
          verify: [],
        },
      ],
    };
    const result = await executeRecipe(withWhen, { projectRoot: root });
    expect(result.plan[0]?.selected).toBe(false);
    expect(existsSync(join(root, "docs/gated.md"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("throws RECIPE_VERIFY_FAILED when a postcondition fails", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const strictVerify = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          verify: [{ kind: "file_exists" as const, path: "docs/never-written.md" }],
        },
      ],
    };
    try {
      await executeRecipe(strictVerify, {
        projectRoot: root,
        options: { name: "demo", tags: [] },
        execRunner: () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
      });
      expect.unreachable("verify failure must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OrionError);
      const orionError = error as OrionError;
      expect(orionError.code).toBe("RECIPE_VERIFY_FAILED");
      expect(orionError.exitCode).toBe(EXIT_CODES.SECURITY_VIOLATION);
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses an exec command outside the declared sandbox", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const rogue = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [{ kind: "exec" as const, id: "rogue", command: "rogue-bin", args: ["--boom"] }],
        },
      ],
    };
    try {
      await executeRecipe(rogue, { projectRoot: root });
      expect.unreachable("sandboxed exec must throw");
    } catch (error) {
      expect((error as OrionError).code).toBe("RECIPE_CAPABILITY_DENIED");
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("surfaces a failing exec step with captured output", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const failing = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [{ kind: "exec" as const, id: "failing", command: "echo-bin", args: [] }],
        },
      ],
    };
    const runner: RecipeExecRunner = () => ({
      ok: false,
      exitCode: 3,
      stdout: "",
      stderr: "boom tail",
    });
    try {
      await executeRecipe(failing, { projectRoot: root, execRunner: runner });
      expect.unreachable("failing exec must throw");
    } catch (error) {
      const orionError = error as OrionError;
      expect(orionError.details?.["stderr"]).toContain("boom tail");
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("write_file never clobbers user-owned files without explicit policy", async () => {
    const root = seedProject();
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs", "existing.md"), "user content", "utf8");
    const recipe = fullRecipe();
    const clobber = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [
            {
              kind: "write_file" as const,
              id: "clobber",
              path: "docs/existing.md",
              content: "recipe content",
              overwrite: "never" as const,
            },
          ],
          verify: [],
        },
      ],
    };
    await executeRecipe(clobber, { projectRoot: root });
    expect(readFileSync(join(root, "docs", "existing.md"), "utf8")).toBe("user content");
    rmSync(root, { recursive: true, force: true });
  });

  it("write_file with always policy replaces even existing files", async () => {
    const root = seedProject();
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs", "managed.md"), "old", "utf8");
    const recipe = fullRecipe();
    const replace = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [
            {
              kind: "write_file" as const,
              id: "replace",
              path: "docs/managed.md",
              content: "new",
              overwrite: "always" as const,
            },
          ],
          verify: [],
        },
      ],
    };
    await executeRecipe(replace, { projectRoot: root });
    expect(readFileSync(join(root, "docs", "managed.md"), "utf8")).toBe("new");
    rmSync(root, { recursive: true, force: true });
  });

  it("requires an option resolver for decide_options steps", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const withDecide = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [{ kind: "decide_options" as const, id: "decide", adapterId: "test-adapter" }],
        },
      ],
    };
    try {
      await executeRecipe(withDecide, { projectRoot: root });
      expect.unreachable("missing resolver must throw");
    } catch (error) {
      expect((error as OrionError).code).toBe("MISSING_REQUIRED_FLAGS");
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("resolves options through the host resolver and feeds later steps", async () => {
    const root = seedProject();
    const recipe = fullRecipe();
    const withDecide = {
      ...recipe,
      targets: [
        {
          ...recipe.targets[0]!,
          steps: [
            { kind: "decide_options" as const, id: "decide", adapterId: "test-adapter" },
            {
              kind: "write_file" as const,
              id: "write-decided",
              path: "docs/decided.md",
              content: "{{options.decidedValue}}",
            },
          ],
          verify: [],
        },
      ],
    };
    await executeRecipe(withDecide, {
      projectRoot: root,
      optionResolver: () => ({ decidedValue: "resolved" }),
    });
    expect(readFileSync(join(root, "docs", "decided.md"), "utf8")).toBe("resolved");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("createDefaultExecRunner", () => {
  it("runs a PATH tool and reports exit status", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-recipes-runner-"));
    try {
      const runner = createDefaultExecRunner();
      const result = await runner("node", ["--version"], root, undefined);
      expect(result.ok).toBe(true);
      expect(result.stdout.trim().startsWith("v")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
