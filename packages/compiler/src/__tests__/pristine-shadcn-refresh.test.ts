import { describe, expect, it, vi, beforeEach } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttributeUiTree } from "@orionstack/ai";
import { compileAttributeTree } from "../build-compiler";
import { sha256Hex } from "../guardrails/flush";

/**
 * Task 11H FIX 1 — the shadcn recipe legitimately rewrites `globals.css`
 * (official OKLCH tokens) as an EXEC side effect during `orion build`, but
 * the recipe engine tracks write-file steps only, so `touchedPaths` came
 * back empty and the guarded flush classified Orion's OWN recipe output as
 * a user-owned conflict ("Refusing to overwrite user-owned file(s):
 * src/app/globals.css") one second before the font-cycle fix tried to
 * update it. These tests simulate the EXACT failing sequence through the
 * real guard chain (executeRecipe is stubbed — the real CLI is proven by
 * test:cli-smoke):
 *
 * 1. `init` recorded HASH_A → recipe overwrote globals.css (HASH_B with the
 *    font cycle) → compileAttributeTree WITHOUT --overwrite → ok, fixed
 *    font line on disk, pristine refreshed to the fixed content.
 * 2. The user manually edited globals.css and the recipe did NOT run → the
 *    conflict guard STILL protects the user's file.
 */

const executeRecipeMock = vi.hoisted(() => vi.fn());

vi.mock("@orionstack/recipes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orionstack/recipes")>();
  return {
    ...actual,
    executeRecipe: executeRecipeMock as unknown as typeof actual.executeRecipe,
  };
});

const INIT_GLOBALS = `@import "tailwindcss";

:root {
  --background: #ffffff;
  --radius: 0.5rem;
}
`;

const INIT_LAYOUT = `import { Geist } from "next/font/google";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={\`\${geistSans.variable} h-full antialiased\`}>
      <body>{children}</body>
    </html>
  );
}
`;

const INIT_PAGE = `export default function Home() {
  return <main>Clean canvas</main>;
}
`;

/** The official shadcn init output shape: OKLCH tokens + the font cycle. */
const SHADCN_GLOBALS = `@import "tailwindcss";
@import "tw-animate-css";

@custom-variant dark (&:is(.dark *));

:root {
  --radius: 0.625rem;
  --background: oklch(1 0 0);
  --font-sans: var(--font-sans);
  --font-mono: var(--font-mono);
}

.dark {
  --background: oklch(0.145 0 0);
}
`;

const USER_EDIT_GLOBALS = `/* my own careful tokens — do not touch */
:root {
  --brand: hotpink;
}
`;

const tree: AttributeUiTree = {
  mode: "path_a",
  entityName: "todo",
  heading: "Tasks",
  inputPlaceholder: "Add a task",
  submitLabel: "Add",
  emptyStateText: "No tasks yet.",
  fields: [{ name: "title", label: "Title", kind: "text" }],
  filterLabels: [],
  shell: "centered_container",
  surface: "card",
  maxWidth: "lg",
  hasHeader: true,
  hasForm: true,
  hasFilterTabs: false,
  hasStats: false,
  collectionView: "row_list",
  selectedShadcnComponents: [],
  requiredNpmDeps: [],
  darkMode: "dark",
  themeTokens: {},
  answers: {},
};

/** Builds the post-init canvas: tracked files + the scaffold pristine record. */
function initCanvas(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-11h-pristine-"));
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, ".orion"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", dependencies: { react: "19.3.1", next: "16.5.3" } })}\n`,
  );
  writeFileSync(
    join(root, "components.json"),
    `${JSON.stringify({ style: "radix-nova", aliases: { ui: "@/components/ui", utils: "@/lib/utils", components: "@/components" } })}\n`,
  );
  writeFileSync(join(root, "src", "app", "layout.tsx"), INIT_LAYOUT);
  writeFileSync(join(root, "src", "app", "page.tsx"), INIT_PAGE);
  writeFileSync(join(root, "src", "app", "globals.css"), INIT_GLOBALS);
  // `orion init` records the pristine hashes of the tracked app files.
  const pristineHashes = {
    "src/app/page.tsx": sha256Hex(INIT_PAGE),
    "src/app/layout.tsx": sha256Hex(INIT_LAYOUT),
    "src/app/globals.css": sha256Hex(INIT_GLOBALS),
    "src/__tests__/base-smoke.test.tsx": sha256Hex("never written in this fixture"),
  };
  writeFileSync(
    join(root, ".orion", "scaffold.json"),
    `${JSON.stringify({ pristineHashes }, null, 2)}\n`,
  );
  return root;
}

beforeEach(() => {
  executeRecipeMock.mockReset();
});

