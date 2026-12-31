import { describe, expect, it } from "vitest";
import type { AttributeUiTree } from "@orionstack/ai";
import { emitAttributeUiTree } from "../ast/attribute-grammar-emitter";
import { emitPathBSlotSkeleton } from "../ast/path-b-slot-emitter";
import { mergeRequiredDependencies } from "../deps-merge";
import { createVfs, type VirtualFileSystem } from "../vfs";

/**
 * Branch-matrix coverage for the universal emitters + pinned-dep merge:
 * every shell/surface/collection/field-kind/engine combination emits valid
 * referenced code (imports ⊆ usages, no orphan state), and the pinned merge
 * covers its pin + error paths.
 */

function baseTree(overrides: Partial<AttributeUiTree>): AttributeUiTree {
  return {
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
    themeTokens: {},
    answers: {},
    ...overrides,
  } as AttributeUiTree;
}

/** Collects every `from "…"` specifier and asserts each import is USED. */
function assertImportsUsed(vfs: VirtualFileSystem, relPath: string): void {
  const source = vfs.readFile(relPath);
  const specifiers = [...source.matchAll(/import \{([^}]+)\} from "[^"]+";/g)].flatMap((match) =>
    (match[1] ?? "")
      .split(",")
      .map((entry) => entry.trim().replace(/^type /, ""))
      .filter((entry) => entry !== "" && !entry.startsWith("{")),
  );
  const body = source.replace(/import[^;]+;/g, "");
  for (const specifier of specifiers) {
    const name = specifier.split(" as ")[0] ?? specifier;
    expect(body.includes(name)).toBe(true);
  }
}

describe("universal emitter branch matrix", () => {
  const shells = [
    "centered_container",
    "top_stack",
    "sidebar_workspace",
    "split_panel",
    "other",
  ] as const;
  const surfaces = ["card", "bordered_panel", "plain", "other"] as const;
  const views = ["row_list", "data_table", "card_grid", "none"] as const;
  const engines = ["react_state", "tanstack_form"] as const;

  it("emits every shell × surface combination with used imports", () => {
    for (const shell of shells) {
      for (const surface of surfaces) {
        const vfs = createVfs();
        emitAttributeUiTree(baseTree({ shell, surface }), vfs, { projectRoot: "/tmp" });
        assertImportsUsed(vfs, "src/components/todo-workspace.tsx");
      }
    }
  });

  it("emits every collection view with used imports (no orphan state)", () => {
    for (const view of views) {
      for (const engine of engines) {
        const vfs = createVfs();
        const tree = baseTree({
          collectionView: view,
          formEngine: engine,
          formLayout: "stacked_col",
        });
        emitAttributeUiTree(tree, vfs, { projectRoot: "/tmp" });
        assertImportsUsed(vfs, `src/components/${tree.entityName}-workspace.tsx`);
      }
    }
  });

  it("omits the form region when the spec carries no fields", () => {
    const vfs = createVfs();
    emitAttributeUiTree(
      baseTree({
        fields: [{ name: "title", label: "Title", kind: "text" }],
        hasForm: false,
        hasFilterTabs: false,
        hasStats: false,
        collectionView: "none",
        selectedShadcnComponents: ["card"],
      }),
      vfs,
      { projectRoot: "/tmp" },
    );
    const source = vfs.readFile("src/components/todo-workspace.tsx");
    expect(source).not.toContain("addItem");
    expect(source).not.toContain("useState<Record<string, string>>");
  });

  it("renders text-only fields without enum/boolean branches", () => {
    const vfs = createVfs();
    emitAttributeUiTree(
      baseTree({
        fields: [{ name: "title", label: "Title", kind: "text" }],
        filterLabels: [],
        hasFilterTabs: false,
        selectedShadcnComponents: ["card", "button", "input"],
      }),
      vfs,
      { projectRoot: "/tmp" },
    );
    const source = vfs.readFile("src/components/todo-workspace.tsx");
    expect(source).not.toContain("Badge");
    expect(source).not.toContain("Checkbox");
    expect(source).not.toContain("Select");
    assertImportsUsed(vfs, "src/components/todo-workspace.tsx");
  });

  it("Task 11D STEP 3: checkbox in selectedShadcnComponents never emits an unused import", () => {
    // The Windows dogfood shape: todo-phase2 with checkbox in the decided
    // set but a view/form shape that never renders <Checkbox>.
    const shapes: readonly { readonly label: string; readonly tree: Partial<AttributeUiTree> }[] = [
      {
        label: "row_list + no boolean fields",
        tree: {
          fields: [{ name: "title", label: "Title", kind: "text" }],
          collectionView: "row_list",
          selectedShadcnComponents: ["card", "button", "input", "checkbox"],
        },
      },
      {
        label: "card_grid + tanstack form",
        tree: {
          collectionView: "card_grid",
          formEngine: "tanstack_form",
          formLayout: "stacked_col",
          selectedShadcnComponents: ["card", "button", "input", "checkbox", "select"],
        },
      },
      {
        label: "data_table",
        tree: {
          collectionView: "data_table",
          selectedShadcnComponents: ["card", "button", "input", "checkbox", "table"],
        },
      },
      {
        label: "none view",
        tree: {
          collectionView: "none",
          hasFilterTabs: false,
          hasStats: false,
          hasForm: false,
          selectedShadcnComponents: ["card", "checkbox"],
        },
      },
    ];
    for (const shape of shapes) {
      const vfs = createVfs();
      emitAttributeUiTree(
        baseTree({ ...shape.tree, hasForm: shape.tree.formEngine !== undefined }),
        vfs,
        { projectRoot: "/tmp" },
      );
      const source = vfs.readFile("src/components/todo-workspace.tsx");
      if (source.includes("Checkbox")) {
        // If Checkbox is imported, it MUST be rendered as <Checkbox.
        expect(source).toContain("<Checkbox");
      }
      // The import count matches the usage count (0 unused).
      const importCount = (source.match(/from "@\/components\/ui\/checkbox"/g) ?? []).length;
      const usageCount = (source.match(/<Checkbox/g) ?? []).length;
      if (importCount > 0) {
        expect(`${shape.label}: usage`).toBe(`${shape.label}: usage>=1 (${usageCount})`);
        expect(usageCount).toBeGreaterThan(0);
      }
    }
  });

  it("emits subtitle only when present (card header shape follows)", () => {
    const withSubtitle = createVfs();
    emitAttributeUiTree(baseTree({ subtitle: "Track your day" }), withSubtitle, {
      projectRoot: "/tmp",
    });
    expect(withSubtitle.readFile("src/components/todo-workspace.tsx")).toContain("CardDescription");
    const withoutSubtitle = createVfs();
    emitAttributeUiTree(baseTree({}), withoutSubtitle, { projectRoot: "/tmp" });
    expect(withoutSubtitle.readFile("src/components/todo-workspace.tsx")).not.toContain(
      "CardDescription",
    );
  });
});

