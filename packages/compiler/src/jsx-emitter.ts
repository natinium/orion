import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { DecidedUiTree } from "@orionstack/ai";
import { createVfs, type VirtualFileSystem } from "./vfs";

/**
 * Pure deterministic TSX emitter (Task 10B STEP 4).
 *
 * Translates a validated `DecidedUiTree` into clean, standard, idiomatic
 * Next.js + React 19 + Tailwind v4 code with ZERO `@orionstack/*` imports,
 * ZERO `json-render` imports, and ZERO unused imports — the import set is
 * derived exactly from the features the tree activates, so every emitted
 * file is designed to pass `oxlint --type-aware` and `tsc --noEmit` first
 * try (the loop's hard gates prove it on the real project).
 *
 * Files:
 * - `src/app/page.tsx` — clean Server Component rendering the workspace.
 * - `src/components/<entity>-workspace.tsx` — the interactive client
 *   component (carries `"use client"` directly on the defining file).
 */

/** Real shadcn button cva variants (type-safe clamp for decided variants). */
const BUTTON_VARIANTS = [
  "default",
  "destructive",
  "outline",
  "secondary",
  "ghost",
  "link",
] as const;

/** Real shadcn badge cva variants. */
const BADGE_VARIANTS = ["default", "secondary", "destructive", "outline"] as const;

/** Tailwind max-width class per decided bucket. */
const MAX_WIDTH_CLASS: Record<string, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  full: "max-w-none",
};

/** Clamps a decided variant to the real cva map (never invents values). */
function clampVariant(raw: unknown, allowed: readonly string[], fallback: string): string {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? raw : fallback;
}

/** Pascal-cases the entity identifier for component/type names. */
function pascalCase(value: string): string {
  const parts = value.split(/[^a-zA-Z0-9]+/).filter((part) => part !== "");
  const cased = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  return cased === "" ? "Item" : cased;
}

export interface EmitDecidedUiTreeOptions {
  /** Project `components.json` ui alias (default `@/components/ui`). */
  readonly uiAlias?: string;
  /** Project `components.json` utils alias (default `@/lib/utils`). */
  readonly utilsAlias?: string;
}

/**
 * Emits the decided tree into the VFS and returns the project-relative
 * paths written:
 * - `src/app/page.tsx` (clean Server Component),
 * - `src/components/<entity>-workspace.tsx` (the `"use client"` workspace).
 */
export function emitDecidedUiTree(
  tree: DecidedUiTree,
  vfs: VirtualFileSystem,
  options: EmitDecidedUiTreeOptions = {},
): readonly string[] {
  const uiAlias = options.uiAlias ?? "@/components/ui";
  const utilsAlias = options.utilsAlias ?? "@/lib/utils";
  const entity = tree.entityName;
  const WorkspaceName = `${pascalCase(entity)}Workspace`;
  const workspacePath = `src/components/${entity}-workspace.tsx`;

  vfs.writeFile(
    "src/app/page.tsx",
    `import { ${WorkspaceName} } from "@/components/${entity}-workspace";

export default function Home() {
  return <${WorkspaceName} />;
}
`,
  );
  vfs.writeFile(workspacePath, generateWorkspace(tree, uiAlias, utilsAlias));
  return ["src/app/page.tsx", workspacePath];
}

