import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import type { DecidedUiTree } from "@orionstack/ai";
import { FreeformUiSpecSchema, buildDecidedUiTree } from "@orionstack/ai";
import { createVfs } from "../vfs";
import { emitDecidedUiTree } from "../jsx-emitter";

/**
 * Pure JSX emitter (Task 10D STEP 4): syntactically valid TSX for every
 * decided shape, "use client" on the defining file, ZERO @orionstack/* /
 * json-render imports, imports derived EXACTLY from the shared
 * `deriveRequiredShadcnComponents` SSOT, zero unused state/handlers,
 * explicit handler parameter types, and complete interactive CRUD with
 * hydration-safe localStorage persistence.
 */

const SPEC = FreeformUiSpecSchema.parse({
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  subtitle: "A tiny tracker",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [
    { name: "title", label: "Title", kind: "text" },
    { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
  ],
  filterLabels: ["All", "Active", "Completed"],
});

function basePass1(): Parameters<typeof buildDecidedUiTree>[1] {
  return {
    rootShell: "centered_card",
    outerSurface: "card",
    maxWidth: "lg",
    hasHeader: true,
    activeRegions: ["form", "list"],
    answers: {},
  };
}

function treeWith(
  pass2: Record<string, unknown>,
  overrides: Partial<Parameters<typeof buildDecidedUiTree>[1]> = {},
): DecidedUiTree {
  return buildDecidedUiTree(SPEC, { ...basePass1(), ...overrides }, { answers: pass2 });
}

/** Parses emitted TSX and asserts zero SYNTAX diagnostics. */
function assertParses(name: string, content: string): void {
  // ts-morph bundles its own compiler (TypeScript 7 ships no JS API).
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile(name, content);
  const diagnostics = (
    sourceFile.compilerNode as unknown as { parseDiagnostics: { messageText: unknown }[] }
  ).parseDiagnostics;
  expect(diagnostics.map((diagnostic) => String(diagnostic.messageText))).toEqual([]);
}

/** The `@/components/ui/<name>` imports of an emitted workspace file. */
function emittedUiImports(workspace: string): readonly string[] {
  const names: string[] = [];
  for (const match of workspace.matchAll(/from ["']@\/components\/ui\/([^"']+)["']/g)) {
    names.push(match[1] as string);
  }
  return names.sort();
}

describe("emitDecidedUiTree", () => {
  it("emits react_state + divider list with toggles, badges, delete, empty state", () => {
    const tree = treeWith({
      form__engine: "react_state",
      form__input_kind: "input",
      form__has_enum_select: true,
      list__item_style: "divider_rows",
      list__has_toggle_checkbox: true,
      list__has_delete_button: true,
      list__has_enum_badge: true,
      list__has_empty_state: true,
      shadcn__button_variant: "outline",
      shadcn__badge_variant: "secondary",
    });
    const vfs = createVfs();
    const files = emitDecidedUiTree(tree, vfs);
    expect(files).toEqual(["src/app/page.tsx", "src/components/todo-workspace.tsx"]);

    const page = vfs.readFile("src/app/page.tsx");
    expect(page).toContain('import { TodoWorkspace } from "@/components/todo-workspace"');
    expect(page).not.toContain("use client"); // page stays a Server Component

    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    expect(workspace.startsWith(`"use client";`)).toBe(true);
    assertParses("todo-workspace.tsx", workspace);

    // Zero framework imports — pure standard code.
    expect(workspace).not.toContain("@orionstack/");
    expect(workspace).not.toContain("json-render");

    // Exactly the used shadcn components are imported.
    expect(workspace).toContain('from "@/components/ui/button"');
    expect(workspace).toContain('from "@/components/ui/checkbox"');
    expect(workspace).toContain('from "@/components/ui/badge"');
    expect(workspace).toContain('from "@/components/ui/select"');
    expect(workspace).toContain('variant="outline"');
    expect(workspace).not.toContain("@tanstack/react-form");
    expect(workspace).not.toContain("@tanstack/react-table");
    expect(workspace).not.toContain("useMemo"); // no stats/tabs → no memo

    // Hydration-safe localStorage persistence ships with every list.
    expect(workspace).toContain("localStorage.getItem");
    expect(workspace).toContain("localStorage.setItem");
    expect(workspace).toContain("const [hydrated, setHydrated] = useState(false);");

    // Explicit parameter types on every handler (Task 10D dogfood bug).
    expect(workspace).toContain('(checked: boolean | "indeterminate")');
    expect(workspace).toContain("(event: React.ChangeEvent<HTMLInputElement>)");
  });

  it("emits tanstack_form with Zod validation and field-level errors", () => {
    const tree = treeWith({
      form__engine: "tanstack_form",
      form__input_kind: "textarea",
      list__item_style: "divider_rows",
      list__has_toggle_checkbox: true,
      list__has_delete_button: true,
      list__has_enum_badge: true,
      list__has_empty_state: true,
    });
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@tanstack/react-form"');
    expect(workspace).toContain('from "zod"');
    expect(workspace).toContain("validators: { onChange: formSchema }");
    expect(workspace).toContain("<form.Field");
    expect(workspace).toContain("<Textarea");
    expect(workspace).not.toContain("@orionstack/");
  });

  it("emits a real @tanstack/react-table inside the shadcn Table", () => {
    const tree = treeWith(
      {
        list__has_delete_button: true,
        list__has_empty_state: true,
      },
      { activeRegions: ["table"] },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@tanstack/react-table"');
    expect(workspace).toContain("useTable({");
    expect(workspace).toContain("tableFeatures({");
    expect(workspace).toContain('from "@/components/ui/table"');
    expect(workspace).toContain("<table.FlexRender cell={cell} />");
  });

  it("emits table search + sorting + selection exactly when decided", () => {
    const tree = treeWith(
      {
        table__has_search: true,
        table__has_sorting: true,
        table__has_selection: true,
        list__has_delete_button: true,
      },
      { activeRegions: ["table"] },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain("createSortedRowModel");
    expect(workspace).toContain("rowSortingFeature");
    expect(workspace).toContain("useState<SortingState>");
    expect(workspace).toContain("header.column.getToggleSortingHandler()");
    expect(workspace).toContain("const [query, setQuery] = useState");
    expect(workspace).toContain("const [selected, setSelected] = useState<ReadonlySet<string>>");
    expect(workspace).toContain('from "@/components/ui/input"');
    // The search Input is part of the SSOT install set.
    expect(tree.requiredShadcnComponents).toContain("input");
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    // No sorting/search decided → none of those features emit.
    const plainTable = treeWith({}, { activeRegions: ["table"] });
    const vfs2 = createVfs();
    emitDecidedUiTree(plainTable, vfs2);
    const plainWorkspace = vfs2.readFile("src/components/todo-workspace.tsx");
    expect(plainWorkspace).not.toContain("createSortedRowModel");
    expect(plainWorkspace).not.toContain("useState<SortingState>");
    expect(plainWorkspace).not.toContain("const [query, setQuery]");
  });

  it("adds filter tabs + stats + clear-completed and memoizes when those regions are active", () => {
    const tree = treeWith(
      {
        form__engine: "react_state",
        form__input_kind: "input",
        list__item_style: "mini_cards",
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_empty_state: true,
      },
      { activeRegions: ["form", "filter_tabs", "stats_bar", "list"] },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@/components/ui/tabs"');
    expect(workspace).toContain('from "@/components/ui/card"');
    expect(workspace).toContain("const visibleItems = useMemo(");
    expect(workspace).toContain("const stats = useMemo(");
    expect(workspace).toContain("cn(");
    expect(workspace).toContain('item.done && "line-through text-muted-foreground"');
    expect(workspace).toContain("FILTERS");
    // Clear-completed ships when toggle + stats are both decided.
    expect(workspace).toContain("Clear completed");
    expect(workspace).toContain(
      "onClick={() => setItems((current) => current.filter((item) => !item.done))}",
    );
  });

  it("maps layout__primary_display === cards onto mini-card rows", () => {
    const tree = treeWith(
      { list__has_toggle_checkbox: true },
      {
        activeRegions: ["list"],
        answers: { layout__primary_display: "cards" },
      },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('import { cn } from "@/lib/utils"');
    expect(workspace).toContain("rounded-md border bg-card p-3");
  });

  it("form-only trees (display=none) emit ZERO unused item state", () => {
    const tree = treeWith(
      { form__engine: "react_state", form__input_kind: "input" },
      {
        activeRegions: ["form"],
        answers: { layout__primary_display: "none" },
      },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).not.toContain("const [items, setItems]");
    expect(workspace).not.toContain("localStorage");
    // The validated submit resets (no item region was decided).
    expect(workspace).toContain("No item region decided");
  });

  it("boolean form fields import Checkbox AND list it in requiredShadcnComponents", () => {
    const boolSpec = FreeformUiSpecSchema.parse({
      ...SPEC,
      fields: [
        { name: "title", label: "Title", kind: "text" },
        { name: "pinned", label: "Pinned", kind: "boolean" },
      ],
    });
    const tree = buildDecidedUiTree(
      boolSpec,
      { ...basePass1(), activeRegions: ["form"], outerSurface: "plain", answers: {} },
      { answers: { form__engine: "react_state", form__input_kind: "input" } },
    );
    // The exact bug Antigravity hit (Task 10D regression).
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@/components/ui/checkbox"');
  });

  it("Task 10F STEP 1: RAW decision wrappers drive Checkbox + Badge on a minimal spec (live Round 2 shape)", () => {
    // The live dogfood run: `fields: []` from the extractor, but
    // gemini-decision-2 decided priority badges (0.986), the toggle
    // checkbox (0.949) and enum badges (0.870) through RAW
    // `{ probability }` wrapper answers. The bare `=== true` reads dropped
    // badge AND checkbox from the install set AND the render.
    const spec = FreeformUiSpecSchema.parse({
      appTitle: "Orion Todo",
      entityName: "todo",
      heading: "Todos",
      inputPlaceholder: "Add a todo",
      submitLabel: "Add",
      emptyStateText: "Nothing here yet.",
      fields: [],
    });
    const tree = buildDecidedUiTree(
      spec,
      {
        rootShell: "centered_card",
        outerSurface: "card",
        maxWidth: "lg",
        hasHeader: true,
        activeRegions: ["form", "list"],
        answers: {
          layout__primary_display: { choice: "checklist" },
          list__has_priority_badges: { probability: 0.986 },
        },
      },
      {
        answers: {
          form__engine: { choice: "react_state" },
          form__input_kind: { choice: "input" },
          form__has_enum_select: { probability: 0.9 },
          list__item_style: { choice: "divider_rows" },
          list__has_toggle_checkbox: { probability: 0.949 },
          list__has_delete_button: { probability: 0.9 },
          list__has_enum_badge: { probability: 0.87 },
          list__has_empty_state: { probability: 0.9 },
        },
      },
    );
    // Install set matches the decisions.
    expect(tree.requiredShadcnComponents).toContain("badge");
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("workspace.tsx", workspace);
    // Import set matches the install set 1:1.
    const imports = emittedUiImports(workspace);
    expect(imports).toContain("badge");
    expect(imports).toContain("checkbox");
    expect(imports).toContain("select");
    for (const name of imports) {
      expect(tree.requiredShadcnComponents).toContain(name);
    }
    // Render set matches too: real <Checkbox>, real <Badge> on the
    // synthesized priority field, plus the toggle handler and done state.
    expect(workspace).toContain("<Checkbox");
    expect(workspace).toContain("<Badge variant=");
    expect(workspace).toContain("{item.priority}");
    expect(workspace).toContain("done: boolean;");
    expect(workspace).toContain("toggleItem");
    // The priority Select renders in the form (decided form + enum field).
    expect(workspace).toContain("Priority_VALUES");
  });

  it("imports EXACTLY the SSOT-derived component set (install ⇄ import lockstep)", () => {
    const shapes: Array<{ pass2: Record<string, unknown>; regions: readonly string[] }> = [
      {
        pass2: {
          form__engine: "react_state",
          form__input_kind: "input",
          form__has_enum_select: true,
          list__has_toggle_checkbox: true,
          list__has_delete_button: true,
          list__has_enum_badge: true,
        },
        regions: ["form", "list"],
      },
      { pass2: { form__engine: "tanstack_form", form__input_kind: "textarea" }, regions: ["form"] },
      { pass2: { table__has_search: true, table__has_selection: true }, regions: ["table"] },
      {
        pass2: { list__has_toggle_checkbox: true, list__has_empty_state: true },
        regions: ["filter_tabs", "list", "stats_bar"],
      },
      { pass2: {}, regions: [] },
    ];
    for (const shape of shapes) {
      const tree = treeWith(shape.pass2, { activeRegions: shape.regions as never });
      const vfs = createVfs();
      emitDecidedUiTree(tree, vfs);
      const workspace = vfs.readFile("src/components/todo-workspace.tsx");
      assertParses("workspace.tsx", workspace);
      // Every emitted ui import is IN the install set (no missing component).
      const imports = emittedUiImports(workspace);
      for (const name of imports) {
        expect(tree.requiredShadcnComponents).toContain(name);
      }
      // Every installed component is actually imported (no dead installs).
      for (const required of tree.requiredShadcnComponents) {
        expect(imports).toContain(required);
      }
    }
  });

  it("emits zero unused imports across every decided shape", () => {
    const shapes: Array<Record<string, unknown>> = [
      { form__engine: "react_state", list__has_toggle_checkbox: true },
      { form__engine: "tanstack_form" },
      {},
    ];
    for (const pass2 of shapes) {
      const tree = treeWith(pass2, {
        activeRegions: pass2["form__engine"] === undefined ? ["list"] : ["form", "list"],
      });
      const vfs = createVfs();
      emitDecidedUiTree(tree, vfs);
      const workspace = vfs.readFile("src/components/todo-workspace.tsx");
      assertParses("workspace.tsx", workspace);
      // Every imported symbol is referenced somewhere in the body.
      for (const match of workspace.matchAll(/import\s+\{([^}]+)\}\s+from/g)) {
        for (const symbol of (match[1] ?? "").split(",")) {
          const name = symbol.trim().replace(/^type\s+/, "");
          if (name === "") continue;
          const usage = workspace.split(match[0]).slice(1).join(match[0]);
          expect(usage).toContain(name.split(/\s+as\s+/)[0]);
        }
      }
    }
  });

  it("never emits @orionstack/* or json-render imports in any file", () => {
    const tree = treeWith({
      form__engine: "react_state",
      list__has_toggle_checkbox: true,
      list__has_delete_button: true,
    });
    const vfs = createVfs();
    for (const path of emitDecidedUiTree(tree, vfs)) {
      const content = vfs.readFile(path);
      expect(content).not.toContain("@orionstack/");
      expect(content).not.toContain("json-render");
    }
  });
});
