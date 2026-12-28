import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  dedupeReservedItemFields,
  deriveRequiredShadcnComponents,
  optionBool,
  optionChoice,
  type DecidedUiTree,
} from "@orionstack/ai";
import { createVfs, type VirtualFileSystem } from "./vfs";
import { GENERATED_CANVAS_TEST_MARKER } from "./guardrails/flush";

/**
 * Pure deterministic TSX emitter (Task 10B STEP 4, revised Task 10D STEP 4).
 *
 * Translates a validated `DecidedUiTree` into clean, standard, idiomatic
 * Next.js + React 19 + Tailwind v4 code with ZERO `@orionstack/*` imports,
 * ZERO `json-render` imports, and ZERO unused imports/state — the import set
 * is derived EXACTLY from `deriveRequiredShadcnComponents(tree)` (the single
 * source of truth shared with `buildDecidedUiTree`, Task 10D STEP 4), so the
 * shadcn registry install set and the emitted import set can never drift
 * again (the historical bug: a boolean form field importing
 * `@/components/ui/checkbox` that was never installed).
 *
 * Every emitted handler carries explicit parameter types
 * (`(checked: boolean | "indeterminate")`, `(event: React.ChangeEvent<…>)`),
 * state/handlers are emitted ONLY when rendered, checklists and tables ship
 * complete interactive CRUD (add, toggle, delete, clear-completed, enum
 * badges, filter tabs, hydration-safe `localStorage` persistence), and data
 * tables gain client-side search, click-to-sort columns, and row selection
 * exactly when the decided `table__has_*` flags say so.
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

/**
 * Progressive-wave emission stages (Task 10G STEP 4). Each stage emits a
 * 100%-compilable subset of the decided workspace so a live dev server can
 * paint the app assembling wave-by-wave through HMR:
 * - `shell`: theme/layout shell + header only (wave 1),
 * - `form`: shell + the input form (wave 2),
 * - `display`: form + checklist/table/badges (wave 3),
 * - `complete`: everything (wave 4) — byte-identical to a non-progressive
 *   emission of the same tree.
 */
export type EmitWaveStage = "shell" | "form" | "display" | "complete";

/** Region types each progressive wave may render (deterministic gating). */
function regionsForStage<T extends { readonly type: string }>(
  regions: readonly T[],
  stage: EmitWaveStage,
): readonly T[] {
  if (stage === "complete") {
    return regions;
  }
  if (stage === "shell") {
    return [];
  }
  const allowed = stage === "form" ? ["form"] : ["form", "list", "table"];
  return regions.filter((region) => allowed.includes(region.type));
}

export interface EmitDecidedUiTreeOptions {
  /** Project `components.json` ui alias (default `@/components/ui`). */
  readonly uiAlias?: string;
  /** Project `components.json` utils alias (default `@/lib/utils`). */
  readonly utilsAlias?: string;
  /** Progressive wave stage (default `complete` — the non-progressive shape). */
  readonly waveStage?: EmitWaveStage;
}

/**
 * Emits the decided tree into the VFS and returns the project-relative
 * paths written:
 * - `src/app/page.tsx` (clean Server Component),
 * - `src/components/<entity>-workspace.tsx` (the `"use client"` workspace).
 *
 * Task 10G STEP 4: `options.waveStage` narrows the emitted workspace to the
 * progressive-wave subset (every intermediate wave stays 100% compilable —
 * Turbopack never flashes a broken-import overlay). The `complete` stage
 * emits byte-identical output to a non-progressive emission.
 */
export function emitDecidedUiTree(
  tree: DecidedUiTree,
  vfs: VirtualFileSystem,
  options: EmitDecidedUiTreeOptions = {},
): readonly string[] {
  const uiAlias = options.uiAlias ?? "@/components/ui";
  const utilsAlias = options.utilsAlias ?? "@/lib/utils";
  const stage = options.waveStage ?? "complete";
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
  const waveTree: DecidedUiTree =
    stage === "complete" ? tree : { ...tree, regions: [...regionsForStage(tree.regions, stage)] };
  vfs.writeFile(
    workspacePath,
    generateWorkspace(waveTree, uiAlias, utilsAlias, {
      buildingIndicator: stage === "shell",
    }),
  );
  return ["src/app/page.tsx", workspacePath];
}