describe("Path B slot emitter branches", () => {
  it("renders renderable components and lists unrenderable ones only in imports metadata", () => {
    const vfs = createVfs();
    const tree = baseTree({
      mode: "path_b",
      entityName: "kanban",
      heading: "Board",
      collectionView: "none",
      hasForm: false,
      hasFilterTabs: false,
      hasStats: false,
      fields: [],
      filterLabels: [],
      selectedShadcnComponents: ["card", "button", "badge", "calendar", "dialog", "chart"],
      pathBReason: "path coverage 0.3 < 0.7",
    });
    emitPathBSlotSkeleton(tree, vfs, "/tmp");
    const source = vfs.readFile("src/components/kanban-workspace.tsx");
    // Renderable families appear in the placeholder shell.
    expect(source).toContain("<Card>");
    expect(source).toContain("<Button");
    expect(source).toContain("<Calendar />");
    // ORION_SLOT markers + data attribute present.
    // Task 11J STEP 4: the DUAL-slot contract.
    expect(source).toContain("ORION_STATE_SLOT_START");
    expect(source).toContain("ORION_STATE_SLOT_END");
    expect(source).toContain("ORION_JSX_SLOT_START");
    expect(source).toContain("ORION_JSX_SLOT_END");
    expect(source).toContain('data-orion-slot="kanban"');
    // No unused import: every import identifier is referenced in the body.
    assertImportsUsed(vfs, "src/components/kanban-workspace.tsx");
  });
});

describe("mergeRequiredDependencies", () => {
  const PINS = { "@tanstack/react-table": "9.3.1", "@tanstack/react-form": "1.33.6" };

  it("merges missing pins in sorted order without touching existing deps", () => {
    const merged = mergeRequiredDependencies(
      `${JSON.stringify({ name: "app", dependencies: { zod: "4.6.7" } }, null, 2)}\n`,
      ["@tanstack/react-form", "@tanstack/react-table"],
      PINS,
    );
    const manifest = JSON.parse(merged) as { dependencies: Record<string, string> };
    expect(Object.keys(manifest.dependencies)).toEqual([
      "@tanstack/react-form",
      "@tanstack/react-table",
      "zod",
    ]);
    expect(manifest.dependencies["@tanstack/react-table"]).toBe("9.3.1");
    expect(manifest.dependencies.zod).toBe("4.6.7");
  });

  it("keeps existing versions (never downgrades a present dep)", () => {
    const merged = mergeRequiredDependencies(
      `${JSON.stringify({ dependencies: { "@tanstack/react-table": "9.3.1" } })}\n`,
      ["@tanstack/react-table"],
      PINS,
    );
    expect(merged).toContain('"9.3.1"');
  });

  it("throws CONFIG_INVALID for an unpinned dependency", () => {
    expect(() => mergeRequiredDependencies(`{}\n`, ["not-pinned-anywhere"], PINS)).toThrowError(
      /No pinned version known/,
    );
  });
  it("NEVER duplicates a devDependencies package into dependencies (11J STEP 4)", () => {
    // The official CNA canvas ships tailwindcss in devDependencies; the
    // shadcn payload merge must not add the pinned version to dependencies.
    const canvas = {
      dependencies: { next: "16.5.3" },
      devDependencies: { tailwindcss: "4.3.3" },
    };
    const merged = mergeRequiredDependencies(
      `${JSON.stringify(canvas, null, 2)}\n`,
      ["tailwindcss"],
      { tailwindcss: "4.3.5" },
    );
    const manifest = JSON.parse(merged) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.dependencies["tailwindcss"]).toBeUndefined();
    expect(manifest.devDependencies["tailwindcss"]).toBe("4.3.3");
  });

  it("heals an EXISTING deps/devDeps split by dropping the duplicate", () => {
    const split = {
      dependencies: { tailwindcss: "4.3.5" },
      devDependencies: { tailwindcss: "4.3.3" },
    };
    const merged = mergeRequiredDependencies(
      `${JSON.stringify(split, null, 2)}\n`,
      ["tailwindcss"],
      { tailwindcss: "4.3.5" },
    );
    const manifest = JSON.parse(merged) as { dependencies: Record<string, string> };
    expect(manifest.dependencies["tailwindcss"]).toBeUndefined();
  });
});
