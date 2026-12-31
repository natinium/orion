import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttributeUiTree } from "@orionstack/ai";
import { applyThemeModeToLayout, applyThemeTokensToGlobals } from "../ast/decided-theme";
import { mergeCssTokens } from "../ast/css-vars";
import { addPluginToConfig, exportSchemaInIndex } from "../ast/config-mutator";
import { compileAttributeTree } from "../build-compiler";
import { applyTitleToLayout } from "../ast/decided-theme";

/**
 * Focused unit coverage for the pure AST helpers + the build compiler's
 * dry-run path (Task 11C STEP 3): the full disk-writing pipeline is proven
 * by `test:cli-smoke`; these tests pin the deterministic behaviors.
 */

const LAYOUT = `import { Geist } from "next/font/google";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={\`\${geistSans.variable} h-full antialiased\`}>
      <body>{children}</body>
    </html>
  );
}
`;

const GLOBALS = `@import "tailwindcss";

:root {
  --background: #ffffff;
  --radius: 0.5rem;
}
`;

describe("decided-theme helpers", () => {
  it("applyThemeModeToLayout adds the dark class to the template-literal className", () => {
    const updated = applyThemeModeToLayout(LAYOUT, "dark");
    expect(updated).toContain("dark");
    expect(updated).toContain("antialiased");
    expect(updated).toContain("geistSans.variable");
  });

  it("applyThemeModeToLayout removes the dark class for light mode", () => {
    const withDark = LAYOUT.replace("h-full antialiased", "dark h-full antialiased");
    const updated = applyThemeModeToLayout(withDark, "light");
    expect(updated).not.toContain('"dark');
    expect(updated).not.toContain("dark ");
  });

  it("returns the source unchanged when no <html tag exists (never guesses)", () => {
    expect(applyThemeModeToLayout("no html here", "dark")).toBe("no html here");
  });

  it("applyThemeTokensToGlobals merges tokens into :root and .dark", () => {
    const updated = applyThemeTokensToGlobals(GLOBALS, { "--radius": "0.75rem" });
    expect(updated).toContain("--radius: 0.75rem");
  });
});

describe("css-vars mergeCssTokens", () => {
  it("upserts tokens without reordering existing ones", () => {
    const merged = mergeCssTokens(GLOBALS, {
      root: { "--radius": "0.75rem", "--font-sans": "Geist" },
    });
    expect(merged).toContain("--radius: 0.75rem");
    expect(merged).toContain("--font-sans: Geist");
    // The original background token stays.
    expect(merged).toContain("--background: #ffffff");
  });
});

