import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeRecipe } from "../executor";
import { loadBuiltinRecipes } from "../loader";

/**
 * Task 11D STEP 1/2 regression tests — the Windows dogfood corrupted
 * tsconfig.json to `"compilerOptions": ""` (interpolation resolved missing
 * options to empty strings) and failed RECIPE_VERIFY_FAILED with
 * `anyOf: []` on re-entry. Both must be structurally impossible now.
 */

/** Minimal CNA-shaped scaffold (matches what the official CLI emits). */
function scaffold(root: string): void {
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "app",
        dependencies: { next: "16.5.3", react: "19.3.1", "react-dom": "19.3.1" },
        devDependencies: { typescript: "^5", "@types/node": "^20" },
        scripts: {},
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: { jsx: "preserve", strict: true, paths: { "@/*": ["./src/*"] } },
        include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
        exclude: ["node_modules"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(root, "next.config.ts"), "export default {};\n");
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  writeFileSync(
    join(root, "src", "app", "layout.tsx"),
    "export default function L() { return null; }\n",
  );
  writeFileSync(join(root, "src", "app", "globals.css"), '@import "tailwindcss";\n');
  writeFileSync(join(root, "AGENTS.md"), "official\n");
}

/** Full init-chain option set (identical to runInitRecipeOptions). */
function chainOptions(): Record<string, unknown> {
  return {
    projectName: "chain-app",
    nodeEngine: "^22.12.0 || ^24.0.0 || >=26.0.0",
    typescript: "7.1.2",
    typesNode: "24.19.5",
    typesReact: "19.3.4",
    typesReactDom: "19.3.0",
    tailwindcss: "4.3.5",
    tailwindTurbopack: "4.3.5",
    tsCompilerOptions: {
      target: "ES2022",
      strict: true,
      noUnusedLocals: true,
      types: ["node"],
    },
    oxlint: "1.98.0",
    oxlintTsgolint: "7.1.2000",
    oxfmt: "0.83.0",
    vitest: "5.1.2",
    pluginReact: "6.3.1",
    jsdom: "31.3.0",
    testingLibraryReact: "16.3.3",
    testingLibraryJestDom: "6.10.0",
    testingLibraryDom: "10.4.2",
    cnaBin: "",
    flags: [],
    projectRoot: "",
  };
}

const CHAIN_IDS = ["nextjs-app", "oxc-quality", "vitest"] as const;

describe("tsconfig survives the full recipe chain (Task 11D STEP 1)", () => {
  it("nextjs-app -> oxc-quality -> vitest keeps compilerOptions a VALID object", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-chain-tsconfig-"));
    try {
      scaffold(root);
      const library = await loadBuiltinRecipes(join(__dirname, "..", "..", "..", "..", "recipes"));
      const byId = new Map(library.map((entry) => [entry.recipe.id, entry] as const));
      const options = chainOptions();
      for (const id of CHAIN_IDS) {
        const entry = byId.get(id);
        expect(entry).toBeDefined();
        await executeRecipe(entry!.recipe, {
          projectRoot: root,
          options: { ...options },
          recipeBaseDir: entry!.baseDir,
          execRunner: () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
        });
      }
      const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8")) as {
        compilerOptions: Record<string, unknown>;
        exclude: string[];
      };
      // THE regression: compilerOptions is an OBJECT (was "" on Windows).
      expect(typeof tsconfig.compilerOptions).toBe("object");
      expect(tsconfig.compilerOptions.strict).toBe(true);
      expect(tsconfig.compilerOptions.noUnusedLocals).toBe(true);
      expect(tsconfig.exclude).toContain(".next/dev");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("a MISSING interpolation option now throws CONFIG_INVALID (never silent empty)", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-chain-missing-"));
    try {
      scaffold(root);
      const library = await loadBuiltinRecipes(join(__dirname, "..", "..", "..", "..", "recipes"));
      const nextjs = library.find((entry) => entry.recipe.id === "nextjs-app");
      expect(nextjs).toBeDefined();
      // The Antigravity runner passed only 4 options — the compilerOptions
      // token has no match and MUST hard-fail instead of writing "".
      await expect(
        executeRecipe(nextjs!.recipe, {
          projectRoot: root,
          options: { cnaBin: "", projectName: "app", flags: [], projectRoot: root },
          recipeBaseDir: nextjs!.baseDir,
          execRunner: () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
        }),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      // The tsconfig on disk is UNTOUCHED (the hard-fail happened before the write).
      const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8")) as {
        compilerOptions: Record<string, unknown>;
      };
      expect(tsconfig.compilerOptions.strict).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("shadcn recipe re-entry verify (Task 11D STEP 2)", () => {
  it("Step 2 re-entry passes verify[] with an EMPTY componentUiPaths spread", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-shadcn-reentry-"));
    try {
      scaffold(root);
      // Canvas exists (Step 1 installed it) — init step when-gates OFF, and
      // the components assertion is gated on the non-empty spread.
      writeFileSync(join(root, "components.json"), "{}\n");
      mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
      mkdirSync(join(root, "src", "lib"), { recursive: true });
      writeFileSync(join(root, "src", "lib", "utils.ts"), "export const cn = 1;\n");
      writeFileSync(
        join(root, "src", "app", "globals.css"),
        '@import "tailwindcss";\n@import "tw-animate-css";\n@import "shadcn/tailwind.css";\n\n@custom-variant dark (&:is(.dark *));\n\n@theme inline {\n  --color-card: var(--card);\n}\n\n:root {\n  --card: oklch(1 0 0);\n}\n',
      );
      writeFileSync(join(root, "src", "components", "ui", "button.tsx"), "export {};\n");
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      pkg.dependencies["class-variance-authority"] = "0.7.1";
      pkg.dependencies.cn = "0.5.2";
      pkg.dependencies["tw-animate-css"] = "1.5.0";
      writeFileSync(join(root, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);

      const library = await loadBuiltinRecipes(join(__dirname, "..", "..", "..", "..", "recipes"));
      const shadcn = library.find((entry) => entry.recipe.id === "shadcn");
      expect(shadcn).toBeDefined();

      // Step 2 re-entry: NO components requested (already installed) →
      // componentUiPaths empty → the assertion must SKIP, never cryptically
      // fail with "none of [] exist".
      const result = await executeRecipe(shadcn!.recipe, {
        projectRoot: root,
        options: {
          shadcnBin: "",
          projectRoot: root,
          style: "nova",
          base: "radix",
          components: [],
          componentUiPaths: [],
        },
        recipeBaseDir: shadcn!.baseDir,
        execRunner: () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
      });
      expect(result.ok).toBe(true);
      const fileExistsOutcomes = result.verifyOutcomes.filter(
        (outcome) => outcome.assertion.kind === "file_exists",
      );
      expect(fileExistsOutcomes.every((outcome) => outcome.ok)).toBe(true);
      // Task 11D STEP 2: the empty-spread assertion is when-GATED — skipped
      // cleanly (no outcome at all), never "none of [] exist".
      expect(result.verifyOutcomes.some((outcome) => outcome.detail.includes("none of []"))).toBe(
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
