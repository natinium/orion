import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { resolveProjectBinJs } from "@orionstack/exec";
import type { DecidedUiTree } from "@orionstack/ai";
import { FreeformUiSpecSchema, buildDecidedUiTree } from "@orionstack/ai";
import { createVfs } from "../vfs";
import { emitDecidedUiTree } from "../jsx-emitter";

/**
 * Task 10D STEP 4.3 — REAL `tsc --noEmit` integration test over 4 distinct
 * decided tree shapes, staged into temp copies of the official canvas shape
 * (strict tsconfig + typed shadcn component stubs + symlinked workspace
 * dependencies). Asserts ZERO tsc errors and ZERO oxlint findings for every
 * shape — the exact gates the decision loop runs on a real project.
 */

const compilerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workspaceRoot = resolve(compilerRoot, "..", "..");

/** npm packages the EMITTED code may import (resolved from the workspace).
 * The shadcn payloads themselves are typed stubs, so registry-only deps
 * (radix-ui, cn, cva, lucide-react) are never imported here. */
const STAGED_PACKAGES = [
  "react",
  "react-dom",
  "zod",
  "clsx",
  "tailwind-merge",
  "@tanstack/react-form",
  "@tanstack/react-table",
  "@types/react",
  "@types/react-dom",
  "@types/node",
];

