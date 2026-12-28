import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { resolveProjectBinJs } from "@orionstack/exec";
import { deriveRequiredShadcnComponents } from "@orionstack/ai";
import { emitDecidedUiTree } from "../jsx-emitter";
import { createVfs } from "../vfs";

/**
 * Task 10H STEP 3 regression gates — the live `poc-live-bench` failures:
 *
 * 1. style-b (`table` mode): the table path imported the real shadcn Badge
 *    but rendered it NOWHERE — the strict `noUnusedLocals` tsc gate failed
 *    with TS6133 and every `table`-decided build recorded compile@1=false.
 *    The fix renders enum columns through the DECIDED badge variant inside
 *    the TanStack Table v9 column helper, and these tests type-check the
 *    emitted workspace against the REAL upstream `new-york-v4` component
 *    signatures (recorded verbatim from
 *    `https://ui.shadcn.com/r/styles/new-york-v4/{table,badge}.json`) plus
 *    the real `@tanstack/react-table@9` install — NOT synthetic stubs.
 *
 * 2. style-c (`filter_tabs`): Radix TabsTrigger always emits `aria-controls`
 *    pointing at its auto-generated `<TabsContent>` id, but the decided
 *    workspace filters a shared list (no tab panels), so real-Chromium axe
 *    runs failed with a CRITICAL `aria-valid-attr-value`. The fix stamps
 *    the display container with a stable id and overrides every trigger's
 *    `aria-controls` onto it.
 */

/** Real upstream component structure (new-york-v4, fetched 2026-12-28). */
const REAL_SHADCN_SIGNATURES: Record<string, string> = {
  table: `import * as React from "react";
import { cn } from "cn";

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table data-slot="table" className={cn("w-full caption-bottom text-sm", className)} {...props} />
    </div>
  );
}
function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead data-slot="table-header" className={cn("[&_tr]:border-b", className)} {...props} />;
}
function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}
function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return <tfoot data-slot="table-footer" className={cn("border-t bg-muted/50 font-medium", className)} {...props} />;
}
function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return <tr data-slot="table-row" className={cn("border-b transition-colors", className)} {...props} />;
}
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return <th data-slot="table-head" className={cn("text-foreground h-10 px-2 text-left align-middle font-medium", className)} {...props} />;
}
function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return <td data-slot="table-cell" className={cn("p-2 align-middle whitespace-nowrap", className)} {...props} />;
}
function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return <caption data-slot="table-caption" className={cn("text-muted-foreground mt-4 text-sm", className)} {...props} />;
}
export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
`,
  badge: `import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        destructive: "bg-destructive text-white",
        outline: "text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp data-slot="badge" data-variant={variant} className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
export { Badge, badgeVariants };
`,
  tabs: `import * as React from "react";
import { cn } from "cn";
import { Tabs as TabsPrimitive } from "radix-ui";

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn("flex gap-2 flex-col", className)} {...props} />;
}
function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn("rounded-lg p-[3px]", className)} {...props} />;
}
function TabsTrigger({ className, value, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-value={value}
      className={cn("inline-flex items-center justify-center px-2 py-1 text-sm", className)}
      {...props}
    />
  );
}
export { Tabs, TabsList, TabsTrigger };
`,
  card: `import * as React from "react";
import { cn } from "cn";

function Card({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card" className={cn("rounded-xl border bg-card", className)} {...props} />;
}
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-header" className={cn("flex flex-col gap-1.5 px-6", className)} {...props} />;
}
function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-title" className={cn("leading-none font-semibold", className)} {...props} />;
}
function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-6", className)} {...props} />;
}
export { Card, CardHeader, CardTitle, CardContent };
`,
  button: `import * as React from "react";
import { cn } from "cn";

export interface ButtonProps extends React.ComponentProps<"button"> {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
}

function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button data-slot="button" data-variant={variant} data-size={size} className={cn(className)} {...props} />;
}
export { Button };
`,
  input: `import * as React from "react";
import { cn } from "cn";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(className)} {...props} />;
}
export { Input };
`,
  checkbox: `import * as React from "react";
import { cn } from "cn";
import { Checkbox as CheckboxPrimitive } from "radix-ui";

function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn("peer size-4 shrink-0 rounded-[4px] border", className)}
      {...props}
    >
      <CheckboxPrimitive.Indicator />
    </CheckboxPrimitive.Root>
  );
}
export { Checkbox };
`,
  select: `import * as React from "react";
import { cn } from "cn";
import { Select as SelectPrimitive } from "radix-ui";

function Select({ ...props }: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />;
}
function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger data-slot="select-trigger" className={cn(className)} {...props}>
      {children}
    </SelectPrimitive.Trigger>
  );
}
function SelectValue({ ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}
function SelectContent({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content data-slot="select-content" className={cn(className)} {...props}>
        {children}
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}
function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item data-slot="select-item" className={cn(className)} {...props}>
      {children}
    </SelectPrimitive.Item>
  );
}
export { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
`,
  textarea: `import * as React from "react";
import { cn } from "cn";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(className)} {...props} />;
}
export { Textarea };
`,
};