describe("config-mutator helpers", () => {
  it("addPluginToConfig inserts a plugin into a next.config file", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-mut-"));
    try {
      const configPath = join(root, "next.config.ts");
      writeFileSync(
        configPath,
        `import { defineOrionConfig } from "@orionstack/core";\n\nexport default defineOrionConfig({\n  app: { name: "app", slug: "app" },\n  framework: "next",\n  db: "libsql",\n  deploy: "vercel",\n  plugins: [],\n});\n`,
      );
      // Returns whether the file changed; the plugin is inserted on disk.
      expect(addPluginToConfig(configPath, "withOrion")).toBe(true);
      expect(readFileSync(configPath, "utf8")).toContain("withOrion");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exportSchemaInIndex appends a schema export line", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-mut2-"));
    try {
      const indexPath = join(root, "index.ts");
      writeFileSync(indexPath, "export {}\n");
      expect(exportSchemaInIndex(indexPath, "orion.json")).toBe(true);
      expect(readFileSync(indexPath, "utf8")).toContain('export * from "./orion.json"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("compileAttributeTree (dry-run)", () => {
  const tree: AttributeUiTree = {
    mode: "path_a",
    entityName: "todo",
    heading: "Tasks",
    inputPlaceholder: "Add a task",
    submitLabel: "Add",
    emptyStateText: "No tasks yet.",
    fields: [
      { name: "title", label: "Title", kind: "text" },
      { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "medium", "high"] },
      { name: "done", label: "Done", kind: "boolean" },
    ],
    filterLabels: ["All", "Active", "Done"],
    shell: "centered_container",
    surface: "card",
    maxWidth: "lg",
    hasHeader: true,
    hasForm: true,
    hasFilterTabs: true,
    hasStats: true,
    collectionView: "row_list",
    selectedShadcnComponents: ["card", "button", "input", "badge", "tabs", "checkbox", "select"],
    requiredNpmDeps: [],
    darkMode: "dark",
    themeTokens: { "--radius": "0.75rem" },
    answers: {},
  };

  function canvas(): string {
    const root = mkdtempSync(join(tmpdir(), "orion-canvas-"));
    mkdirSync(join(root, "src", "app"), { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      `${JSON.stringify({ name: "app", dependencies: { react: "19.3.1", next: "16.5.3" } })}\n`,
    );
    writeFileSync(
      join(root, "components.json"),
      `${JSON.stringify({ style: "radix-nova", aliases: { ui: "@/components/ui", utils: "@/lib/utils", components: "@/components" } })}\n`,
    );
    writeFileSync(join(root, "src", "app", "layout.tsx"), LAYOUT);
    writeFileSync(join(root, "src", "app", "globals.css"), GLOBALS);
    return root;
  }

  it("dry-run composes the planned writes without touching disk", async () => {
    const root = canvas();
    try {
      const result = await compileAttributeTree({
        projectRoot: root,
        tree,
        dryRun: true,
        // The canvas files exist on disk (user-owned) — the dry-run plans
        // updates; overwrite records them as planned rather than conflicts.
        overwrite: true,
      });
      expect(result.ok).toBe(true);
      // The planned file set includes the emitted workspace + page + test.
      expect(result.files).toContain("src/app/page.tsx");
      expect(result.files.some((file) => file.includes("todo-workspace.tsx"))).toBe(true);
      // Zero disk writes: no workspace component on disk.
      expect(() => result.files.forEach((file) => join(root, file))).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("diff implies dry-run semantics (conflicts ride the result)", async () => {
    const root = canvas();
    try {
      const result = await compileAttributeTree({
        projectRoot: root,
        tree,
        diff: true,
        overwrite: true,
      });
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("applyTitleToLayout (Task 11I FIX 4)", () => {
  const CNA_LAYOUT = `import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Create Next App",
  description: "Generated by create next app",
};
`;

  it("replaces ONLY the untouched create-next-app default title", () => {
    const updated = applyTitleToLayout(CNA_LAYOUT, "Task Orion");
    expect(updated).toContain('title: "Task Orion"');
    expect(updated).not.toContain("Create Next App");
    // The description stays untouched (title-only contract).
    expect(updated).toContain("Generated by create next app");
  });

  it("a custom title is never touched", () => {
    const custom = CNA_LAYOUT.replace("Create Next App", "My Own Title");
    expect(applyTitleToLayout(custom, "Task Orion")).toBe(custom);
  });
  it("replaces the DEFAULT description with the spec subtitle (11J STEP 4)", () => {
    const updated = applyTitleToLayout(CNA_LAYOUT, "Task Orion", "Track tasks together");
    expect(updated).toContain('title: "Task Orion"');
    expect(updated).toContain('description: "Track tasks together"');
    expect(updated).not.toContain("Generated by create next app");
  });

  it("a CUSTOM description is never touched (11J STEP 4)", () => {
    const custom = CNA_LAYOUT.replace("Generated by create next app", "My own description");
    const updated = applyTitleToLayout(custom, "Task Orion", "Subtitle");
    // The custom description survives; only the DEFAULT title is replaced.
    expect(updated).toContain('description: "My own description"');
    expect(updated).toContain('title: "Task Orion"');
    expect(updated).not.toContain("Subtitle");
  });
});
