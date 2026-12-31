import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import type { AttributeUiTree } from "@orionstack/ai";
import { emitAttributeUiTree } from "../ast/attribute-grammar-emitter";
import { emitPathBSlotSkeleton } from "../ast/path-b-slot-emitter";
import { createVfs, type VirtualFileSystem } from "../vfs";

/**
 * Task 11C STEP 3 — REAL `tsc --noEmit` integration proofs: every emitted
 * shape type-checks with ZERO internal errors, both Path A (generic
 * grammar) and Path B (typed slot skeleton).
 *
 * The scaffold uses AMBIENT type shims for react / react/jsx-runtime /
 * class-variance-authority (the deterministic offline equivalent of
 * @types/react + cva's public surface: useState/useMemo/useEffect/useCallback
 * generics, JSX intrinsics, HTML attribute sets, cva variants) and the REAL
 * installed TanStack v9/v1 declaration files via `paths` — so the emitted
 * TanStack Form/Table wiring is checked against the REAL upstream signatures
 * (their internal `react` imports resolve through the ambient shim).
 */

const COMPILER_ROOT = join(dirname2(fileURLToPath(import.meta.url)), "..", "..", "..");

function dirname2(path: string): string {
  const segments = path.split("/");
  segments.pop();
  return segments.join("/");
}

/** Resolves a real workspace package's entry .d.ts (absolute path). */
function realTypesPath(packageName: string): string {
  const req = createRequire(join(COMPILER_ROOT, "package.json"));
  const pkgJson = req.resolve(`${packageName}/package.json`);
  const pkgRoot = dirname2(pkgJson);
  // TanStack v9/v1 ship their public types at dist/esm/index.d.ts.
  const esm = join(pkgRoot, "dist", "esm", "index.d.ts");
  if (existsSync(esm)) {
    return esm;
  }
  const plain = join(pkgRoot, "dist", "index.d.ts");
  if (existsSync(plain)) {
    return plain;
  }
  return pkgRoot;
}

