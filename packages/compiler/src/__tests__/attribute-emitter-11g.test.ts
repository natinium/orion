import { describe, expect, it } from "vitest";
import type { AttributeUiTree } from "@orionstack/ai";
import { emitAttributeUiTree } from "../ast/attribute-grammar-emitter";
import { createVfs } from "../vfs";

/**
 * Task 11G BUG 2 + BUG 3 emitter contracts: differentiated badge variants,
 * the completion strike-through, the boolean-driven filter-tab plan (with
 * its enum fallback and no-plan suppression), and the decided-Card surface
 * invariant.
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
      { name: "done", label: "Completed", kind: "boolean" },
    ],
    filterLabels: ["All", "Active", "Completed"],
    shell: "centered_container",
    surface: "card",
    maxWidth: "lg",
    hasHeader: true,
    hasForm: true,
    hasFilterTabs: true,
    hasStats: false,
    collectionView: "row_list",
    selectedShadcnComponents: ["card", "input", "button", "badge", "tabs", "checkbox"],
    requiredNpmDeps: [],
    darkMode: "dark",
    themeTokens: {},
    answers: {},
    ...overrides,
  } as AttributeUiTree;
}

function emitWorkspace(tree: AttributeUiTree): string {
  const vfs = createVfs();
  emitAttributeUiTree(tree, vfs, { projectRoot: "/tmp" });
  return vfs.readFile("src/components/todo-workspace.tsx");
}

describe("attribute emitter — 11G bug contracts", () => {
  it("emits a typed badge variant map: high→destructive, medium→default, low→secondary", () => {
    const source = emitWorkspace(baseTree({}));
    expect(source).toContain(
      'const PriorityBadgeVariant: Record<"low" | "medium" | "high", "default" | "secondary" | "destructive"> = {',
    );
    expect(source).toContain('  "low": "secondary",');
    expect(source).toContain('  "medium": "default",');
    expect(source).toContain('  "high": "destructive",');
    expect(source).toContain("<Badge variant={PriorityBadgeVariant[item.priority]}>");
  });

  it("the primary text strikes through when the boolean field is true", () => {
    const source = emitWorkspace(baseTree({}));
    expect(source).toContain(
      'className={item.done ? "text-sm font-medium line-through text-muted-foreground" : "text-sm font-medium"}',
    );
    // The strike ternary wraps the PRIMARY text field only.
    expect(source).toContain("{item.title}</span>");
  });

  it("status-state labels + a boolean field emit the BOOLEAN filter plan", () => {
    const source = emitWorkspace(baseTree({}));
    expect(source).toContain(
      'if (activeFilter === "active") return items.filter((item) => !item.done);',
    );
    expect(source).toContain("return items.filter((item) => Boolean(item.done));");
    expect(source).toContain('<TabsTrigger value="completed">Completed</TabsTrigger>');
    // The enum values are NOT the filter target for status labels.
    expect(source).not.toContain("item.priority === activeFilter");
  });

  it("non-status labels + an enum field emit the ENUM plan over actual enum values", () => {
    const source = emitWorkspace(baseTree({ filterLabels: ["All", "Low", "Medium", "High"] }));
    expect(source).toContain("return items.filter((item) => item.priority === activeFilter);");
    expect(source).toContain('<TabsTrigger value="low">Low</TabsTrigger>');
    expect(source).toContain('<TabsTrigger value="medium">Medium</TabsTrigger>');
    expect(source).toContain('<TabsTrigger value="high">High</TabsTrigger>');
    expect(source).not.toContain('activeFilter === "active"');
  });

  it("labels that match no field suppress the tabs entirely (never a broken filter)", () => {
    const source = emitWorkspace(
      baseTree({
        fields: [{ name: "title", label: "Title", kind: "text" }],
        filterLabels: ["All", "Hot", "Cold"],
      }),
    );
    expect(source).not.toContain("<Tabs");
    expect(source).not.toContain("activeFilter");
    expect(source).toContain("return items;");
  });

  it("an undecided Card never emits Card JSX (surface demotes to a bordered panel)", () => {
    const source = emitWorkspace(
      baseTree({ surface: "card", selectedShadcnComponents: ["input", "button"] }),
    );
    expect(source).not.toContain("<Card>");
    expect(source).not.toContain('from "@/components/ui/card"');
    expect(source).toContain('<div className="rounded-lg border">');
  });

  it("a decided Card + card surface renders the Card container", () => {
    // The "decided card FORCES the card surface" rule is tree-level (see the
    // ai package tests); the emitter honors the pair.
    const source = emitWorkspace(baseTree({}));
    expect(source).toContain("<Card>");
    expect(source).toContain("<CardContent>");
    expect(source).not.toContain('<div className="rounded-lg border">');
  });

  it("the row toggle owns the boolean: NO redundant in-form checkbox (11I FIX 4)", () => {
    const source = emitWorkspace(baseTree({}));
    // The row_list renders the Checkbox per row…
    expect(source).toContain("<Checkbox");
    expect(source).toContain("toggleBooleanField(item.id)");
    // …while the creation form stays clean (no draft-bound checkbox).
    expect(source).not.toContain('checked={draft["done"] === "true"}');
    expect(source).toContain('<Tabs className="mt-4"');
  });

  it("views WITHOUT a row checkbox keep the in-form boolean toggle (11I FIX 4)", () => {
    const source = emitWorkspace(baseTree({ collectionView: "card_grid" }));
    // The form checkbox is the ONLY way to set the boolean here.
    expect(source).toContain('checked={draft["done"] === "true"}');
  });
});