/** Generates the workspace client component source. */
function generateWorkspace(
  tree: DecidedUiTree,
  uiAlias: string,
  utilsAlias: string,
  stageOptions: { readonly buildingIndicator?: boolean } = {},
): string {
  const entityPascal = pascalCase(tree.entityName);
  const Item = `${entityPascal}Item`;
  const Workspace = `${entityPascal}Workspace`;

  // ── feature flags (aligned 1:1 with deriveRequiredShadcnComponents) ───
  const regionTypes = new Set(tree.regions.map((region) => region.type));
  const hasForm = regionTypes.has("form");
  const hasList = regionTypes.has("list") || regionTypes.has("table");
  const isTable = regionTypes.has("table");
  const hasTabs = regionTypes.has("filter_tabs");
  const hasStats = regionTypes.has("stats_bar");

  // Task 10E STEP 1: `title` (primary text) is a BUILT-IN item property the
  // emitter manages itself — spec fields describe only EXTRA custom fields.
  // Specs that still list `title`/`done`/`id`/`createdAt` (case-insensitive)
  // are deduplicated so the emitted Item type, seed literals, form inputs and
  // object literals can never carry a duplicate property (TS2300/TS1117).
  const extraFields = dedupeReservedItemFields(tree.fields);
  const enumFields = extraFields.filter((field) => field.kind === "enum");
  const textFields = extraFields.filter((field) => field.kind === "text");
  const hasEnumField = enumFields.length > 0;

  // Task 10F STEP 1: every decided flag is read through the canonical
  // wrapper-aware readers (`{ probability }` / `{ choice }` raw answers OR
  // bare values) — the live dogfood run decided toggle=0.949 / badges=0.986
  // and bare `=== true` comparisons silently dropped Checkbox and Badge.
  // The flag reads here MUST stay aligned 1:1 with
  // `deriveRequiredShadcnComponents` so the install set, the import set and
  // the rendered set can never drift.
  const hasToggle =
    hasList && !isTable && optionBool(tree.componentOptions, "list__has_toggle_checkbox");
  const hasDelete = hasList && optionBool(tree.componentOptions, "list__has_delete_button");
  const hasEmptyState = hasList && optionBool(tree.componentOptions, "list__has_empty_state");
  const hasBadge =
    hasList &&
    hasEnumField &&
    (optionBool(tree.componentOptions, "list__has_enum_badge") ||
      optionBool(tree.componentOptions, "list__has_priority_badges"));
  const hasSearch = isTable && optionBool(tree.componentOptions, "table__has_search");
  const hasSorting = isTable && optionBool(tree.componentOptions, "table__has_sorting");
  const hasSelection = isTable && optionBool(tree.componentOptions, "table__has_selection");
  const miniCards =
    hasList &&
    (optionChoice(tree.componentOptions, "list__item_style") === "mini_cards" ||
      optionChoice(tree.componentOptions, "layout__primary_display") === "cards");
  const hasClearCompleted = hasList && hasToggle && hasStats;
  const hasPersistence = hasList; // hydration-safe localStorage on every item region

  const useTanstackForm =
    hasForm && optionChoice(tree.componentOptions, "form__engine") === "tanstack_form";
  const hasEnumSelect =
    hasForm && hasEnumField && optionBool(tree.componentOptions, "form__has_enum_select", true);
  const hasTextarea =
    hasForm && optionChoice(tree.componentOptions, "form__input_kind") === "textarea";
  const hasHeader = tree.layout.hasHeader;
  const needsDone = hasToggle || hasStats || hasTabs;

  const buttonVariant = clampVariant(
    optionChoice(tree.componentOptions, "shadcn__button_variant"),
    BUTTON_VARIANTS,
    "default",
  );
  const badgeVariant = clampVariant(
    optionChoice(tree.componentOptions, "shadcn__badge_variant"),
    BADGE_VARIANTS,
    "secondary",
  );

  // The single source of truth — imports come from the same derivation the
  // install set used, so an emitted import can never miss its component.
  const derivedComponents = new Set(
    deriveRequiredShadcnComponents({
      regions: tree.regions,
      outerSurface: tree.layout.outerSurface,
      fields: extraFields,
      componentOptions: tree.componentOptions,
    }),
  );

  // ── imports (exactly the used set) ────────────────────────────────────
  // Task 10G STEP 4: the React hooks import is assembled AFTER the state
  // block below — intermediate progressive waves may carry ZERO interactive
  // state (the shell wave renders a static header), and an unused `useState`
  // named import would fail the strict `noUnusedLocals` tsc gate.
  const usesMemo = hasStats || hasTabs || isTable;
  const usesCallback = hasDelete || hasToggle;
  const usesEffect = hasPersistence;
  const imports: string[] = [];
  if (useTanstackForm) {
    imports.push('import { useForm } from "@tanstack/react-form";');
    imports.push('import { z } from "zod";');
  }
  if (isTable) {
    const tableImports = [
      "createColumnHelper",
      "tableFeatures",
      "useTable",
      ...(hasSorting ? ["createSortedRowModel", "rowSortingFeature"] : []),
      ...(hasSorting ? ["type SortingState"] : []),
    ];
    imports.push(`import { ${tableImports.join(", ")} } from "@tanstack/react-table";`);
  }
  if (hasBadge && derivedComponents.has("badge")) {
    imports.push(`import { Badge } from "${uiAlias}/badge";`);
  }
  if (derivedComponents.has("button")) {
    imports.push(`import { Button } from "${uiAlias}/button";`);
  }
  if (derivedComponents.has("card")) {
    imports.push(
      hasStats
        ? `import { Card, CardContent, CardHeader, CardTitle } from "${uiAlias}/card";`
        : `import { Card } from "${uiAlias}/card";`,
    );
  }
  if (derivedComponents.has("checkbox")) {
    imports.push(`import { Checkbox } from "${uiAlias}/checkbox";`);
  }
  if (derivedComponents.has("input") || hasSearch) {
    imports.push(`import { Input } from "${uiAlias}/input";`);
  }
  if (derivedComponents.has("select")) {
    imports.push(
      `import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "${uiAlias}/select";`,
    );
  }
  if (derivedComponents.has("tabs")) {
    imports.push(`import { Tabs, TabsList, TabsTrigger } from "${uiAlias}/tabs";`);
  }
  if (derivedComponents.has("table")) {
    imports.push(
      `import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "${uiAlias}/table";`,
    );
  }
  if (derivedComponents.has("textarea")) {
    imports.push(`import { Textarea } from "${uiAlias}/textarea";`);
  }
  if (miniCards) {
    imports.push(`import { cn } from "${utilsAlias}";`);
  }

  // ── constants + types ─────────────────────────────────────────────────
  const constBlocks: string[] = [];
  if (hasForm && hasEnumSelect) {
    // The VALUES constants are referenced only by the Select rendering path —
    // a table-only app with enum fields would emit an unused const.
    for (const field of enumFields) {
      const values = (field.enumValues ?? ["other"])
        .map((value) => JSON.stringify(value))
        .join(", ");
      constBlocks.push(`const ${pascalCase(field.name)}_VALUES = [${values}] as const;`);
    }
  }
  if (hasTabs) {
    // Task 10G STEP 1b/4: the decided (or mid-loop enriched) filter labels
    // drive the tabs — an Invoice app renders All/Unpaid/Paid while a Todo
    // app renders All/Active/Done. The underlying values stay
    // all/active/completed so the visibility logic stays label-independent.
    const labels = tree.filterLabels ?? [];
    const labelAt = (index: number, fallback: string): string => {
      const raw = labels[index];
      return JSON.stringify(raw !== undefined && raw.trim() !== "" ? raw.trim() : fallback);
    };
    constBlocks.push(`const FILTERS = [
  { label: ${labelAt(0, "All")}, value: "all" },
  { label: ${labelAt(1, "Active")}, value: "active" },
  { label: ${labelAt(2, "Completed")}, value: "completed" },
] as const;`);
  }
  const itemFields = hasList
    ? [
        "  id: string;",
        "  title: string;",
        ...extraFields.map(
          (field) => `  ${field.name}: ${field.kind === "boolean" ? "boolean" : "string"};`,
        ),
        ...(needsDone ? ["  done: boolean;"] : []),
      ].join("\n")
    : "";
  const itemLiteral = [
    "id: crypto.randomUUID(),",
    "title: title.trim(),",
    ...extraFields.map((field) =>
      field.kind === "boolean"
        ? `${field.name}: Boolean(${field.name}),`
        : `${field.name}: ${field.name}.trim(),`,
    ),
    ...(needsDone ? ["done: false,"] : []),
  ].join(" ");

  // ── state + handlers (ONLY what the render reads) ─────────────────────
  const stateLines: string[] = [];
  if (hasList) {
    stateLines.push(`  const [items, setItems] = useState<${Item}[]>([]);
  const [hydrated, setHydrated] = useState(false);`);
    if (hasPersistence) {
      stateLines.push(`  // Hydration-safe persistence: first paint matches the server (empty),
  // then the saved list loads in an effect — no SSR mismatch.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(${JSON.stringify(`orion:${tree.entityName}`)});
      if (raw !== null) {
        setItems(JSON.parse(raw) as ${Item}[]);
      }
    } catch {
      // Corrupt or unavailable storage — start with an empty list.
    }
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    try {
      window.localStorage.setItem(${JSON.stringify(`orion:${tree.entityName}`)}, JSON.stringify(items));
    } catch {
      // Storage unavailable (private mode) — in-memory only.
    }
  }, [hydrated, items]);`);
    }
  }
  if (hasTabs) {
    stateLines.push('  const [filter, setFilter] = useState<string>("all");');
  }
  if (hasForm && !useTanstackForm) {
    stateLines.push('  const [title, setTitle] = useState("");');
    for (const field of extraFields) {
      stateLines.push(
        field.kind === "enum"
          ? `  const [${field.name}, set${pascalCase(field.name)}] = useState<string>(${pascalCase(field.name)}_VALUES[0]);`
          : field.kind === "boolean"
            ? `  const [${field.name}, set${pascalCase(field.name)}] = useState(false);`
            : `  const [${field.name}, set${pascalCase(field.name)}] = useState("");`,
      );
    }
  }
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
  if (hasSearch) {
    stateLines.push('  const [query, setQuery] = useState("");');
  }
  if (hasSorting) {
    stateLines.push("  const [sorting, setSorting] = useState<SortingState>([]);");
  }
  if (hasSelection) {
    stateLines.push("  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());");
  }

  // React hooks import — exactly the used set (Task 10G STEP 4). Computed
  // AFTER the state block so intermediate progressive waves that render no
  // interactive state emit no unused `useState` import.
  const reactParts = [
    ...(usesCallback ? ["useCallback"] : []),
    ...(usesEffect ? ["useEffect"] : []),
    ...(usesMemo ? ["useMemo"] : []),
    ...(stateLines.length > 0 ? ["useState"] : []),
  ];
  if (reactParts.length === 1) {
    imports.unshift(`import { ${reactParts[0]} } from "react";`);
  } else if (reactParts.length > 1) {
    imports.unshift(`import { ${reactParts.join(", ")} } from "react";`);
  }

  const tanstackFormBlock =
    useTanstackForm && hasForm
      ? `  const formSchema = z.object({
    title: z.string().min(1, "Required"),
${extraFields
  .map((field) =>
    field.kind === "text"
      ? `    ${field.name}: z.string().min(1, "Required"),`
      : `    ${field.name}: z.${field.kind === "boolean" ? "boolean()" : "string()"},`,
  )
  .join("\n")}
  });

  const form = useForm({
    defaultValues: {
      title: "",
${extraFields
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
      ${
        hasList
          ? `setItems((current) => [
        {
          id: crypto.randomUUID(),
          title: value.title.trim(),
          ${extraFields.map((field) => `${field.name}: value.${field.name}`).join(", ")},
          ${needsDone ? "done: false," : ""}
        },
        ...current,
      ]);`
          : "// No item region decided — the validated submit simply resets."
      }
      form.reset();
    },
  });`
      : "";

  const plainFormHandler =
    hasForm && !useTanstackForm
      ? `  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (title.trim() === "") return;
${textFields.map((field) => `    if (${field.name}.trim() === "") return;`).join("\n")}
    ${
      hasList
        ? `setItems((current) => [
      { ${itemLiteral} },
      ...current,
    ]);`
        : "// No item region decided — the validated submit simply resets."
    }
    setTitle("");
${extraFields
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
  const searchableFieldNames = [
    "item.title",
    ...extraFields.filter((field) => field.kind !== "boolean").map((field) => `item.${field.name}`),
    "item.id",
  ];
  const tableSetup = !isTable
    ? ""
    : `${
        hasSearch
          ? `  const filteredItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return items;
    return items.filter((item) =>
      [${searchableFieldNames.join(", ")}].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
  }, [items, query]);

`
          : ""
      }  const todoTableFeatures = tableFeatures({
    ${
      hasSorting
        ? `rowSortingFeature,
    sortedRowModel: createSortedRowModel(),`
        : ""
    }
  });

  const todoColumnHelper = createColumnHelper<typeof todoTableFeatures, ${Item}>();
  const columns = useMemo(
    () =>
      todoColumnHelper.columns([
${[
  '        todoColumnHelper.accessor("title", { header: "Title" }),',
  ...extraFields.map((field) =>
    // Task 10H STEP 3: enum columns render the DECIDED priority badges
    // inline (real shadcn Badge) — previously the table path imported
    // Badge but never rendered it, tripping the strict noUnusedLocals
    // tsc gate (TS6133, live style-b compile failure).
    hasBadge && derivedComponents.has("badge") && field.kind === "enum"
      ? `        todoColumnHelper.accessor("${field.name}", {
          header: ${JSON.stringify(field.label)},
          cell: (info) => <Badge variant="${badgeVariant}">{info.getValue<string>()}</Badge>,
        }),`
      : `        todoColumnHelper.accessor("${field.name}", { header: ${JSON.stringify(field.label)} }),`,
  ),
  ...(needsDone ? ['        todoColumnHelper.accessor("done", { header: "Done" }),'] : []),
].join("\n")}
      ]),
    [],
  );

  const table = useTable({
    features: todoTableFeatures,
    data: ${hasTabs ? "visibleItems" : hasSearch ? "filteredItems" : "items"},
    columns,${
      hasSorting
        ? `
    state: { sorting },
    onSortingChange: setSorting,`
        : ""
    }
    getRowId: (row) => row.id,
  });`;

  // ── form JSX ──────────────────────────────────────────────────────────
  let formJsx = "";
  if (hasForm && useTanstackForm) {
    const fieldJsx: string[] = [];
    // The built-in `title` input always leads the form (Task 10E STEP 1).
    fieldJsx.push(`        <form.Field name="title">
          {(field) => (
            <label className="flex flex-col gap-1 text-sm">
              {"Title"}
              ${
                hasTextarea
                  ? `<Textarea
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
                  field.handleChange(event.target.value)
                }
                placeholder=${JSON.stringify(tree.inputPlaceholder)}
              />`
                  : `<Input
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                  field.handleChange(event.target.value)
                }
                placeholder=${JSON.stringify(tree.inputPlaceholder)}
              />`
              }
            </label>
          )}
        </form.Field>`);
    for (const field of extraFields) {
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
                onCheckedChange={(checked: boolean | "indeterminate") =>
                  field.handleChange(checked === true)
                }
              />
              {${label}}
            </label>
          )}
        </form.Field>`);
      } else {
        const control = hasTextarea
          ? `<Textarea
              name="${field.name}"
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
                field.handleChange(event.target.value)
              }
              placeholder=${JSON.stringify(tree.inputPlaceholder)}
            />`
          : `<Input
              name="${field.name}"
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                field.handleChange(event.target.value)
              }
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
  } else if (hasForm) {
    const fieldJsx: string[] = [];
    // The built-in `title` input always leads the form (Task 10E STEP 1).
    fieldJsx.push(
      hasTextarea
        ? `        <label className="flex flex-col gap-1 text-sm">
          {"Title"}
          <Textarea
            value={title}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setTitle(event.target.value)}
            placeholder=${JSON.stringify(tree.inputPlaceholder)}
          />
        </label>`
        : `        <label className="flex flex-col gap-1 text-sm">
          {"Title"}
          <Input
            value={title}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setTitle(event.target.value)}
            placeholder=${JSON.stringify(tree.inputPlaceholder)}
          />
        </label>`,
    );
    for (const field of extraFields) {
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
            onCheckedChange={(checked: boolean | "indeterminate") =>
              set${pascalCase(field.name)}(checked === true)
            }
          />
          {${label}}
        </label>`);
      } else {
        const control = hasTextarea
          ? `<Textarea
            value={${field.name}}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
              set${pascalCase(field.name)}(event.target.value)
            }
            placeholder=${JSON.stringify(tree.inputPlaceholder)}
          />`
          : `<Input
            value={${field.name}}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              set${pascalCase(field.name)}(event.target.value)
            }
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

  // ── list / table JSX ──────────────────────────────────────────────────
  // Task 10H STEP 3: the filter-tabs triggers must reference a REAL element.
  // Radix TabsTrigger always emits `aria-controls` pointing at its
  // auto-generated `<TabsContent>` id — but the decided workspace filters a
  // shared list instead of rendering tab panels, so the referenced id never
  // exists and real-Chromium axe runs fail with a CRITICAL
  // `aria-valid-attr-value` violation (live style-c). The emitter therefore
  // stamps the display container with a stable id and overrides each
  // trigger's `aria-controls` onto it (props spread after radix's computed
  // value wins), keeping the decided shadcn Tabs visuals + keyboard behavior.
  const listRegionId = hasList
    ? `orion-${tree.entityName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-list`
    : "";
  let listJsx = "";
  if (hasList && isTable) {
    const selectionCell = hasSelection
      ? `                  <TableCell>
                    <Checkbox
                      checked={selected.has(row.id)}
                      onCheckedChange={(checked: boolean | "indeterminate") =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked === true) {
                            next.add(row.id);
                          } else {
                            next.delete(row.id);
                          }
                          return next;
                        })
                      }
                      aria-label="Select ${tree.entityName} row"
                    />
                  </TableCell>