describe("compileAttributeTree — shadcn-owned globals.css (Task 11H FIX 1)", () => {
  it("the recipe's own globals.css rewrite flushes cleanly + the font cycle gets fixed", async () => {
    const root = initCanvas();
    try {
      // The recipe runs as EXEC steps — the engine's touchedPaths stays
      // EMPTY (the exact dogfood condition) while the CLI rewrites the file.
      executeRecipeMock.mockResolvedValue({
        ok: true,
        recipeId: "shadcn",
        targetId: "next-app-router",
        plan: [],
        touchedPaths: [],
        verifyOutcomes: [],
        output: "simulated official shadcn init/add",
        dryRun: false,
      });
      // Simulate the official CLI output: HASH_B with the self-referencing
      // font variables.
      writeFileSync(join(root, "src", "app", "globals.css"), SHADCN_GLOBALS);

      const result = await compileAttributeTree({ projectRoot: root, tree });

      expect(result.ok).toBe(true);
      const fixed = readFileSync(join(root, "src", "app", "globals.css"), "utf8");
      expect(fixed).toContain(
        "--font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;",
      );
      expect(fixed).toContain(
        "--font-mono: var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;",
      );
      expect(fixed).not.toContain("var(--font-sans)");
      // The pristine record now hashes the FIXED content, so repeat builds
      // stay clean without --overwrite.
      const record = JSON.parse(readFileSync(join(root, ".orion", "scaffold.json"), "utf8")) as {
        pristineHashes: Record<string, string>;
      };
      expect(record.pristineHashes["src/app/globals.css"]).toBe(sha256Hex(fixed));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("a manually edited globals.css still trips the conflict guard when the recipe does NOT run", async () => {
    const root = initCanvas();
    try {
      // The official recipe FAILS (offline CLI) → registry-cache fallback
      // with zero decided components → nothing touches globals.css.
      executeRecipeMock.mockRejectedValue(new Error("shadcn CLI unavailable"));
      // The user edited globals.css BEFORE the build, and the decided theme
      // gives the flush a real globals.css target (the guard only matters
      // when Orion actually intends to write the file).
      writeFileSync(join(root, "src", "app", "globals.css"), USER_EDIT_GLOBALS);

      await expect(
        compileAttributeTree({
          projectRoot: root,
          tree: { ...tree, themeTokens: { "--radius": "0.75rem" } },
        }),
      ).rejects.toMatchObject({
        code: "MISSING_REQUIRED_FLAGS",
      });
      // The user's file is UNTOUCHED on disk.
      expect(readFileSync(join(root, "src", "app", "globals.css"), "utf8")).toBe(USER_EDIT_GLOBALS);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("an untouched pristine globals.css still updates cleanly (10G contract intact)", async () => {
    const root = initCanvas();
    try {
      executeRecipeMock.mockRejectedValue(new Error("shadcn CLI unavailable"));
      // globals.css keeps its EXACT init content — the user never edited it.
      const result = await compileAttributeTree({ projectRoot: root, tree });
      expect(result.ok).toBe(true);
      expect(existsSync(join(root, "src", "components", "todo-workspace.tsx"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("Path A trims componentsToInstall to what the emitter imports (11J STEP 4)", async () => {
    const root = initCanvas();
    try {
      const captured: { components?: string[] }[] = [];
      executeRecipeMock.mockImplementation(async (_recipe, options) => {
        captured.push({ components: [...(options.options?.components ?? [])] });
        return {
          ok: true,
          recipeId: "shadcn",
          targetId: "next-app-router",
          plan: [],
          touchedPaths: [],
          verifyOutcomes: [],
          output: "simulated",
          dryRun: false,
        };
      });
      // "calendar" is catalog-DECIDED but the Path A emitter never imports
      // it (no render branch) — the recipe must not waste an upstream fetch.
      const treeWithStray: AttributeUiTree = {
        ...tree,
        selectedShadcnComponents: ["card", "input", "button", "badge", "calendar"],
      };
      const result = await compileAttributeTree({
        projectRoot: root,
        tree: treeWithStray,
      });
      expect(result.ok).toBe(true);
      const installed = captured[0]?.components ?? [];
      expect(installed).toContain("card");
      expect(installed).toContain("input");
      expect(installed).toContain("button");
      // Decided-but-unimported picks cost ZERO upstream fetches: the tree
      // has no enum field (no Badge render branch) and no calendar branch.
      expect(installed).not.toContain("badge");
      expect(installed).not.toContain("calendar");
      // Path B keeps EVERY decided component installed.
      const pathBRoot = initCanvas();
      try {
        captured.length = 0;
        await compileAttributeTree({
          projectRoot: pathBRoot,
          tree: { ...treeWithStray, mode: "path_b", collectionView: "none", hasForm: false },
        });
        expect(captured[0]?.components).toContain("calendar");
      } finally {
        rmSync(pathBRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