/** Generates the workspace client component source. */
function generateWorkspace(tree: DecidedUiTree, uiAlias: string, utilsAlias: string): string {
  const entityPascal = pascalCase(tree.entityName);
  const Item = `${entityPascal}Item`;
  const Workspace = `${entityPascal}Workspace`;

  // ── feature flags (single source of truth for imports + JSX) ──────────
  const hasList = tree.regions.some((region) => region.type === "list" || region.type === "table");
  const isTable = tree.regions.some((region) => region.type === "table");
  const hasForm = tree.regions.some((region) => region.type === "form");
  const hasToggle = hasList && tree.componentOptions["list__has_toggle_checkbox"] === true;
  const hasDelete = hasList && tree.componentOptions["list__has_delete_button"] === true;
  const hasEmptyState = hasList && tree.componentOptions["list__has_empty_state"] === true;
  const hasTabs = hasList && tree.regions.some((region) => region.type === "filter_tabs");
  const hasStats = hasList && tree.regions.some((region) => region.type === "stats_bar");
  const needsDone = hasToggle || hasStats || hasTabs;

  const engineRaw = tree.componentOptions["form__engine"];
  const useTanstackForm = hasForm && engineRaw === "tanstack_form";

  const enumFields = tree.fields.filter((field) => field.kind === "enum");
  const textFields = tree.fields.filter((field) => field.kind === "text");
  const booleanFields = tree.fields.filter((field) => field.kind === "boolean");
  const hasEnumField = enumFields.length > 0;
  const hasEnumSelect =
    hasForm && hasEnumField && tree.componentOptions["form__has_enum_select"] !== false;
  const primaryText = textFields[0]?.name ?? "value";
  const hasTextarea = hasForm && tree.componentOptions["form__input_kind"] === "textarea";
  const hasInput = hasForm && !hasTextarea;
  const hasCheckbox = hasToggle;
  const hasBadge =
    hasList && hasEnumField && tree.componentOptions["list__has_enum_badge"] === true;
  const miniCards = hasList && tree.componentOptions["list__item_style"] === "mini_cards";
  const usesCn = miniCards;
  const usesMemo = hasStats || hasTabs || isTable;
  const hasHeader = tree.layout.hasHeader;

  const buttonVariant = clampVariant(
    tree.componentOptions["shadcn__button_variant"],
    BUTTON_VARIANTS,
    "default",
  );
  const badgeVariant = clampVariant(
    tree.componentOptions["shadcn__badge_variant"],
    BADGE_VARIANTS,
    "secondary",
  );

  // ── imports (exactly the used set) ────────────────────────────────────
  // useCallback only when a delete/toggle handler exists; useMemo only when
  // tabs/stats/table derivations exist (unused hooks fail noUnusedLocals).
  const usesCallback = hasDelete || hasToggle;
  const reactImport =
    usesMemo && usesCallback
      ? 'import { useCallback, useMemo, useState } from "react";'
      : usesMemo
        ? 'import { useMemo, useState } from "react";'
        : usesCallback
          ? 'import { useCallback, useState } from "react";'
          : 'import { useState } from "react";';
  const imports: string[] = [reactImport];
  if (useTanstackForm) {
    imports.push('import { useForm } from "@tanstack/react-form";');
    imports.push('import { z } from "zod";');
  }
  if (isTable) {
    imports.push(
      'import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";',
    );
  }
  if (hasBadge) {
    imports.push(`import { Badge } from "${uiAlias}/badge";`);
  }
  if (hasForm || hasDelete) {
    imports.push(`import { Button } from "${uiAlias}/button";`);
  }
  if (hasStats) {
    imports.push(`import { Card, CardContent, CardHeader, CardTitle } from "${uiAlias}/card";`);
  } else if (tree.layout.outerSurface === "card") {
    imports.push(`import { Card } from "${uiAlias}/card";`);
  }
  if (hasCheckbox || (hasForm && booleanFields.length > 0 && !useTanstackForm)) {
    imports.push(`import { Checkbox } from "${uiAlias}/checkbox";`);
  }
  if (hasInput) {
    imports.push(`import { Input } from "${uiAlias}/input";`);
  }
  if (hasEnumSelect) {
    imports.push(
      `import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "${uiAlias}/select";`,
    );
  }
  if (hasTabs) {
    imports.push(`import { Tabs, TabsList, TabsTrigger } from "${uiAlias}/tabs";`);
  }
  if (isTable) {
    imports.push(
      `import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "${uiAlias}/table";`,
    );
  }
  if (hasTextarea) {
    imports.push(`import { Textarea } from "${uiAlias}/textarea";`);
  }
  if (usesCn) {
    imports.push(`import { cn } from "${utilsAlias}";`);
  }

  // ── constants + types ─────────────────────────────────────────────────
  const constBlocks: string[] = [];
  for (const field of enumFields) {
    const values = (field.enumValues ?? ["other"]).map((value) => JSON.stringify(value)).join(", ");
    constBlocks.push(`const ${pascalCase(field.name)}_VALUES = [${values}] as const;`);
  }
  if (hasTabs) {
    constBlocks.push(`const FILTERS = [
  { label: "All", value: "all" },
  { label: "Active", value: "active" },
  { label: "Completed", value: "completed" },
] as const;`);
  }
  const itemFields = [
    "  id: string;",
    ...tree.fields.map(
      (field) => `  ${field.name}: ${field.kind === "boolean" ? "boolean" : "string"};`,
    ),
    ...(needsDone ? ["  done: boolean;"] : []),
  ].join("\n");
  const itemLiteral = [
    "id: crypto.randomUUID(),",
    ...tree.fields.map((field) =>
      useTanstackForm
        ? field.kind === "boolean"
          ? `${field.name}: Boolean(value.${field.name}),`
          : `${field.name}: value.${field.name},`
        : field.kind === "boolean"
          ? `${field.name}: Boolean(${field.name}),`
          : `${field.name}: ${field.name}.trim(),`,
    ),
    ...(needsDone ? ["done: false,"] : []),
  ].join(" ");

  // ── state + handlers ──────────────────────────────────────────────────
  const stateLines: string[] = ["  const [items, setItems] = useState<" + Item + "[]>([]);"];
  if (hasTabs) {
    stateLines.push('  const [filter, setFilter] = useState<string>("all");');
  }
  if (hasForm && !useTanstackForm) {
    for (const field of tree.fields) {
      stateLines.push(
        field.kind === "enum"
          ? `  const [${field.name}, set${pascalCase(field.name)}] = useState<string>(${pascalCase(field.name)}_VALUES[0]);`
          : field.kind === "boolean"
            ? `  const [${field.name}, set${pascalCase(field.name)}] = useState(false);`
            : `  const [${field.name}, set${pascalCase(field.name)}] = useState("");`,
      );
    }
  }
  // removeItem is emitted ONLY when a delete affordance is decided — an
  // unused local fails `tsc --noEmit` (noUnusedLocals) on the canvas.
  if (hasDelete) {
    stateLines.push(`  const removeItem = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);`);
  }
  if (hasToggle) {
    stateLines.push(`  const toggleItem = useCallback((id: string, done: boolean) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, done } : item)));
  }, []);`);
  }
  if (hasTabs) {
    stateLines.push(`  const visibleItems = useMemo(() => {
    if (filter === "all") return items;
    if (filter === "active") return items.filter((item) => !item.done);
    return items.filter((item) => item.done);
  }, [filter, items]);`);
  }
  if (hasStats) {
    stateLines.push(`  const stats = useMemo(
    () => [
      { label: "Total", value: items.length },
      { label: "Active", value: items.filter((item) => !item.done).length },
      { label: "Completed", value: items.filter((item) => item.done).length },
    ],
    [items],
  );`);
  }

  const formStateBlock =
    useTanstackForm && hasForm
      ? `  const formSchema = z.object({
${tree.fields
  .map((field) =>
    field.kind === "text"
      ? `    ${field.name}: z.string().min(1, "Required"),`
      : `    ${field.name}: z.${field.kind === "boolean" ? "boolean()" : "string()"},`,
  )
  .join("\n")}
  });

  const form = useForm({
    defaultValues: {
${tree.fields
  .map((field) =>
    field.kind === "boolean"
      ? `      ${field.name}: false,`
      : field.kind === "enum"
        ? `      ${field.name}: ${pascalCase(field.name)}_VALUES[0],`
        : `      ${field.name}: "",`,
  )
  .join("\n")}
    } as z.infer<typeof formSchema>,
    validators: { onChange: formSchema },
    onSubmit: ({ value }) => {
      setItems((current) => [
        { ${itemLiteral} },
        ...current,
      ]);
      form.reset();
    },
  });`
      : "";

  const submitHandler =
    hasForm && !useTanstackForm
      ? `  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
${textFields.map((field) => `    if (${field.name}.trim() === "") return;`).join("\n")}
    setItems((current) => [
      { ${itemLiteral} },
      ...current,
    ]);
${tree.fields
  .map((field) =>
    field.kind === "enum"
      ? `    set${pascalCase(field.name)}(${pascalCase(field.name)}_VALUES[0]);`
      : field.kind === "boolean"
        ? `    set${pascalCase(field.name)}(false);`
        : `    set${pascalCase(field.name)}("");`,
  )
  .join("\n")}
  }`
      : "";

  // ── table setup ───────────────────────────────────────────────────────
  const tableSetup =
    isTable && hasList
      ? `  const columns = useMemo(() => {
    const columnHelper = createColumnHelper<${Item}>();
    return [
${[
  ...tree.fields.map(
    (field) =>
      `      columnHelper.accessor("${field.name}", { header: ${JSON.stringify(field.label)} }),`,
  ),
  ...(needsDone ? [`      columnHelper.accessor("done", { header: "Done" }),`] : []),
].join("\n")}
    ];
  }, []);

  const table = useReactTable({
    data: ${hasTabs ? "visibleItems" : "items"},
    columns,
    getCoreRowModel: getCoreRowModel(),
  });`
      : "";

  // ── form JSX ──────────────────────────────────────────────────────────
  let formJsx = "";
  if (hasForm) {
    const fieldJsx: string[] = [];
    if (useTanstackForm) {
      for (const field of tree.fields) {
        const label = JSON.stringify(field.label);
        if (field.kind === "enum" && hasEnumSelect) {
          fieldJsx.push(`        <form.Field name="${field.name}">
          {(field) => (
            <Select value={field.state.value} onValueChange={(value) => field.handleChange(value)}>
              <SelectTrigger aria-label={${label}} className="w-40">
                <SelectValue placeholder={${label}} />
              </SelectTrigger>
              <SelectContent>
                {${pascalCase(field.name)}_VALUES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </form.Field>`);
        } else if (field.kind === "boolean") {
          fieldJsx.push(`        <form.Field name="${field.name}">
          {(field) => (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={field.state.value}
                onCheckedChange={(checked) => field.handleChange(checked === true)}
              />
              {${label}}
            </label>
          )}
        </form.Field>`);
        } else {
          const control = hasTextarea
            ? `<Textarea
              name={field.name}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              placeholder=${JSON.stringify(tree.inputPlaceholder)}
            />`
            : `<Input
              name={field.name}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              placeholder=${JSON.stringify(tree.inputPlaceholder)}
            />`;
          fieldJsx.push(`        <form.Field name="${field.name}">
          {(field) => (
            <label className="flex flex-col gap-1 text-sm">
              {${label}}
              ${control}
            </label>
          )}
        </form.Field>`);
        }
      }
      formJsx = `        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
          className="flex flex-col gap-3"
        >
${fieldJsx.join("\n")}
          <Button type="submit" variant="${buttonVariant}">
            ${tree.submitLabel}
          </Button>
        </form>`;
    } else {
      for (const field of tree.fields) {
        const label = JSON.stringify(field.label);
        if (field.kind === "enum" && hasEnumSelect) {
          fieldJsx.push(`        <div className="flex flex-col gap-1 text-sm">
          {${label}}
          <Select value={${field.name}} onValueChange={set${pascalCase(field.name)}}>
            <SelectTrigger aria-label={${label}} className="w-40">
              <SelectValue placeholder={${label}} />
            </SelectTrigger>
            <SelectContent>
              {${pascalCase(field.name)}_VALUES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>`);
        } else if (field.kind === "boolean") {
          fieldJsx.push(`        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={${field.name}}
            onCheckedChange={(checked) => set${pascalCase(field.name)}(checked === true)}
          />
          {${label}}
        </label>`);
        } else {
          const control = hasTextarea
            ? `<Textarea
            value={${field.name}}
            onChange={(event) => set${pascalCase(field.name)}(event.target.value)}
            placeholder=${JSON.stringify(tree.inputPlaceholder)}
          />`
            : `<Input
            value={${field.name}}
            onChange={(event) => set${pascalCase(field.name)}(event.target.value)}
            placeholder=${JSON.stringify(tree.inputPlaceholder)}
          />`;
          fieldJsx.push(`        <label className="flex flex-col gap-1 text-sm">
          {${label}}
          ${control}
        </label>`);
        }
      }
      formJsx = `        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
${fieldJsx.join("\n")}
          <Button type="submit" variant="${buttonVariant}">
            ${tree.submitLabel}
          </Button>
        </form>`;
    }
  }

  // ── list / table JSX ──────────────────────────────────────────────────
  let listJsx = "";
  if (hasList && isTable) {
    listJsx = `        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead key={header.id}>
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  ))}
                  ${hasDelete ? "<TableHead />" : ""}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                  ${
                    hasDelete
                      ? `<TableCell>
                      <Button variant="ghost" size="sm" onClick={() => removeItem(row.original.id)}>
                        Delete
                      </Button>
                      </TableCell>`
                      : ""
                  }
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>`;
  } else if (hasList) {
    const displayField = primaryText;
    const itemChildren: string[] = [];
    if (hasCheckbox) {
      itemChildren.push(`              <Checkbox
                checked={item.done}
                onCheckedChange={(checked) => toggleItem(item.id, checked === true)}
                aria-label="Toggle ${tree.entityName}"
              />`);
    }
    itemChildren.push(
      miniCards
        ? `              <span className={cn("flex-1 text-sm", item.done && "line-through text-muted-foreground")}>
                {item.${displayField}}
              </span>`
        : `              <span className="flex-1 text-sm">
                {item.${displayField}}
              </span>`,
    );
    if (hasBadge) {
      for (const field of enumFields) {
        itemChildren.push(
          `              <Badge variant="${badgeVariant}">{item.${field.name}}</Badge>`,
        );
      }
    }
    if (hasDelete) {
      itemChildren.push(`              <Button variant="ghost" size="sm" onClick={() => removeItem(item.id)}>
                Delete
              </Button>`);
    }
    const itemClass = miniCards
      ? `className="flex items-center gap-3 rounded-md border bg-card p-3 text-card-foreground"`
      : `className="flex items-center gap-3 border-b py-2 last:border-b-0"`;
    listJsx = `        <ul className="flex flex-col gap-2">
          {${hasTabs ? "visibleItems" : "items"}.map((item) => (
            <li key={item.id} ${itemClass}>
${itemChildren.join("\n")}
            </li>
          ))}
        </ul>`;
  }

  const emptyStateJsx =
    hasList && hasEmptyState
      ? `        {${hasTabs ? "visibleItems" : "items"}.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            ${tree.emptyStateText}
          </p>
        ) : null}`
      : "";

  const filterTabsJsx =
    hasTabs && hasList
      ? `        <Tabs defaultValue="all" onValueChange={setFilter}>
          <TabsList>
            {FILTERS.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value}>
                {entry.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>`
      : "";

  const statsJsx =
    hasStats && hasList
      ? `        <div className="grid grid-cols-3 gap-2">
          {stats.map((stat) => (
            <Card key={stat.label}>
              <CardHeader>
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {stat.label}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold">{stat.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>`
      : "";

  // ── layout shell ──────────────────────────────────────────────────────
  const widthClass = MAX_WIDTH_CLASS[tree.layout.maxWidth] ?? "max-w-none";
  const shellOpen =
    tree.layout.rootShell === "split_panel"
      ? `<main className={\`mx-auto grid min-h-svh w-full grid-cols-1 gap-6 px-4 md:grid-cols-2 ${widthClass}\`}>`
      : `<main className={\`mx-auto flex min-h-svh w-full flex-col gap-6 px-4 ${widthClass}\`}>`;
  const outerOpen =
    tree.layout.outerSurface === "card"
      ? "<Card>"
      : tree.layout.outerSurface === "bordered_panel"
        ? '<div className="rounded-lg border">'
        : "<div>";
  const outerClose = tree.layout.outerSurface === "card" ? "</Card>" : "</div>";

  const headerJsx = hasHeader
    ? `          <header className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight">${tree.heading}</h1>
${tree.subtitle === undefined ? "" : `            <p className="text-sm text-muted-foreground">${tree.subtitle}</p>`}
          </header>`
    : "";

  const bodyBlocks = [headerJsx, filterTabsJsx, statsJsx, formJsx, listJsx, emptyStateJsx]
    .filter((block) => block !== "")
    .join("\n");

  const stateBlock = stateLines.join("\n");

  return `"use client";

${imports.join("\n")}

${constBlocks.length > 0 ? `${constBlocks.join("\n\n")}\n\n` : ""}type ${Item} = {
${itemFields}
};

export function ${Workspace}() {
${stateBlock}

${formStateBlock}${formStateBlock === "" ? "" : "\n\n"}${tableSetup}${tableSetup === "" ? "" : "\n\n"}${submitHandler}${submitHandler === "" ? "" : "\n\n"}  return (
    ${shellOpen}
    ${outerOpen}
${bodyBlocks}
    ${outerClose}
    </main>
  );
}
`;
}

