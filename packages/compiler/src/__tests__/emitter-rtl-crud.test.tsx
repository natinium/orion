// @vitest-environment jsdom
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AttributeUiTree } from "@orionstack/ai";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emitAttributeUiTree } from "../ast/attribute-grammar-emitter";
import { createVfs } from "../vfs";

/**
 * Task 11G BUG 3 — a REAL React Testing Library CRUD cycle against the
 * EMITTED workspace: the Windows dogfood rendered All/Active/Completed tabs
 * that compared the label "Active" against a "low"|"medium"|"high" enum, so
 * every item was always filtered out ("No tasks yet"). This test proves the
 * emitted filtering/toggling actually works in a DOM: add → visible, filter
 * Completed → hidden, back to All → visible, toggle the Checkbox, filter
 * Completed → visible.
 */

// Generated workspaces live INSIDE the vite root (hidden dot-dir — ignored
// by oxfmt/oxlint/tsconfig/knip) so vitest transforms them; cleaned per test.
const generatedRoot = join(__dirname, "..", "..", ".orion-rtl");
afterEach(() => {
  cleanup();
  for (const entry of rmRecursions.splice(0)) {
    rmSync(entry, { force: true, recursive: true });
  }
});
const rmRecursions: string[] = [];

let runIndex = 0;

/**
 * Emits the todo workspace to a real file inside the vite root and returns
 * the RELATIVE module specifier (dynamic import resolves it from this test
 * module, so vite transforms the emitted TSX).
 */
async function emitTodoWorkspaceToDisk(tree: AttributeUiTree): Promise<string> {
  const vfs = createVfs();
  emitAttributeUiTree(tree, vfs, { projectRoot: "/tmp" });
  const source = vfs.readFile("src/components/todo-workspace.tsx");
  const dir = join(generatedRoot, `run-${runIndex++}`);
  rmRecursions.push(dir);
  mkdirSync(dir, { recursive: true });
  const modulePath = join(dir, "todo-workspace.tsx");
  writeFileSync(modulePath, source, "utf8");
  return relative(__dirname, modulePath);
}

const STATUS_TREE: AttributeUiTree = {
  mode: "path_a",
  entityName: "todo",
  heading: "Tasks",
  inputPlaceholder: "Add a new task...",
  submitLabel: "Add",
  emptyStateText: "No tasks yet.",
  fields: [
    { name: "title", label: "Title", kind: "text" },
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
  selectedShadcnComponents: ["card", "input", "button", "checkbox", "tabs"],
  requiredNpmDeps: [],
  darkMode: "dark",
  themeTokens: {},
  answers: {},
};

describe("emitted workspace RTL CRUD (Task 11G BUG 3)", () => {
  it("add → Completed tab hides → All shows → toggle → Completed tab shows", async () => {
    const modulePath = await emitTodoWorkspaceToDisk(STATUS_TREE);
    const { TodoWorkspace } = await import(modulePath);

    render(<TodoWorkspace />);

    // The status tabs resolve to normalized values with the spec labels —
    // all three triggers exist (the dogfood's broken tabs always filtered
    // everything out).
    expect(screen.getByRole("tab", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Active" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Completed" })).toBeTruthy();

    // 1. Type the primary text and submit.
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Ship Orion" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    // 2. The item renders.
    expect(screen.getByText("Ship Orion")).toBeTruthy();

    // 3. Completed tab filters the not-done item OUT.
    fireEvent.click(screen.getByRole("tab", { name: "Completed" }));
    expect(screen.queryByText("Ship Orion")).toBeNull();
    expect(screen.getByText("No tasks yet.")).toBeTruthy();

    // 4. Back to All — the item is visible again.
    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(screen.getByText("Ship Orion")).toBeTruthy();

    // 5. Toggle the ROW checkbox — Task 11I FIX 4: the creation form no
    // longer renders a redundant "Completed" checkbox (the row toggle owns
    // the boolean), so exactly ONE checkbox exists.
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBe(1);
    fireEvent.click(checkboxes[0] as HTMLElement);

    // 6. Completed tab now SHOWS the toggled item.
    fireEvent.click(screen.getByRole("tab", { name: "Completed" }));
    expect(screen.getByText("Ship Orion")).toBeTruthy();

    // 7. The primary text strikes through once done (11G BUG 2).
    const rowText = screen.getByText("Ship Orion");
    expect(rowText.className).toContain("line-through");

    // 8. Active hides it again.
    fireEvent.click(screen.getByRole("tab", { name: "Active" }));
    expect(screen.queryByText("Ship Orion")).toBeNull();
  });

  it("the emitted status tabs filter on the BOOLEAN field, never on labels", async () => {
    const modulePath = await emitTodoWorkspaceToDisk(STATUS_TREE);
    const source = readFileSync(join(__dirname, modulePath), "utf8");
    // The generated comparator MUST be boolean-driven.
    expect(source).toContain(
      'if (activeFilter === "active") return items.filter((item) => !item.done);',
    );
    expect(source).toContain("return items.filter((item) => Boolean(item.done));");
    // TabsTrigger values are the normalized state keys, not raw labels.
    expect(source).toContain('<TabsTrigger value="completed">Completed</TabsTrigger>');
    expect(source).toContain('<TabsTrigger value="active">Active</TabsTrigger>');
  });
});

describe("emitted workspace hydration-safe persistence (Task 11I FIX 1)", () => {
  it("renders EMPTY on the server exactly like the first client render (zero mismatch)", async () => {
    const modulePath = await emitTodoWorkspaceToDisk(STATUS_TREE);
    const { TodoWorkspace } = await import(modulePath);
    const { renderToString } = await import("react-dom/server");

    // The SSR markup NEVER touches localStorage (window does not exist on
    // the server) and renders the same empty state the first client render
    // produces — the hydration-badge trigger is structurally gone.
    const html = renderToString(<TodoWorkspace />);
    expect(html).toContain("No tasks yet.");
    expect(html).not.toContain("Ship Orion");
    // First client render (before any effect commit) carries the same items.
    expect(html).not.toContain("<li");
  });

  it("loads persisted items inside useEffect and never wipes them on first mount", async () => {
    const modulePath = await emitTodoWorkspaceToDisk(STATUS_TREE);
    const { TodoWorkspace } = await import(modulePath);
    const { unmount } = render(<TodoWorkspace />);
    // Build up state through the UI, then read what the save effect wrote.
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Persisted row" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("Persisted row")).toBeTruthy();
    await waitFor(() => {
      expect(window.localStorage.getItem("orion:tasks:todo:items") ?? "").toContain(
        "Persisted row",
      );
    });
    unmount();

    // A FRESH mount (new app instance on the same port) restores the items.
    const second = render(<TodoWorkspace />);
    expect(screen.getByText("Persisted row")).toBeTruthy();
    second.unmount();
    // And the key is namespaced per app+entity — no shared global bucket.
    const source = readFileSync(join(__dirname, modulePath), "utf8");
    expect(source).toContain('const STORAGE_KEY = "orion:tasks:todo:items";');
    expect(source).not.toContain("loadInitialItems");
  });
});