/** A minimal base scaffold with ambient shims + real TanStack types. */
function scaffold(root: string): void {
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
  mkdirSync(join(root, "src", "lib"), { recursive: true });
  mkdirSync(join(root, "src", "types"), { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          lib: ["DOM", "DOM.Iterable", "ES2022"],
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "react-jsx",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          noUnusedLocals: true,
          verbatimModuleSyntax: false,
          paths: {
            "@/*": ["./src/*"],
            "@tanstack/react-table": [realTypesPath("@tanstack/react-table")],
            "@tanstack/react-table/legacy": [
              realTypesPath("@tanstack/react-table").replace("index.d.ts", "legacy.d.ts"),
            ],
            "@tanstack/react-form": [realTypesPath("@tanstack/react-form")],
          },
        },
        include: ["src/**/*.ts", "src/**/*.tsx", "src/**/*.d.ts"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(root, "src", "types", "react-shim.d.ts"), `${REACT_SHIM}\n`);
  writeFileSync(join(root, "src", "types", "cva-shim.d.ts"), `${CVA_SHIM}\n`);
  writeFileSync(
    join(root, "src", "lib", "utils.ts"),
    'export function cn(...inputs: Array<string | false | null | undefined>): string {\n  return inputs.filter(Boolean).join(" ");\n}\n',
  );
  writeRealComponents(root);
}

const REACT_SHIM = `// Global JSX namespace (the jsx: react-jsx transform resolves intrinsics
// through the global scope when no node_modules types are present).
declare namespace JSX {
    interface Element {}
    interface ElementClass {
      render?: unknown;
    }
    interface ElementAttributesProperty {
      props: unknown;
    }
    interface IntrinsicElements {
      [elem: string]: Record<string, unknown>;
    }
}

declare module "react" {
  export namespace JSX {
    interface Element {}
    interface ElementClass {
      render?: unknown;
    }
    interface ElementAttributesProperty {
      props: unknown;
    }
    interface IntrinsicElements {
      [elem: string]: Record<string, unknown>;
    }
  }
  export type ReactNode = unknown;
  export type ReactElement = unknown;
  export interface HTMLAttributes<T> {
    className?: string;
    id?: string;
    children?: ReactNode;
    onClick?: (event: { preventDefault(): void }) => void;
    onSubmit?: (event: { preventDefault(): void }) => void;
    key?: string | number;
    [extra: string]: unknown;
  }
  export type InputHTMLAttributes<T> = HTMLAttributes<T> & {
    value?: string;
    placeholder?: string;
    onChange?: (event: { target: { value: string } }) => void;
  };
  export type TextareaHTMLAttributes<T> = HTMLAttributes<T> & {
    value?: string;
    placeholder?: string;
    onChange?: (event: { target: { value: string } }) => void;
  };
  export type ButtonHTMLAttributes<T> = HTMLAttributes<T> & {
    type?: "submit" | "button" | "reset";
  };
  export type ThHTMLAttributes<T> = HTMLAttributes<T>;
  export type TdHTMLAttributes<T> = HTMLAttributes<T>;
  export function useState<T>(initial: T | (() => T)): [T, (value: T | ((current: T) => T)) => void];
  export function useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void;
  export function useRef<T>(initial: T): { current: T };
  export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
  export function useCallback<T extends (...args: never[]) => unknown>(
    callback: T,
    deps: readonly unknown[],
  ): T;
  export interface ChangeEvent<T extends HTMLElement = HTMLElement> {
    target: T & { value: string };
  }
}
declare module "@testing-library/react" {
  export function render(ui: unknown): unknown;
  export const screen: {
    getByText(text: string): unknown;
    getByRole(role: string, options?: unknown): unknown;
  };
}
declare module "vitest" {
  export function describe(name: string, fn: () => void): void;
  export function it(name: string, fn: () => void): void;
  export function expect(value: unknown): {
    toBe(expected: unknown): void;
    toBeTruthy(): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    toEqual(expected: unknown): void;
    not: {
      toContain(expected: unknown): void;
      toBe(expected: unknown): void;
    };
  };
}
declare module "react/jsx-runtime" {
  export function jsx(type: unknown, props: unknown, key?: string): unknown;
  export function jsxs(type: unknown, props: unknown, key?: string): unknown;
  export const Fragment: unknown;
  export const jsxDEV: unknown;
}
`;

const CVA_SHIM = `declare module "class-variance-authority" {
  export interface VariantProps<T> {
    [extra: string]: unknown;
  }
  export function cva(base: string, config?: unknown): (props?: unknown) => string;
}
`;

/** Writes realistic upstream-signature component stubs (shadcn v4 shapes). */
function writeRealComponents(root: string): void {
  const ui = join(root, "src", "components", "ui");
  writeComponent(ui, "button", [
    'import * as React from "react"',
    'import { cva, type VariantProps } from "class-variance-authority"',
    "",
    "const buttonVariants = cva(",
    '  "inline-flex items-center justify-center text-sm font-medium",',
    "  {",
    "    variants: {",
    "      variant: {",
    '        default: "bg-primary",',
    '        destructive: "bg-destructive",',
    '        outline: "border border-input",',
    '        secondary: "bg-secondary",',
    '        ghost: "hover:bg-muted",',
    '        link: "underline",',
    "      },",
    "      size: {",
    '        default: "h-9 px-4",',
    '        sm: "h-8 px-3",',
    '        lg: "h-10 px-6",',
    '        icon: "h-9 w-9",',
    "      },",
    "    },",
    '    defaultVariants: { variant: "default", size: "default" },',
    "  },",
    ");",
    "",
    "export interface ButtonProps",
    "  extends React.ButtonHTMLAttributes<HTMLButtonElement>,",
    "    VariantProps<typeof buttonVariants> {}",
    "",
    "export function Button({ className, variant, size, ...props }: ButtonProps) {",
    "  return <button className={buttonVariants({ variant, size })} {...props} />;",
    "}",
  ]);
  writeComponent(ui, "badge", [
    'import * as React from "react"',
    'import { cva, type VariantProps } from "class-variance-authority"',
    "",
    "const badgeVariants = cva(",
    '  "inline-flex items-center rounded-full px-2.5 text-xs font-semibold",',
    "  {",
    "    variants: {",
    "      variant: {",
    '        default: "bg-primary",',
    '        secondary: "bg-secondary",',
    '        destructive: "bg-destructive",',
    '        outline: "border",',
    "      },",
    "    },",
    '    defaultVariants: { variant: "default" },',
    "  },",
    ");",
    "",
    "export function Badge({ className, variant, ...props }: React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof badgeVariants>) {",
    "  return <div className={badgeVariants({ variant })} {...props} />;",
    "}",
  ]);
  writeComponent(ui, "input", [
    'import * as React from "react"',
    "",
    "export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {",
    '  return <input className="flex h-9 w-full rounded-md border" {...props} />;',
    "}",
  ]);
  writeComponent(ui, "textarea", [
    'import * as React from "react"',
    "",
    "export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {",
    '  return <textarea className="flex min-h-[60px] w-full rounded-md border" {...props} />;',
    "}",
  ]);
  writeComponent(ui, "checkbox", [
    'import * as React from "react"',
    "",
    "export interface CheckboxProps {",
    "  id?: string;",
    '  checked?: boolean | "indeterminate";',
    '  onCheckedChange?: (checked: boolean | "indeterminate") => void;',
    "}",
    "",
    "export function Checkbox({ checked, onCheckedChange, ...props }: React.HTMLAttributes<HTMLInputElement> & CheckboxProps) {",
    '  return <input type="checkbox" checked={checked === true} onChange={(event: { target: { checked: boolean } }) => onCheckedChange?.(event.target.checked)} {...props} />;',
    "}",
  ]);
  writeComponent(ui, "card", [
    'import * as React from "react"',
    "",
    "export function Card(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div className="rounded-xl border" {...props} />;',
    "}",
    "export function CardHeader(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div className="flex flex-col p-6" {...props} />;',
    "}",
    "export function CardTitle(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div className="font-semibold" {...props} />;',
    "}",
    "export function CardDescription(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div className="text-sm text-muted-foreground" {...props} />;',
    "}",
    "export function CardContent(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div className="p-6" {...props} />;',
    "}",
  ]);
  writeComponent(ui, "tabs", [
    'import * as React from "react"',
    "",
    "export function Tabs({ value, onValueChange, children, ...props }: React.HTMLAttributes<HTMLDivElement> & {",
    "  value?: string;",
    "  onValueChange?: (value: string) => void;",
    "}) {",
    "  return <div data-value={value} {...props}>{children}</div>;",
    "}",
    "export function TabsList(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div role="tablist" {...props} />;',
    "}",
    "export function TabsTrigger({ value, children, ...props }: React.HTMLAttributes<HTMLButtonElement> & { value?: string }) {",
    '  return <button role="tab" data-value={value} {...props}>{children}</button>;',
    "}",
  ]);
  writeComponent(ui, "separator", [
    'import * as React from "react"',
    "",
    "export function Separator(props: React.HTMLAttributes<HTMLDivElement>) {",
    '  return <div role="separator" {...props} />;',
    "}",
  ]);
  writeComponent(ui, "select", [
    'import * as React from "react"',
    "",
    "export function Select({ value, onValueChange, children, ...props }: React.HTMLAttributes<HTMLDivElement> & {",
    "  value?: string;",
    "  onValueChange?: (value: string) => void;",
    "}) {",
    "  return <div data-value={value} {...props}>{children}</div>;",
    "}",
    "export function SelectTrigger({ id, children, ...props }: React.HTMLAttributes<HTMLButtonElement> & { id?: string }) {",
    '  return <button type="button" id={id} {...props}>{children}</button>;',
    "}",
    "export function SelectValue(props: { placeholder?: string }) {",
    '  return <span>{props.placeholder ?? ""}</span>;',
    "}",
    "export function SelectContent(props: React.HTMLAttributes<HTMLDivElement>) {",
    "  return <div {...props} />;",
    "}",
    "export function SelectItem({ value, children, ...props }: React.HTMLAttributes<HTMLDivElement> & { value?: string }) {",
    "  return <div data-value={value} {...props}>{children}</div>;",
    "}",
  ]);
  writeComponent(ui, "table", [
    'import * as React from "react"',
    "",
    "export function Table(props: React.HTMLAttributes<HTMLTableElement>) {",
    "  return <table {...props} />;",
    "}",
    "export function TableHeader(props: React.HTMLAttributes<HTMLTableSectionElement>) {",
    "  return <thead {...props} />;",
    "}",
    "export function TableBody(props: React.HTMLAttributes<HTMLTableSectionElement>) {",
    "  return <tbody {...props} />;",
    "}",
    "export function TableRow(props: React.HTMLAttributes<HTMLTableRowElement>) {",
    "  return <tr {...props} />;",
    "}",
    "export function TableHead(props: React.ThHTMLAttributes<HTMLTableCellElement>) {",
    "  return <th {...props} />;",
    "}",
    "export function TableCell(props: React.TdHTMLAttributes<HTMLTableCellElement>) {",
    "  return <td {...props} />;",
    "}",
  ]);
  writeComponent(ui, "calendar", [
    "export interface CalendarProps {",
    "  selected?: Date;",
    "  onSelect?: (date: Date | undefined) => void;",
    "}",
    "",
    "export function Calendar({ selected }: CalendarProps) {",
    '  return <div data-selected={String(selected ?? "")}>Calendar</div>;',
    "}",
  ]);
  writeComponent(ui, "dialog", [
    'import * as React from "react"',
    "",
    "export function Dialog({ children, ...props }: React.HTMLAttributes<HTMLDivElement> & { open?: boolean }) {",
    "  return <div {...props}>{children}</div>;",
    "}",
    "export function DialogTrigger({ asChild, children, ...props }: React.HTMLAttributes<HTMLButtonElement> & { asChild?: boolean }) {",
    '  return <button type="button" {...props}>{asChild === true ? null : children}</button>;',
    "}",
    "export function DialogContent(props: React.HTMLAttributes<HTMLDivElement>) {",
    "  return <div {...props} />;",
    "}",
    "export function DialogHeader(props: React.HTMLAttributes<HTMLDivElement>) {",
    "  return <div {...props} />;",
    "}",
    "export function DialogTitle(props: React.HTMLAttributes<HTMLDivElement>) {",
    "  return <div {...props} />;",
    "}",
  ]);
}

function writeComponent(root: string, name: string, lines: readonly string[]): void {
  writeFileSync(join(root, `${name}.tsx`), `${lines.join("\n")}\n`);
}

/** Writes the emitted files of a VFS to disk. */
function flushVfsToDisk(vfs: VirtualFileSystem, root: string): void {
  for (const relPath of vfs.listFiles()) {
    const absolute = join(root, relPath);
    mkdirSync(join(absolute, ".."), { recursive: true });
    writeFileSync(absolute, vfs.readFile(relPath));
  }
}

/** Runs `tsc --noEmit` and returns the exit status (TS 7 bin script). */
function tscNoEmit(root: string): { status: number; output: string } {
  const req = createRequire(import.meta.url);
  const pkgJsonPath = req.resolve("typescript/package.json");
  const tscBin = join(dirname2(pkgJsonPath), "bin", "tsc");
  const result = spawnSync(process.execPath, [tscBin, "--noEmit", "-p", root], {
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    output: `${result.stdout}\n${result.stderr}`.slice(-3000),
  };
}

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

describe("AttributeGrammarEmitter — real tsc --noEmit (Task 11C STEP 3)", () => {
  it("Path A row_list (todo checklist) emits tsc-clean TSX", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-emit-a1-"));
    try {
      scaffold(root);
      const vfs = createVfs();
      emitAttributeUiTree(baseTree({}), vfs, { projectRoot: root });
      flushVfsToDisk(vfs, root);
      const result = tscNoEmit(root);
      if (result.status !== 0) {
        console.error("A1-TSC:", result.output);
      }
      expect(result.status).toBe(0);
      expect(result.output).not.toContain("error TS");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("Path A data_table (TanStack Table v9) emits tsc-clean TSX", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-emit-a2-"));
    try {
      scaffold(root);
      const vfs = createVfs();
      emitAttributeUiTree(
        baseTree({
          collectionView: "data_table",
          selectedShadcnComponents: [
            "card",
            "button",
            "input",
            "badge",
            "tabs",
            "checkbox",
            "select",
            "table",
          ],
          requiredNpmDeps: ["@tanstack/react-table"],
        }),
        vfs,
        { projectRoot: root },
      );
      flushVfsToDisk(vfs, root);
      const result = tscNoEmit(root);
      if (result.status !== 0) {
        console.error("A2-TSC:", result.output);
      }
      expect(result.status).toBe(0);
      expect(result.output).not.toContain("error TS");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("Path A card_grid with TanStack Form emits tsc-clean TSX", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-emit-a3-"));
    try {
      scaffold(root);
      const vfs = createVfs();
      emitAttributeUiTree(
        baseTree({
          collectionView: "card_grid",
          formEngine: "tanstack_form",
          formLayout: "stacked_col",
          requiredNpmDeps: ["@tanstack/react-form"],
        }),
        vfs,
        { projectRoot: root },
      );
      flushVfsToDisk(vfs, root);
      const result = tscNoEmit(root);
      if (result.status !== 0) {
        console.error("A3-TSC:", result.output);
      }
      expect(result.status).toBe(0);
      expect(result.output).not.toContain("error TS");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("Path B typed slot skeleton (kanban: calendar/dialog/badge/card) emits tsc-clean TSX", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-emit-b1-"));
    try {
      scaffold(root);
      const vfs = createVfs();
      const tree = baseTree({
        mode: "path_b",
        entityName: "kanban",
        heading: "Board",
        collectionView: "none",
        hasForm: false,
        hasFilterTabs: false,
        hasStats: false,
        fields: [{ name: "title", label: "Title", kind: "text" }],
        filterLabels: [],
        selectedShadcnComponents: ["card", "badge", "calendar", "dialog", "button"],
        pathBReason: "path coverage 0.32 < 0.7",
      });
      emitPathBSlotSkeleton(tree, vfs, root);
      flushVfsToDisk(vfs, root);
      const result = tscNoEmit(root);
      if (result.status !== 0) {
        console.error("B1-TSC:", result.output);
      }
      expect(result.status).toBe(0);
      expect(result.output).not.toContain("error TS");
      const skeleton = vfs.readFile("src/components/kanban-workspace.tsx");
      // Task 11J STEP 4: the DUAL-slot contract.
      expect(skeleton).toContain("ORION_STATE_SLOT_START");
      expect(skeleton).toContain("ORION_STATE_SLOT_END");
      expect(skeleton).toContain("ORION_JSX_SLOT_START");
      expect(skeleton).toContain("ORION_JSX_SLOT_END");
      expect(skeleton).toContain('data-orion-slot="kanban"');
      expect(existsSync(join(root, "src", "components", "kanban-workspace.tsx"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("every final emission is byte-identical across wave stages (Path A)", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-emit-waves-"));
    try {
      scaffold(root);
      const tree = baseTree({});
      const completeVfs = createVfs();
      emitAttributeUiTree(tree, completeVfs, { projectRoot: root });
      const waveVfs = createVfs();
      for (const stage of ["shell", "form", "display", "complete"] as const) {
        emitAttributeUiTree(tree, waveVfs, { projectRoot: root, waveStage: stage });
      }
      expect(waveVfs.listFiles().sort()).toEqual(completeVfs.listFiles().sort());
      for (const path of completeVfs.listFiles()) {
        expect(waveVfs.readFile(path)).toBe(completeVfs.readFile(path));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