`
      : "";
    listJsx = `        <div className="flex flex-col gap-3">
          ${
            hasSearch
              ? `<Input
            value={query}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
            placeholder="Search ${tree.entityName}s"
            className="max-w-xs"
            aria-label="Search ${tree.entityName}s"
          />`
              : ""
          }
          <div className="overflow-hidden rounded-md border"${hasTabs ? ` id={${JSON.stringify(listRegionId)}}` : ""}>
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  ${hasSelection ? '<TableHead className="w-10" />' : ""}
                  {headerGroup.headers.map((header) => (
                    <TableHead
                      key={header.id}${
                        hasSorting
                          ? `
                      onClick={header.column.getToggleSortingHandler()}
                      className="cursor-pointer select-none"`
                          : ""
                      }
                    >
                      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                    </TableHead>
                  ))}
                  ${hasDelete ? "<TableHead />" : ""}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  ${selectionCell}{row.getAllCells().map((cell) => (
                    <TableCell key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                  ${
                    hasDelete
                      ? `<TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeItem(row.original.id)}
                    >
                      Delete
                    </Button>
                  </TableCell>`
                      : ""
                  }
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        </div>`;
  } else if (hasList) {
    // `title` is the built-in primary display property (Task 10E STEP 1).
    const displayField = "title";
    const itemChildren: string[] = [];
    if (hasToggle) {
      itemChildren.push(`              <Checkbox
                checked={item.done}
                onCheckedChange={(checked: boolean | "indeterminate") =>
                  toggleItem(item.id, checked === true)
                }
                aria-label="Toggle ${tree.entityName}"
              />`);
    }
    itemChildren.push(
      miniCards
        ? `              <span
                className={cn(
                  "flex-1 text-sm",
                  item.done && "line-through text-muted-foreground",
                )}
              >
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
      itemChildren.push(`              <Button
                variant="ghost"
                size="sm"
                onClick={() => removeItem(item.id)}
              >
                Delete
              </Button>`);
    }
    const itemClass = miniCards
      ? `className="flex items-center gap-3 rounded-md border bg-card p-3 text-card-foreground"`
      : `className="flex items-center gap-3 border-b py-2 last:border-b-0"`;
    listJsx = `        <ul className="flex flex-col gap-2"${hasTabs ? ` id={${JSON.stringify(listRegionId)}}` : ""}>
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
              <TabsTrigger
                key={entry.value}
                value={entry.value}
                aria-controls={${JSON.stringify(listRegionId)}}
              >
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

  const clearCompletedJsx =
    hasClearCompleted && hasList
      ? `        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setItems((current) => current.filter((item) => !item.done))}
          >
            Clear completed
          </Button>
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

  // Task 10G STEP 4: the shell wave paints a small building indicator so the
  // very first HMR paint visibly announces the live assembly. It exists ONLY
  // in wave 1 — every later wave replaces the file and the final output is
  // byte-identical to the non-progressive emission.
  const buildingIndicatorJsx = stageOptions.buildingIndicator
    ? `          <p className="text-sm text-muted-foreground" data-orion-building="wave-1">
            {"Assembling your workspace — Orion is building live..."}
          </p>`
    : "";

  const bodyBlocks = [
    headerJsx,
    buildingIndicatorJsx,
    filterTabsJsx,
    statsJsx,
    clearCompletedJsx,
    formJsx,
    listJsx,
    emptyStateJsx,
  ]
    .filter((block) => block !== "")
    .join("\n");

  const stateBlock = stateLines.join("\n");
  const blocks = [tanstackFormBlock, tableSetup, plainFormHandler].filter((block) => block !== "");

  return `"use client";

${imports.join("\n")}

${constBlocks.length > 0 ? `${constBlocks.join("\n\n")}\n\n` : ""}${
    itemFields === ""
      ? ""
      : `type ${Item} = {
${itemFields}
};

`
  }export function ${Workspace}() {
${stateBlock}

${blocks.join("\n\n")}  return (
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
 * Generates the machine-managed canvas smoke test for a compiled workspace
 * (Task 10E STEP 3). The file carries {@link GENERATED_CANVAS_TEST_MARKER}
 * content so `orion build` may regenerate it for the new workspace without
 * prompting; `vitest.setup.ts` (overlay) polyfills `ResizeObserver` /
 * `matchMedia` so the REAL Radix `<Select>`/`<Tabs>`/`<Checkbox>` render
 * cleanly under jsdom with zero `ResizeObserver is not defined` errors.
 */
export function generateCanvasSmokeTest(tree: DecidedUiTree): string {
  const Workspace = `${pascalCase(tree.entityName)}Workspace`;
  const headingAssertion = tree.layout.hasHeader
    ? `\n    expect(screen.getByRole("heading", { name: ${JSON.stringify(tree.heading)} })).toBeTruthy();`
    : "";
  return `// ${GENERATED_CANVAS_TEST_MARKER} — regenerated by \`orion build\` for the
// compiled workspace. Remove this marker line to own the file by hand.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ${Workspace} } from "../components/${tree.entityName}-workspace";

describe("${tree.entityName} workspace smoke", () => {
  it("renders the generated workspace without runtime errors", () => {
    render(<${Workspace} />);${headingAssertion}
    expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0);
  });
});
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