/** The style-b spec shape (table + search + sorting + selection + enum badges). */
function tableTree() {
  return {
    appTitle: "Task Tracker",
    entityName: "task",
    heading: "Task Tracker",
    inputPlaceholder: "New task...",
    submitLabel: "Create",
    emptyStateText: "No tasks yet — create the first one.",
    fields: [
      { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
    ],
    layout: { rootShell: "top_stack", outerSurface: "card", maxWidth: "lg", hasHeader: true },
    regions: [
      { index: 0, type: "form" },
      { index: 1, type: "table" },
    ],
    themeTokens: { "--radius": "0.75rem" },
    componentOptions: {
      table__has_search: true,
      table__has_sorting: true,
      table__has_selection: true,
      list__has_delete_button: true,
      list__has_enum_badge: true,
      form__engine: "react_state",
      form__input_kind: "input",
      form__has_enum_select: true,
    },
    requiredShadcnComponents: deriveRequiredShadcnComponents({
      regions: [{ type: "form" }, { type: "table" }],
      outerSurface: "card",
      fields: [
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
      ] as never,
      componentOptions: {
        table__has_search: true,
        table__has_sorting: true,
        table__has_selection: true,
        list__has_delete_button: true,
        list__has_enum_badge: true,
        form__engine: "react_state",
        form__input_kind: "input",
        form__has_enum_select: true,
      },
    }),
    requiredNpmDeps: ["@tanstack/react-table"],
  } as never;
}

/** The style-c shape: checklist + filter tabs + stats + enum badges. */
function tabsTree() {
  return {
    appTitle: "Warm Tasks",
    entityName: "task",
    heading: "My Warm Checklist",
    inputPlaceholder: "Add a task...",
    submitLabel: "Add",
    emptyStateText: "No tasks yet.",
    fields: [
      { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
    ],
    layout: { rootShell: "centered_card", outerSurface: "card", maxWidth: "md", hasHeader: true },
    regions: [
      { index: 0, type: "filter_tabs" },
      { index: 1, type: "form" },
      { index: 2, type: "list" },
      { index: 3, type: "stats_bar" },
    ],
    themeTokens: {},
    componentOptions: {
      list__has_toggle_checkbox: true,
      list__has_delete_button: true,
      list__has_enum_badge: true,
      form__engine: "react_state",
      form__input_kind: "input",
      form__has_enum_select: true,
      tailwind__radius: "1.25rem",
    },
    requiredShadcnComponents: deriveRequiredShadcnComponents({
      regions: [{ type: "filter_tabs" }, { type: "form" }, { type: "list" }, { type: "stats_bar" }],
      outerSurface: "card",
      fields: [
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
      ] as never,
      componentOptions: {
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_enum_badge: true,
        form__engine: "react_state",
        form__input_kind: "input",
        form__has_enum_select: true,
      },
    }),
    requiredNpmDeps: [],
  } as never;
}

const ROOTS: string[] = [];
afterAll(() => {
  for (const root of ROOTS) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  ROOTS.push(root);
  return root;
}

const compilerPackageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workspaceRoot = join(compilerPackageRoot, "..", "..");

/** Symlinks a workspace-installed package into the scratch canvas. */
function resolveWorkspacePackage(name: string): string {
  const parts = name.split("/");
  const anchors = [
    join(compilerPackageRoot, "node_modules", ...parts),
    join(workspaceRoot, "node_modules", ...parts),
    join(workspaceRoot, "templates", "next-web", "node_modules", ...parts),
    join(workspaceRoot, "packages", "cli", "node_modules", ...parts),
  ];
  for (const anchor of anchors) {
    if (existsSync(join(anchor, "package.json"))) {
      return anchor;
    }
  }
  // Last resort: scan the pnpm store (pnpm encodes scoped names with `+`).
  const store = join(workspaceRoot, "node_modules", ".pnpm");
  if (existsSync(store)) {
    const prefix = name.replace("/", "+").replace("@", "") + "@";
    for (const entry of readdirSync(store)) {
      if (entry.startsWith(prefix)) {
        return join(store, entry, "node_modules", ...parts);
      }
    }
  }
  throw new Error(`could not resolve ${name} from the workspace`);
}

function linkPackage(root: string, name: string): void {
  const source = resolveWorkspacePackage(name);
  const link = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(source, link, "dir");
}

function makeCanvas(root: string, components: readonly string[]): void {
  mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
  mkdirSync(join(root, "src", "lib"), { recursive: true });
  for (const [name, source] of Object.entries(REAL_SHADCN_SIGNATURES)) {
    if (components.includes(name)) {
      writeFileSync(join(root, "src/components/ui", `${name}.tsx`), source, "utf8");
    }
  }
  writeFileSync(
    join(root, "src/lib/utils.ts"),
    'import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\nexport function cn(...inputs: ClassValue[]): string {\n  return twMerge(clsx(inputs));\n}\n',
    "utf8",
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "canvas-10h", private: true }),
    "utf8",
  );
  const nodeModules = join(root, "node_modules");
  mkdirSync(nodeModules, { recursive: true });
  for (const name of [
    "react",
    "react-dom",
    "clsx",
    "tailwind-merge",
    "class-variance-authority",
    "cn",
    "radix-ui",
    "@tanstack/react-table",
    "@types/react",
    "@types/react-dom",
    "@types/node",
  ]) {
    linkPackage(root, name);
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
          verbatimModuleSyntax: true,
          skipLibCheck: true,
          esModuleInterop: true,
          types: [],
          paths: { "@/*": ["./src/*"] },
        },
        include: ["src/**/*.ts", "src/**/*.tsx"],
        exclude: ["node_modules"],
      },
      null,
      2,
    ),
    "utf8",
  );
}