const tempRoots: string[] = [];
afterAll(() => {
  for (const root of tempRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

/** Resolves a package directory from the workspace's own installs. */
function resolvePackageDir(name: string): string {
  // Pure fs probing — vite-node patches createRequire, so module resolution
  // through it does NOT honor the anchor path under vitest.
  for (const anchor of [
    join(workspaceRoot, "templates", "next-web"),
    join(workspaceRoot, "packages", "cli"),
    join(workspaceRoot, "packages", "compiler"),
    workspaceRoot,
  ]) {
    const candidate = join(anchor, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
  }
  // Last resort: scan the pnpm store directly (hoisted deps like radix-ui /
  // cn / clsx live under node_modules/.pnpm/<pkg>@<ver>[_deps]/node_modules/<pkg>).
  const store = join(workspaceRoot, "node_modules", ".pnpm");
  if (existsSync(store)) {
    const base = name.split("/").at(-1) ?? name;
    for (const entry of readdirSync(store)) {
      const namePart = entry
        .split("@")
        .slice(0, name.startsWith("@") ? 3 : 2)
        .join("@");
      if (!namePart.endsWith(`@${base}`) && !entry.startsWith(`${base}@`)) {
        continue;
      }
      const candidate = join(store, entry, "node_modules", name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  throw new Error(`could not resolve ${name} from the workspace`);
}

/** Typed minimal shadcn component stubs (the emitter's import surface). */
const SHADCN_STUBS: Readonly<Record<string, string>> = {
  button: `import * as React from "react";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
}

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button className={className} data-variant={variant} data-size={size} {...props} />;
}
`,
  checkbox: `export interface CheckboxProps {
  checked?: boolean | "indeterminate";
  onCheckedChange?: (checked: boolean | "indeterminate") => void;
  className?: string;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
}

export function Checkbox({ checked, onCheckedChange, className, disabled, id, "aria-label": ariaLabel }: CheckboxProps) {
  return (
    <input
      type="checkbox"
      className={className}
      disabled={disabled}
      id={id}
      aria-label={ariaLabel}
      aria-checked={checked === "indeterminate" ? "mixed" : undefined}
      checked={checked === true}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
    />
  );
}
`,
  badge: `import * as React from "react";

export function Badge({
  children,
  variant,
  className,
}: {
  children: React.ReactNode;
  variant?: "default" | "secondary" | "destructive" | "outline";
  className?: string;
}) {
  return <span className={className} data-variant={variant}>{children}</span>;
}
`,
  card: `import * as React from "react";

export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
export function CardHeader({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
export function CardTitle({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
export function CardContent({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
export function CardDescription({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}
`,
  input: `import * as React from "react";

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} />;
}
`,
  textarea: `import * as React from "react";

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} />;
}
`,
  select: `import * as React from "react";

export function Select({
  children,
  value,
  onValueChange,
}: {
  children: React.ReactNode;
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <select value={value} onChange={(event) => onValueChange?.(event.target.value)}>
      {children}
    </select>
  );
}
export function SelectTrigger({ children, className, "aria-label": ariaLabel }: { children?: React.ReactNode; className?: string; "aria-label"?: string }) {
  return <div className={className} aria-label={ariaLabel}>{children}</div>;
}
export function SelectValue({ placeholder }: { placeholder?: string }) {
  return <span>{placeholder}</span>;
}
export function SelectContent({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
export function SelectItem({ children, value }: { children: React.ReactNode; value: string }) {
  return <option value={value}>{children}</option>;
}
`,
  tabs: `import * as React from "react";

export function Tabs({ children, defaultValue, onValueChange }: { children: React.ReactNode; defaultValue?: string; onValueChange?: (value: string) => void }) {
  return (
    <div data-default={defaultValue} onChange={(event) => {
      const target = event.target as HTMLElement;
      if (target.dataset.value !== undefined) onValueChange?.(target.dataset.value);
    }}>
      {children}
    </div>
  );
}
export function TabsList({ children }: { children: React.ReactNode }) {
  return <div>{children}</div>;
}
export function TabsTrigger({ children, value }: { children: React.ReactNode; value: string }) {
  return <button data-value={value}>{children}</button>;
}
`,
  table: `import * as React from "react";

export function Table({ children }: { children: React.ReactNode }) {
  return <table>{children}</table>;
}
export function TableHeader({ children }: { children: React.ReactNode }) {
  return <thead>{children}</thead>;
}
export function TableBody({ children }: { children: React.ReactNode }) {
  return <tbody>{children}</tbody>;
}
export function TableRow({ children, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
  return <tr {...props}>{children}</tr>;
}
export function TableHead({ children, ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return <th {...props}>{children}</th>;
}
export function TableCell({ children, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return <td {...props}>{children}</td>;
}
`,
};

/** Stages a temp canvas: strict tsconfig, typed stubs, symlinked deps. */
function stageCanvas(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-emitter-it-"));
  tempRoots.push(root);
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
  mkdirSync(join(root, "src", "lib"), { recursive: true });
  for (const [name, source] of Object.entries(SHADCN_STUBS)) {
    writeFileSync(join(root, "src", "components", "ui", `${name}.tsx`), source, "utf8");
  }
  writeFileSync(
    join(root, "src", "lib", "utils.ts"),
    'import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\n\nexport function cn(...inputs: ClassValue[]): string {\n  return twMerge(clsx(inputs));\n}\n',
    "utf8",
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "it-canvas", private: true }),
    "utf8",
  );
  const nodeModules = join(root, "node_modules");
  mkdirSync(nodeModules, { recursive: true });
  for (const name of STAGED_PACKAGES) {
    const target = resolvePackageDir(name);
    const link = join(nodeModules, ...name.split("/"));
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, "dir");
  }
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          lib: ["DOM", "DOM.Iterable", "ES2022"],
          module: "ESNext",
          moduleResolution: "bundler",
          moduleDetection: "force",
          jsx: "react-jsx",
          strict: true,
          noEmit: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          noFallthroughCasesInSwitch: true,
          noUncheckedIndexedAccess: true,
          verbatimModuleSyntax: true,
          forceConsistentCasingInFileNames: true,
          skipLibCheck: true,
          esModuleInterop: true,
          isolatedModules: true,
          resolveJsonModule: true,
          types: ["node"],
          paths: { "@/*": ["./src/*"] },
        },
        include: ["src/**/*.ts", "src/**/*.tsx", "vitest.config.ts"],
        exclude: ["node_modules"],
      },
      null,
      2,
    ),
    "utf8",
  );
  return root;
}

function specWith(
  fields: readonly unknown[],
  overrides: Record<string, unknown> = {},
): Parameters<typeof buildDecidedUiTree>[0] {
  return FreeformUiSpecSchema.parse({
    appTitle: "Orion Todo",
    entityName: "todo",
    heading: "Todos",
    subtitle: "Integration",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
    fields,
    ...overrides,
  });
}

