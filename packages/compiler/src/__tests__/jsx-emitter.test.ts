import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import type { DecidedUiTree } from "@orionstack/ai";
import { FreeformUiSpecSchema } from "@orionstack/ai";
import { buildDecidedUiTree } from "@orionstack/ai";
import { createVfs } from "../vfs";
import { emitDecidedUiTree } from "../jsx-emitter";

/**
 * Pure JSX emitter: syntactically valid TSX for every decided shape, "use
 * client" on the defining file, ZERO @orionstack/* / json-render imports,
 * and exactly the imports the emitted code uses.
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
    regionCount: 2,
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
      { activeRegions: ["table"], regionCount: 1 },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@tanstack/react-table"');
    expect(workspace).toContain("useReactTable({");
    expect(workspace).toContain("getCoreRowModel: getCoreRowModel()");
    expect(workspace).toContain('from "@/components/ui/table"');
    expect(workspace).toContain("flexRender");
  });

  it("adds filter tabs + stats and memoizes when those regions are active", () => {
    const tree = treeWith(
      {
        form__engine: "react_state",
        form__input_kind: "input",
        list__item_style: "mini_cards",
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_empty_state: true,
      },
      { activeRegions: ["form", "filter_tabs", "stats_bar", "list"], regionCount: 4 },
    );
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    assertParses("todo-workspace.tsx", workspace);
    expect(workspace).toContain('from "@/components/ui/tabs"');
    expect(workspace).toContain('from "@/components/ui/card"');
    expect(workspace).toContain("const visibleItems = useMemo(");
    expect(workspace).toContain("const stats = useMemo(");
    expect(workspace).toContain('cn("flex-1 text-sm", item.done && "line-through');
    expect(workspace).toContain("FILTERS");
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
        regionCount: pass2["form__engine"] === undefined ? 1 : 2,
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