/**
 * Merges `requiredNpmDeps` (exact pinned versions) into the project's
 * package.json source. Returns the merged JSON source; the caller stages it
 * via the VFS so guardrails + dry-run apply. Unknown packages throw — the
 * compiler never adds an unpinned dependency.
 */
export function mergeRequiredDependencies(
  currentPackageJson: string,
  requiredDeps: readonly string[],
  pinnedVersions: Readonly<Record<string, string>>,
): string {
  const manifest = JSON.parse(currentPackageJson) as Record<string, unknown>;
  const dependencies = {
    ...((manifest["dependencies"] ?? {}) as Record<string, string>),
  };
  const missing = requiredDeps.filter((name) => dependencies[name] === undefined);
  for (const name of missing) {
    const version = pinnedVersions[name];
    if (version === undefined) {
      throw new OrionError(`No pinned version known for required dependency "${name}".`, {
        code: "CONFIG_INVALID",
        details: { dependency: name },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      });
    }
    dependencies[name] = version;
  }
  const sorted = Object.fromEntries(
    Object.keys(dependencies)
      .sort()
      .map((name) => [name, dependencies[name]]),
  );
  return `${JSON.stringify({ ...manifest, dependencies: sorted }, null, 2)}\n`;
}

/** Creates the standalone VFS the emitter composes into. */
export function createEmitterVfs(): VirtualFileSystem {
  return createVfs();
}