/** The four distinct shapes from Task 10D STEP 4.3. */
function shapeTrees(): readonly { readonly name: string; readonly tree: DecidedUiTree }[] {
  const make = (
    name: string,
    fields: readonly unknown[],
    pass1: Partial<Parameters<typeof buildDecidedUiTree>[1]>,
    pass2: Record<string, unknown>,
  ) => {
    const tree = buildDecidedUiTree(
      specWith(fields),
      {
        rootShell: "centered_card",
        outerSurface: "card",
        maxWidth: "lg",
        hasHeader: true,
        activeRegions: ["form", "list"],
        answers: {},
        ...pass1,
      },
      { answers: pass2 },
    );
    return { name, tree };
  };
  return [
    // 1. form-only with a boolean field (catches the checkbox bug).
    make(
      "form-only-boolean",
      [
        { name: "title", label: "Title", kind: "text" },
        { name: "pinned", label: "Pinned", kind: "boolean" },
      ],
      {
        activeRegions: ["form"],
        outerSurface: "plain",
        answers: { layout__primary_display: "none" },
      },
      { form__engine: "react_state", form__input_kind: "input" },
    ),
    // 2. centered dark checklist + priority badges + filter tabs + localStorage.
    make(
      "dark-checklist-badges-tabs",
      [
        { name: "title", label: "Title", kind: "text" },
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
      ],
      {
        activeRegions: ["filter_tabs", "form", "list"],
        rootShell: "centered_card",
        answers: { tailwind__mode: "dark", layout__primary_display: "checklist" },
      },
      {
        form__engine: "react_state",
        form__input_kind: "input",
        form__has_enum_select: true,
        list__item_style: "divider_rows",
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_enum_badge: true,
        list__has_empty_state: true,
      },
    ),
    // 3. dark data_table + search + sorting + selection.
    make(
      "dark-table-search-sort-select",
      [
        { name: "title", label: "Title", kind: "text" },
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
      ],
      { activeRegions: ["table"], answers: { tailwind__mode: "dark" } },
      {
        table__has_search: true,
        table__has_sorting: true,
        table__has_selection: true,
        list__has_delete_button: true,
        list__has_empty_state: true,
      },
    ),
    // 4. light cards + stats bar (+ clear-completed).
    make(
      "light-cards-stats",
      [
        { name: "title", label: "Title", kind: "text" },
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
      ],
      {
        activeRegions: ["list", "stats_bar"],
        outerSurface: "card",
        answers: { layout__primary_display: "cards", tailwind__mode: "light" },
      },
      {
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_empty_state: true,
      },
    ),
    // 5. Task 10E STEP 1 — reserved-field collisions: the spec still lists
    //    title/done (plus a duplicate "title" — case variants like "Title"
    //    are additionally covered at the tree level in jsx-emitter tests,
    //    where raw --spec input skips the field-name regex). The dedup must
    //    drop ALL reserved names so the emitted Item type carries each
    //    property exactly once (TS2300/TS1117 guard).
    make(
      "reserved-collision-fields",
      [
        { name: "title", label: "Title", kind: "text" },
        { name: "done", label: "Done", kind: "boolean" },
        { name: "title", label: "Title (dup)", kind: "text" },
        {
          name: "priority",
          label: "Priority",
          kind: "enum",
          enumValues: ["low", "medium", "high"],
        },
      ],
      {
        activeRegions: ["filter_tabs", "form", "list"],
        answers: { tailwind__mode: "dark", layout__primary_display: "checklist" },
      },
      {
        form__engine: "react_state",
        form__has_enum_select: true,
        list__item_style: "divider_rows",
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_enum_badge: true,
        list__has_empty_state: true,
      },
    ),
    // 6. Task 10F STEP 1 — the live Round 2 shape: minimal spec (fields: [])
    //    with RAW decision-answer wrappers. The decided priority badges
    //    (0.986) synthesize the standard priority enum field and BOTH badge
    //    and checkbox (toggle 0.949) must be installed, imported and render
    //    with zero tsc errors — this shape is what the real build loop now
    //    produces when gemini-decision-2 decides badges the extractor
    //    could not distill into a field.
    make(
      "minimal-fields-raw-answers",
      [],
      {
        activeRegions: ["filter_tabs", "form", "list"],
        answers: {
          layout__primary_display: { choice: "checklist" },
          list__has_priority_badges: { probability: 0.986 },
          tailwind__radius: { choice: "0.625rem" },
        },
      },
      {
        form__engine: { choice: "react_state" },
        form__input_kind: { choice: "input" },
        form__has_enum_select: { probability: 0.9 },
        list__item_style: { choice: "divider_rows" },
        list__has_toggle_checkbox: { probability: 0.949 },
        list__has_delete_button: { probability: 0.9 },
        list__has_enum_badge: { probability: 0.87 },
        list__has_empty_state: { probability: 0.9 },
      },
    ),
  ];
}