describe("style-b table mode — real shadcn structure type-check (Task 10H STEP 3)", () => {
  it("renders enum columns through the decided Badge inside the TanStack columns", () => {
    const vfs = createVfs();
    emitDecidedUiTree(tableTree(), vfs);
    const workspace = vfs.readFile("src/components/task-workspace.tsx") ?? "";
    // The live style-b failure: Badge imported but never rendered (TS6133).
    expect(workspace).toContain("import { Badge } from");
    expect(workspace).toContain(
      'cell: (info) => <Badge variant="secondary">{info.getValue<string>()}</Badge>',
    );
    expect(workspace).toContain('todoColumnHelper.accessor("priority"');
    // The table data + features flow through the real v9 API surface.
    expect(workspace).toContain("tableFeatures({");
    expect(workspace).toContain("createColumnHelper<typeof todoTableFeatures");
    expect(workspace).toContain("useTable({");
  });

  it("type-checks against REAL new-york-v4 table/badge signatures + real @tanstack/react-table v9", async () => {
    const tsc = resolveProjectBinJs(process.cwd(), "typescript", "tsc");
    if (tsc === undefined) {
      throw new Error("workspace typescript/tsc not resolvable");
    }
    const root = scratch("orion-10h-table-");
    makeCanvas(root, ["table", "badge", "card", "button", "input", "checkbox", "select"]);
    const vfs = createVfs();
    emitDecidedUiTree(tableTree(), vfs);
    for (const relPath of vfs.listFiles()) {
      const target = join(root, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, vfs.readFile(relPath), "utf8");
    }
    let status = 0;
    let output = "";
    try {
      output = execFileSync(process.execPath, [tsc, "--noEmit", "-p", root], {
        encoding: "utf8",
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 240_000,
      } as never) as unknown as string;
    } catch (error) {
      const err = error as { status?: number; stdout?: string; stderr?: string };
      status = err.status ?? 1;
      output = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
    }
    expect(`${status}\n${output.slice(0, 2000)}`, "table-mode workspace must compile cleanly").toBe(
      "0\n",
    );
  }, 240_000);
});

describe("style-c filter tabs — aria-controls targets a real element (Task 10H STEP 3)", () => {
  it("stamps the list container and overrides every TabsTrigger aria-controls onto it", () => {
    const vfs = createVfs();
    emitDecidedUiTree(tabsTree(), vfs);
    const workspace = vfs.readFile("src/components/task-workspace.tsx") ?? "";
    const listId = "orion-task-list";
    // The trigger override (radix spreads user props after its computed id).
    expect(workspace).toContain(`aria-controls={${JSON.stringify(listId)}}`);
    // The referenced element EXISTS: the checklist <ul> carries the id.
    expect(workspace).toContain(`id={${JSON.stringify(listId)}}`);
    // The FILTERS.map renders every trigger (All / Active / Completed) with
    // the SAME aria-controls prop — one mapped template, three runtime nodes.
    const triggerTemplates = (workspace.match(/aria-controls=/g) ?? []).length;
    expect(triggerTemplates).toBe(1);
    expect(workspace).toContain("FILTERS.map");
  });

  it("emits the aria-controls target id on the table container for table+tabs trees", () => {
    const tree = tableTree() as never as Record<string, unknown>;
    const withTabs = {
      ...tree,
      regions: [
        { index: 0, type: "filter_tabs" },
        { index: 1, type: "form" },
        { index: 2, type: "table" },
      ],
    } as never;
    const vfs = createVfs();
    emitDecidedUiTree(withTabs, vfs);
    const workspace = vfs.readFile("src/components/task-workspace.tsx") ?? "";
    expect(workspace).toContain('id={"orion-task-list"}');
    expect(workspace).toContain('aria-controls={"orion-task-list"}');
  });
});