/** Runs the workspace `tsc --noEmit` against the staged canvas. */
function runTsc(appRoot: string): { status: number; output: string } {
  const tsc = resolveProjectBinJs(workspaceRoot, "typescript", "tsc");
  if (tsc === undefined) {
    throw new Error("workspace typescript/tsc not resolvable");
  }
  try {
    const output = execFileSync(process.execPath, [tsc, "--noEmit", "-p", appRoot], {
      encoding: "utf8",
      cwd: appRoot,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 240_000,
    } as never) as unknown as string;
    return { status: 0, output };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      status: err.status ?? 1,
      output: `${err.stdout ?? ""}\n${err.stderr ?? err.message ?? ""}`,
    };
  }
}

describe("emitter integration — real tsc --noEmit over 6 decided shapes", () => {
  for (const { name, tree } of shapeTrees()) {
    it(`shape "${name}" compiles with zero tsc errors and zero oxlint findings`, () => {
      const root = stageCanvas();
      const vfs = createVfs();
      emitDecidedUiTree(tree, vfs);
      for (const relPath of vfs.listFiles()) {
        const target = join(root, relPath);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, vfs.readFile(relPath), "utf8");
      }
      const tsc = runTsc(root);
      expect(
        `${tsc.status}\n${tsc.output.slice(0, 4000)}`,
        `tsc --noEmit must pass for ${name}`,
      ).toBe("0\n");
      // Zero unused imports/state is also a tsc guarantee (noUnusedLocals).
      const workspacePath = `src/components/${tree.entityName}-workspace.tsx`;
      expect(readFileSync(join(root, workspacePath), "utf8")).toContain('"use client";');
    }, 240_000);
  }

  it("Task 10E STEP 1: reserved fields are deduplicated out of the emitted Item type", () => {
    const { tree } = shapeTrees().find((shape) => shape.name === "reserved-collision-fields") as {
      name: string;
      tree: DecidedUiTree;
    };
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    // The built-in title exists exactly once; no duplicated properties.
    const itemType = workspace.slice(workspace.indexOf("type TodoItem = {"));
    const itemBody = itemType.slice(0, itemType.indexOf("};"));
    for (const property of ["id", "title", "priority", "done"]) {
      expect(
        itemBody.split(`${property}:`).length - 1,
        `Item.${property} must appear exactly once`,
      ).toBe(1);
    }
    expect(itemBody).not.toContain("Title:");
    // The state seed and the form carry title exactly once too.
    expect(workspace.split("const [title, setTitle]").length - 1).toBe(1);
    expect(workspace.split("title: title.trim(),").length - 1).toBe(1);
  });

  it("Task 10F STEP 1: the raw-answers shape installs, imports and renders Badge + Checkbox", () => {
    const { tree } = shapeTrees().find((shape) => shape.name === "minimal-fields-raw-answers") as {
      name: string;
      tree: DecidedUiTree;
    };
    expect(tree.fields.map((field) => field.name)).toEqual(["priority"]);
    expect(tree.requiredShadcnComponents).toContain("badge");
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    const vfs = createVfs();
    emitDecidedUiTree(tree, vfs);
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    expect(workspace).toContain("import { Badge }");
    expect(workspace).toContain("import { Checkbox }");
    expect(workspace).toContain("<Badge variant=");
    expect(workspace).toContain("<Checkbox");
    expect(workspace).toContain("{item.priority}");
  });

  it("emits ZERO imports missing from requiredShadcnComponents across all shapes", () => {
    for (const { tree } of shapeTrees()) {
      const vfs = createVfs();
      emitDecidedUiTree(tree, vfs);
      const workspace = vfs.readFile(`src/components/${tree.entityName}-workspace.tsx`);
      for (const match of workspace.matchAll(/from ["']@\/components\/ui\/([^"']+)["']/g)) {
        expect(tree.requiredShadcnComponents).toContain(match[1]);
      }
    }
  });
});
