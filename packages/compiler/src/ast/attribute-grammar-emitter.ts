import type { AttributeUiTree } from "@orionstack/ai";
import type { VirtualFileSystem } from "../vfs";

/**
 * Universal Attribute-Grammar emitter (Task 11C STEP 3, Path A).
 *
 * Consumes the domain-agnostic `AttributeUiTree` and emits clean, standard
 * React TSX driven ENTIRELY by the spec's generic fields and the DECIDED
 * catalog components — zero hardcoded domain concepts:
 *
 * - `src/app/page.tsx` — Server Component rendering the workspace.
 * - `src/components/<entity>-workspace.tsx` — the interactive client
 *   component (carries `"use client"` directly on the defining file), with
 *   shell/surface wrappers, header, generic form (react_state or
 *   TanStack Form), generic filter tabs, the decided collection view
 *   (row_list / TanStack data_table / card_grid), stats bar, and
 *   hydration-safe localStorage persistence.
 * - `src/__tests__/<entity>-workspace.test.tsx` — smoke test.
 *
 * Presentation derives from `tree.selectedShadcnComponents` (checkbox →
 * toggles, badge → enum badges, button → delete actions, select → enum
 * selects) and `tree.fields` (name/label/kind) — the SAME emitter compiles
 * a Todo checklist, an invoice register, or a hotel booking log.
 */

/** Tailwind max-width class per bucket. */
const MAX_WIDTH_CLASS: Record<string, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  full: "max-w-none",
};

/** PascalCase helper. */
function pascalCase(value: string): string {
  return value
    .split(/[-_\s]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** camelCase identifier helper (field names → state/handler names). */
function camelCase(value: string): string {
  const pascal = pascalCase(value);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/** Safe string literal for embedding in emitted source. */
function str(value: string): string {
  return JSON.stringify(value);
}

/** kebab-slug for the namespaced localStorage key (Task 11I FIX 1). */
function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app"
  );
}

/** A resolved filter tab: the STATE value + the display label. */
interface FilterTab {
  readonly label: string;
  readonly value: string;
}

/**
 * Task 11G BUG 3 — how the decided filter tabs ACTUALLY filter. The Windows
 * dogfood rendered All/Active/Completed tabs that compared the LABEL
 * `"Active"` against a `"low"|"medium"|"high"` enum — every item was always
 * filtered out ("No tasks yet"). The plan resolves the comparison target
 * BEFORE emission:
 * - status-state labels + a boolean field → filter on the boolean
 *   (All / `!item[bool]` / `Boolean(item[bool])`);
 * - otherwise an enum field → tabs over the ACTUAL enum values;
 * - anything else → no tabs at all (never emit a broken filter).
 */
type FilterTabPlan =
  | { readonly kind: "none" }
  | { readonly kind: "boolean"; readonly boolField: string; readonly tabs: readonly FilterTab[] }
  | { readonly kind: "enum"; readonly enumField: string; readonly tabs: readonly FilterTab[] };

/** Label families for the status-state tab detection. */
const ACTIVE_TAB_LABEL_RE = /active|open|todo|pending/i;
const COMPLETED_TAB_LABEL_RE = /completed|done|closed|finished/i;

/** Resolves the filter-tab plan for one tree. */
function computeFilterTabPlan(tree: AttributeUiTree): FilterTabPlan {
  const labels = tree.filterLabels;
  if (labels.length === 0) {
    return { kind: "none" };
  }
  const allTab: FilterTab = {
    label: labels.find((label) => label.trim().toLowerCase() === "all") ?? "All",
    value: "all",
  };
  const booleanField = tree.fields.find((field) => field.kind === "boolean");
  const hasActiveLabel = labels.some(
    (label) => label.trim().toLowerCase() !== "all" && ACTIVE_TAB_LABEL_RE.test(label),
  );
  const hasCompletedLabel = labels.some(
    (label) => label.trim().toLowerCase() !== "all" && COMPLETED_TAB_LABEL_RE.test(label),
  );
  if (booleanField !== undefined && hasActiveLabel && hasCompletedLabel) {
    return {
      boolField: booleanField.name,
      kind: "boolean",
      tabs: [
        allTab,
        {
          label: labels.find((label) => ACTIVE_TAB_LABEL_RE.test(label)) ?? "Active",
          value: "active",
        },
        {
          label: labels.find((label) => COMPLETED_TAB_LABEL_RE.test(label)) ?? "Completed",
          value: "completed",
        },
      ],
    };
  }
  const enumField = tree.fields.find(
    (field) => field.kind === "enum" && (field.enumValues?.length ?? 0) > 0,
  );
  if (enumField !== undefined && enumField.enumValues !== undefined) {
    return {
      enumField: enumField.name,
      kind: "enum",
      tabs: [
        allTab,
        ...enumField.enumValues.map((value) => ({
          label:
            labels.find((label) => label.trim().toLowerCase() === value.toLowerCase()) ?? value,
          value,
        })),
      ],
    };
  }
  return { kind: "none" };
}

/** Badge variant for one enum value (11G BUG 2: differentiated severities). */
function badgeVariantFor(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (/high|urgent|critical/.test(normalized)) return "destructive";
  if (/medium|normal/.test(normalized)) return "default";
  return "secondary";
}

/** Module-scope const name for one enum field's badge variant map. */
function badgeVariantConstName(fieldName: string): string {
  return `${pascalCase(fieldName)}BadgeVariant`;
}

/** The has-list of decided components. */
function has(tree: AttributeUiTree, name: string): boolean {
  return tree.selectedShadcnComponents.includes(name);
}

/** Progressive wave stage (Task 10G semantics, preserved for Path A). */
export type EmitWaveStage = "shell" | "form" | "display" | "complete";

/** Options for one emission run. */
export interface EmitAttributeTreeOptions {
  readonly waveStage?: EmitWaveStage;
  /** Project root (read for the canvas presence checks). */
  readonly projectRoot: string;
  /**
   * Task 11J STEP 2 — the progressive HMR wave number (1..3) stamped onto
   * the workspace root element as `data-orion-wave="<k>"` so
   * `waitForHmrWave` can SEE each wave paint in the live browser. The final
   * wave emits clean production TSX (no marker — byte-identical to the
   * atomic emission).
   */
  readonly waveMarker?: number;
  /**
   * Task 12A STEP 3 — brownfield emit paths from ProjectConventions.
   * Defaults keep the greenfield `src/app` + `src/components` + `@/*`
   * layout byte-identical; an existing `app/` + `~/` repo gets its OWN
   * dirs and alias everywhere (page, workspace, ui imports, test).
   */
  readonly paths?: EmitPaths;
  /**
   * Task 12A STEP 3 — the exact page file this slice renders
   * (`<appDir>/page.tsx` for `/`, `<appDir>/orders/page.tsx` for `/orders`).
   */
  readonly pageFile?: string;
}

/** Brownfield-aware emit paths (Task 12A STEP 3). */
export interface EmitPaths {
  /** App Router base dir (`src/app` default). */
  readonly appDir?: string;
  /** Components dir (`src/components` default). */
  readonly componentsDir?: string;
  /** Import alias base (`@` default). */
  readonly alias?: string;
  /** Shared lib dir (`src/lib` default). */
  readonly libDir?: string;
}

/** Emission outcome: the files written into the VFS. */
export interface EmitAttributeTreeResult {
  readonly files: readonly string[];
}

/**
 * Emits the complete Path A workspace into the VFS. `waveStage` composes
 * partial (BUT ALWAYS-COMPILABLE) trees for the progressive live build:
 * shell → +form → +display → complete; the final wave is byte-identical to
 * the atomic emission.
 */
export function emitAttributeUiTree(
  tree: AttributeUiTree,
  vfs: VirtualFileSystem,
  options: EmitAttributeTreeOptions,
): readonly string[] {
  const paths = options.paths ?? {};
  const appDir = paths.appDir ?? "src/app";
  const componentsDir = paths.componentsDir ?? "src/components";
  const alias = paths.alias ?? "@";
  const workspacePath = `${componentsDir}/${tree.entityName}-workspace.tsx`;
  const stage = options.waveStage ?? "complete";

  const workspaceComponent = `${pascalCase(tree.entityName)}Workspace`;
  vfs.writeFile(workspacePath, emitWorkspaceComponent(tree, stage, options.waveMarker));
  if (stage === "shell" || stage === "complete") {
    vfs.writeFile(
      options.pageFile ?? `${appDir}/page.tsx`,
      emitPageComponent(tree, workspaceComponent, componentsDir, alias),
    );
  }
  if (stage === "complete") {
    vfs.writeFile(
      `${appDir.replace(/\bapp$/, "__tests__")}/${tree.entityName}-workspace.test.tsx`,
      emitWorkspaceTest(tree, workspaceComponent, componentsDir),
    );
  }
  const testDir = appDir.replace(/\bapp$/, "__tests__");
  const files = [workspacePath];
  if (stage === "shell" || stage === "complete") {
    files.push(options.pageFile ?? `${appDir}/page.tsx`);
  }
  if (stage === "complete") {
    files.push(`${testDir}/${tree.entityName}-workspace.test.tsx`);
  }
  return files;
}

/** Emits the interactive client workspace component. */
function emitWorkspaceComponent(tree: AttributeUiTree, stage: string, waveMarker?: number): string {
  const workspaceComponent = `${pascalCase(tree.entityName)}Workspace`;
  const W = pascalCase(tree.entityName);
  const Item = `${W}Item`;
  const entity = tree.entityName;
  void entity;

  const enumFields = tree.fields.filter((field) => field.kind === "enum");
  const booleanFields = tree.fields.filter((field) => field.kind === "boolean");
  const textFields = tree.fields.filter((field) => field.kind === "text");
  const showForm = tree.hasForm && stage !== "shell";
  const showDisplay =
    tree.collectionView !== "none" && (stage === "display" || stage === "complete");
  // Task 11G BUG 3: tabs render ONLY when the filter plan can actually
  // filter — decided tabs + labels that match NO field never emit a broken
  // All/Active/Completed row.
  const tabPlan = computeFilterTabPlan(tree);
  const showTabs =
    tree.hasFilterTabs && tabPlan.kind !== "none" && (stage === "display" || stage === "complete");
  const showStats = tree.hasStats && stage === "complete";
  const showFormRegion = showForm;
  const usesClientState = showDisplay || showFormRegion;
  const usesState = usesClientState;
  const usesEffect = usesClientState;
  const usesRef = usesClientState;
  const usesMemo = showDisplay;
  const usesCallback = showFormRegion || showDisplay;
  // Task 11G BUG 2: the decided Card IS the workspace container — every
  // Card JSX/import gate rides ONE flag so a decided-but-unsurfaced Card or
  // a surfaced-but-undecided one can never desync (11D's Checkbox lesson).
  // A card surface WITHOUT the decided component demotes to a bordered
  // panel (the tree expansion enforces this too; the emitter stays safe for
  // hand-built trees).
  const usesCard = has(tree, "card") && tree.surface === "card";
  const surfaceKind = usesCard ? "card" : tree.surface === "card" ? "bordered_panel" : tree.surface;
  const imports: string[] = [];
  const body: string[] = [];

  // ── Imports (exactly the decided components) ──────────────────────────
  const hookNames: string[] = [];
  if (usesState) hookNames.push("useState");
  if (usesEffect) hookNames.push("useEffect");
  if (usesRef) hookNames.push("useRef");
  if (usesMemo) hookNames.push("useMemo");
  if (usesCallback) hookNames.push("useCallback");
  if (hookNames.length > 0) {
    imports.push(`import { ${hookNames.join(", ")} } from "react";`);
  }
  if (usesCard) {
    imports.push(
      tree.subtitle === undefined
        ? 'import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";'
        : 'import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";',
    );
  }
  if (has(tree, "input") && showFormRegion && textFields.length > 0) {
    imports.push('import { Input } from "@/components/ui/input";');
  }
  if (has(tree, "textarea") && showFormRegion && textFields.length > 0) {
    imports.push('import { Textarea } from "@/components/ui/textarea";');
  }
  if (has(tree, "select") && showFormRegion && enumFields.length > 0) {
    imports.push(
      'import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";',
    );
  }
  if (has(tree, "button") && showFormRegion) {
    imports.push('import { Button } from "@/components/ui/button";');
  }
  if (
    has(tree, "checkbox") &&
    ((showFormRegion && tree.formEngine !== "tanstack_form" && booleanFields.length > 0) ||
      (showDisplay && tree.collectionView === "row_list"))
  ) {
    imports.push('import { Checkbox } from "@/components/ui/checkbox";');
  }
  if (
    has(tree, "badge") &&
    showDisplay &&
    enumFields.length > 0 &&
    tree.collectionView === "row_list"
  ) {
    imports.push('import { Badge } from "@/components/ui/badge";');
  }
  if (has(tree, "tabs") && showTabs) {
    imports.push('import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";');
  }
  if (has(tree, "separator")) {
    imports.push('import { Separator } from "@/components/ui/separator";');
  }
  if (tree.formEngine === "tanstack_form" && showFormRegion) {
    imports.push('import { useForm } from "@tanstack/react-form";');
  }
  if (tree.collectionView === "data_table" && showDisplay) {
    imports.push(
      'import { getCoreRowModel, getSortedRowModel, useLegacyTable, type LegacyColumnDef, type LegacyRow } from "@tanstack/react-table/legacy";',
    );
    // SortingState rides the legacy subpath's own declaration files.
    void 0;
  }

  // ── Item type + state ─────────────────────────────────────────────────
  body.push(`export interface ${Item} {`);
  body.push(`  id: string;`);
  for (const field of tree.fields) {
    if (field.kind === "enum") {
      body.push(
        `  ${camelCase(field.name)}: ${field.enumValues?.map((value) => str(value)).join(" | ")};`,
      );
    } else if (field.kind === "boolean") {
      body.push(`  ${camelCase(field.name)}: boolean;`);
    } else {
      body.push(`  ${camelCase(field.name)}: string;`);
    }
  }
  body.push(`}`);
  body.push("");

  const itemStateType = `readonly ${Item}[]`;
  if (usesClientState) {
    // Task 11I FIX 1: the storage key is NAMESPACED per app + entity —
    // two apps reusing the same dev port (3003) must never leak each
    // other's items through one shared `orion-<entity>-items` bucket.
    body.push(`const STORAGE_KEY = ${str(`orion:${slugify(tree.heading)}:${entity}:items`)};`, "");
  }

  // ── Component shell ───────────────────────────────────────────────────
  body.push(`export function ${workspaceComponent}() {`);
  if (usesClientState) {
    // Task 11I FIX 1 — hydration-safe persistence: BOTH the server render
    // AND the first client render produce `[]` (identical markup, zero
    // hydration mismatch), the stored items load INSIDE an effect, and a
    // hasHydrated ref flips only AFTER the save effect is declared so the
    // first mount can never wipe the stored items with the initial `[]`.
    body.push(`  const [items, setItems] = useState<${itemStateType}>([]);`);
    body.push(`  const [draft, setDraft] = useState<Record<string, string>>({});`);
    if (showTabs) {
      body.push(`  const [activeFilter, setActiveFilter] = useState<string>("all");`);
    }
    body.push(`  const hasHydrated = useRef(false);`);

    body.push("");
    body.push(
      `  useEffect(() => {`,
      `    try {`,
      `      const raw = window.localStorage.getItem(STORAGE_KEY);`,
      `      if (raw !== null) {`,
      `        const parsed = JSON.parse(raw) as ${itemStateType};`,
      `        if (Array.isArray(parsed)) setItems(parsed);`,
      `      }`,
      `    } catch {`,
      `      // Corrupted storage starts fresh — never blocks the boot.`,
      `    }`,
      `  }, []);`,
      "",
      `  useEffect(() => {`,
      `    if (!hasHydrated.current) return;`,
      `    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));`,
      `  }, [items]);`,
      "",
      `  useEffect(() => {`,
      `    hasHydrated.current = true;`,
      `  }, []);`,
      "",
    );
  }

  // Draft-field helpers for the generic form.
  if (showFormRegion) {
    body.push(
      `  const updateDraft = useCallback((field: string, value: string) => {`,
      `    setDraft((current) => ({ ...current, [field]: value }));`,
      `  }, []);`,
      "",
    );
  }

  // ── TanStack Form region (form__engine === tanstack_form) ─────────────
  if (tree.formEngine === "tanstack_form" && showFormRegion) {
    body.push(`  const form = useForm({`, `    defaultValues: {`);
    for (const field of tree.fields) {
      body.push(`      ${camelCase(field.name)}: ${field.kind === "boolean" ? "false" : str("")},`);
    }
    body.push(`    },`, `    onSubmit: async ({ value }) => {`);
    body.push(`      setItems((current) => [`);
    body.push(`        ...current,`);
    body.push(`        { id: crypto.randomUUID(),`);
    for (const field of tree.fields) {
      body.push(`          ${camelCase(field.name)}: value.${camelCase(field.name)},`);
    }
    body.push(`        } as ${Item},`);
    body.push(`      ]);`);
    body.push(`      form.reset();`);
    body.push(`    },`, `  });`, "");
  }

  // ── Derived collections ───────────────────────────────────────────────
  if (showDisplay) {
    body.push(`  const filteredItems = useMemo(() => {`);
    if (showTabs && tabPlan.kind === "boolean") {
      body.push(
        `    if (activeFilter === "all") return items;`,
        `    if (activeFilter === "active") return items.filter((item) => !item.${camelCase(tabPlan.boolField)});`,
        `    return items.filter((item) => Boolean(item.${camelCase(tabPlan.boolField)}));`,
      );
    } else if (showTabs && tabPlan.kind === "enum") {
      body.push(
        `    if (activeFilter === "all") return items;`,
        `    return items.filter((item) => item.${camelCase(tabPlan.enumField)} === activeFilter);`,
      );
    } else {
      body.push(`    return items;`);
    }
    body.push(`  }, [items${showTabs ? ", activeFilter" : ""}]);`, "");
  }

  // ── Add handler (react_state engine) ──────────────────────────────────
  if (showFormRegion && tree.formEngine !== "tanstack_form") {
    body.push(`  const addItem = useCallback(() => {`);
    body.push(`    setItems((current) => [`);
    body.push(`      ...current,`);
    body.push(`      { id: crypto.randomUUID(),`);
    for (const field of tree.fields) {
      if (field.kind === "boolean") {
        body.push(`        ${camelCase(field.name)}: draft[${str(field.name)}] === "true",`);
      } else if (field.kind === "enum") {
        const first = field.enumValues?.[0] ?? "";
        body.push(
          `        ${camelCase(field.name)}: (draft[${str(field.name)}] ?? ${str(first)}) as ${Item}[${str(camelCase(field.name))}],`,
        );
      } else {
        body.push(`        ${camelCase(field.name)}: draft[${str(field.name)}] ?? "",`);
      }
    }
    body.push(`      } as ${Item},`);
    body.push(`    ]);`);
    body.push(`    setDraft({});`);
    body.push(`  }, [draft]);`, "");
  }

  // ── Toggle / remove handlers (presentation from DECIDED components) ───
  if (showDisplay && booleanFields.length > 0 && tree.collectionView === "row_list") {
    const firstBoolean = booleanFields[0] as { name: string };
    body.push(`  const toggleBooleanField = useCallback((id: string) => {`);
    body.push(
      `    setItems((current) => current.map((item) => item.id === id ? { ...item, ${camelCase(firstBoolean.name)}: !item.${camelCase(firstBoolean.name)} } : item));`,
    );
    body.push(`  }, []);`, "");
  }
  if (
    showDisplay &&
    has(tree, "button") &&
    (tree.collectionView === "row_list" || tree.collectionView === "data_table")
  ) {
    body.push(
      `  const removeItem = useCallback((id: string) => {`,
      `    setItems((current) => current.filter((item) => item.id !== id));`,
      `  }, []);`,
      "",
    );
  }

  // ── TanStack Table columns (generic, field-driven) ────────────────────
  if (tree.collectionView === "data_table" && showDisplay) {
    body.push(`  const columns = useMemo<LegacyColumnDef<${Item}>[]>(() => [`);
    for (const field of tree.fields) {
      body.push(`    {`);
      body.push(`      accessorKey: ${str(camelCase(field.name))},`);
      body.push(`      header: ${str(field.label)},`);
      body.push(`    },`);
    }
    if (has(tree, "button")) {
      body.push(
        `    {`,
        `      id: "actions",`,
        `      header: "",`,
        `      cell: ({ row }: { row: LegacyRow<${Item}> }) => (`,
        `        <Button variant="ghost" size="sm" onClick={() => removeItem(row.original.id)}>`,
        `          Remove`,
        `        </Button>`,
        `      ),`,
        `    },`,
      );
    }
    body.push(`  ], [removeItem]);`, "");
    body.push(`  const table = useLegacyTable({`);
    body.push(`    data: filteredItems,`, `    columns,`);
    body.push(
      `    getCoreRowModel: getCoreRowModel(),`,
      `    getSortedRowModel: getSortedRowModel(),`,
    );
    body.push(`  });`, "");
  }

  // ── JSX ───────────────────────────────────────────────────────────────
  const shellClass =
    tree.shell === "centered_container"
      ? "mx-auto w-full"
      : tree.shell === "sidebar_workspace"
        ? "flex min-h-screen"
        : "w-full";
  const surfaceOpen =
    surfaceKind === "card"
      ? "<Card>"
      : surfaceKind === "bordered_panel"
        ? '<div className="rounded-lg border">'
        : "<div>";
  const surfaceClose = surfaceKind === "card" ? "</Card>" : "</div>";
  const surfaceHeader =
    tree.hasHeader && surfaceKind === "card"
      ? [
          `      <CardHeader>`,
          `        <CardTitle>${escapeJsx(tree.heading)}</CardTitle>`,
          ...(tree.subtitle === undefined
            ? []
            : [`        <CardDescription>${escapeJsx(tree.subtitle)}</CardDescription>`]),
          `      </CardHeader>`,
        ]
      : [];

  // Task 11G BUG 2: differentiated badge severities — the enum field's
  // values map to destructive/default/secondary at EMIT time; the generated
  // component indexes a module-scope const so every value stays typed.
  const badgeVariantField = enumFields[0];
  const usesBadgeVariant =
    showDisplay &&
    tree.collectionView === "row_list" &&
    badgeVariantField !== undefined &&
    has(tree, "badge");
  if (usesBadgeVariant && badgeVariantField.enumValues !== undefined) {
    const values = [...new Set(badgeVariantField.enumValues)];
    const variantName = badgeVariantConstName(badgeVariantField.name);
    body.push(
      `const ${variantName}: Record<${values.map((value) => str(value)).join(" | ")}, "default" | "secondary" | "destructive"> = {`,
    );
    for (const value of values) {
      body.push(`  ${str(value)}: ${str(badgeVariantFor(value))},`);
    }
    body.push(`};`, "");
  }

  body.push(`  return (`);
  // Task 11J STEP 2: the HMR-settle wave marker — waves 1..3 stamp
  // data-orion-wave onto the root element; the final wave emits clean
  // production TSX (no marker, byte-identical to the atomic emission).
  const waveMarkerAttr =
    stage === "complete" || waveMarker === undefined ? "" : ` data-orion-wave="${waveMarker}"`;
  body.push(
    `    <div className="${shellClass} ${MAX_WIDTH_CLASS[tree.maxWidth] ?? "max-w-lg"} p-6"${waveMarkerAttr}>`,
  );
  body.push(`      ${surfaceOpen}`);
  if (surfaceKind !== "card") {
    body.push(`        <div className="p-4">`);
  }
  if (tree.hasHeader && surfaceKind !== "card") {
    body.push(
      `          <h1 className="text-2xl font-semibold tracking-tight">${escapeJsx(tree.heading)}</h1>`,
    );
    if (tree.subtitle !== undefined) {
      body.push(
        `          <p className="text-sm text-muted-foreground">${escapeJsx(tree.subtitle)}</p>`,
      );
    }
  }
  for (const line of surfaceHeader) {
    body.push(line);
  }
  if (surfaceKind === "card") {
    body.push(`      <CardContent>`);
  }

  // Form region (generic, field-driven).
  if (showFormRegion) {
    body.push(`        <form`);
    body.push(
      `          className="${tree.formLayout === "stacked_col" ? "flex flex-col gap-3" : "flex flex-wrap items-end gap-3"}"`,
    );
    if (tree.formEngine === "tanstack_form") {
      body.push(
        `          onSubmit={(event: { preventDefault(): void }) => {`,
        `            event.preventDefault();`,
        `            void form.handleSubmit();`,
        `          }}`,
        `        >`,
      );
    } else {
      body.push(
        `          onSubmit={(event: { preventDefault(): void }) => {`,
        `            event.preventDefault();`,
        `            addItem();`,
        `          }}`,
        `        >`,
      );
    }
    for (const field of tree.fields) {
      const fieldId = `${entity}-${camelCase(field.name)}`;
      if (field.kind === "enum" && has(tree, "select")) {
        body.push(`          <div className="flex flex-col gap-1">`);
        body.push(
          `            <label htmlFor=${str(fieldId)} className="text-sm font-medium">${escapeJsx(field.label)}</label>`,
        );
        if (tree.formEngine === "tanstack_form") {
          body.push(`            <form.Field name=${str(camelCase(field.name))}>`);
          body.push(`              {(fieldApi) => (`);
        }
        body.push(`            <Select`);
        if (tree.formEngine !== "tanstack_form") {
          body.push(`              value={draft[${str(field.name)}] ?? ""}`);
          body.push(
            `              onValueChange={(value: string) => updateDraft(${str(field.name)}, value)}`,
          );
        }
        body.push(`            >`);
        body.push(`              <SelectTrigger id=${str(fieldId)}>`);
        body.push(`                <SelectValue placeholder=${str(field.label)} />`);
        body.push(`              </SelectTrigger>`);
        body.push(`              <SelectContent>`);
        for (const value of field.enumValues ?? []) {
          body.push(
            `                <SelectItem value=${str(value)}>${escapeJsx(value)}</SelectItem>`,
          );
        }
        body.push(`              </SelectContent>`);
        body.push(`            </Select>`);
        if (tree.formEngine === "tanstack_form") {
          body.push(`              )}`, `            </form.Field>`);
        }
        body.push(`          </div>`);
        continue;
      }
      if (field.kind === "boolean") {
        // Task 11I FIX 4: when the ROW already renders the toggle (row_list
        // + decided Checkbox), the creation form stays CLEAN — a redundant
        // in-form "Completed" checkbox next to the row toggle is noise, and
        // new items simply start not-done. Views WITHOUT a row checkbox
        // (data_table / card_grid) keep the in-form toggle as the only way
        // to set the field.
        if (showDisplay && tree.collectionView === "row_list" && has(tree, "checkbox")) {
          continue;
        }
        if (tree.formEngine === "tanstack_form") {
          // Task 11G BUG 2: a boolean field has NO text input — the row's
          // Checkbox toggle owns it; the TanStack form just carries the
          // default value through onSubmit.
          continue;
        }
        if (has(tree, "checkbox")) {
          body.push(`          <div className="flex items-center gap-2">`);
          body.push(`            <Checkbox`);
          body.push(`              id=${str(fieldId)}`);
          body.push(`              checked={draft[${str(field.name)}] === "true"}`);
          body.push(
            `              onCheckedChange={(checked: boolean | "indeterminate") => updateDraft(${str(field.name)}, checked === true ? "true" : "false")}`,
          );
          body.push(`            />`);
          body.push(
            `            <label htmlFor=${str(fieldId)} className="text-sm font-medium">${escapeJsx(field.label)}</label>`,
          );
          body.push(`          </div>`);
          continue;
        }
        continue;
      }
      // Text field (Input / Textarea by decided component availability).
      const textComponent =
        has(tree, "textarea") &&
        (field.enumValues ?? []).length === 0 &&
        (field.label.toLowerCase().includes("description") ||
          field.label.toLowerCase().includes("notes"))
          ? "Textarea"
          : "Input";
      if (!has(tree, textComponent.toLowerCase() as "input" | "textarea")) {
        continue;
      }
      body.push(`          <div className="flex flex-col gap-1">`);
      body.push(
        `            <label htmlFor=${str(fieldId)} className="text-sm font-medium">${escapeJsx(field.label)}</label>`,
      );
      if (textComponent === "Textarea") {
        body.push(`            <Textarea`);
      } else {
        body.push(`            <Input`);
      }
      body.push(`              id=${str(fieldId)}`);
      body.push(`              value={draft[${str(field.name)}] ?? ""}`);
      body.push(
        `              onChange={(event: { target: { value: string } }) => updateDraft(${str(field.name)}, event.target.value)}`,
      );
      body.push(`              placeholder=${str(tree.inputPlaceholder)}`);
      body.push(`            />`);
      body.push(`          </div>`);
    }
    if (has(tree, "button")) {
      body.push(`          <Button type="submit">${escapeJsx(tree.submitLabel)}</Button>`);
    }
    body.push(`        </form>`);
  }

  // Filter tabs — values come from the RESOLVED plan (11G BUG 3): status
  // tabs carry normalized values ("all" | "active" | "completed") with the
  // spec's labels; enum tabs carry the ACTUAL enum values. `showTabs` is
  // already plan-gated, so a plan always exists here. Task 11I FIX 4: the
  // mt-4 gives the filter bar crisp vertical separation from the Add form.
  if (showTabs) {
    body.push(
      `        <Tabs className="mt-4" value={activeFilter} onValueChange={(value: string) => setActiveFilter(value)}>`,
    );
    body.push(`          <TabsList>`);
    for (const tab of tabPlan.tabs) {
      body.push(
        `            <TabsTrigger value=${str(tab.value)}>${escapeJsx(tab.label)}</TabsTrigger>`,
      );
    }
    body.push(`          </TabsList>`);
    body.push(`        </Tabs>`);
  }

  // Collection region.
  if (showDisplay) {
    if (tree.collectionView === "data_table") {
      body.push(`        <table className="w-full caption-bottom text-sm">`);
      body.push(`          <thead>`);
      body.push(`            {table.getHeaderGroups().map((headerGroup) => (`);
      body.push(`              <tr key={headerGroup.id}>`);
      body.push(`                {headerGroup.headers.map((header) => (`);
      body.push(`                  <th`);
      body.push(`                    key={header.id}`);
      body.push(
        `                    className="h-12 px-4 text-left align-middle font-medium cursor-pointer"`,
      );
      body.push(`                    onClick={header.column.getToggleSortingHandler()}`);
      body.push(`                  >`);
      body.push(`                    {String(header.column.columnDef.header ?? "")}`);
      body.push(`                  </th>`);
      body.push(`                ))}`);
      body.push(`              </tr>`);
      body.push(`            ))}`);
      body.push(`          </thead>`);
      body.push(`          <tbody>`);
      body.push(`            {table.getRowModel().rows.map((row) => (`);
      body.push(`              <tr key={row.id} className="border-b">`);
      body.push(`                {row.getVisibleCells().map((cell) => (`);
      body.push(
        `                  <td key={cell.id} className="p-4 align-middle">{String(cell.renderValue() ?? "")}</td>`,
      );
      body.push(`                ))}`);
      body.push(`              </tr>`);
      body.push(`            ))}`);
      body.push(`          </tbody>`);
      body.push(`        </table>`);
    } else if (tree.collectionView === "card_grid") {
      body.push(`        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">`);
      body.push(`          {filteredItems.map((item) => (`);
      body.push(`            <div key={item.id} className="rounded-lg border p-4">`);
      for (const field of tree.fields) {
        body.push(
          `              <p className="text-sm"><span className="font-medium">${escapeJsx(field.label)}:</span> {String(item.${camelCase(field.name)})}</p>`,
        );
      }
      body.push(`            </div>`);
      body.push(`          ))}`);
      body.push(`        </div>`);
    } else {
      // row_list — divider rows with decided toggles/badges/actions.
      body.push(`        <ul className="flex flex-col">`);
      body.push(`          {filteredItems.map((item) => (`);
      body.push(`            <li key={item.id} className="flex items-center gap-3 py-3">`);
      if (booleanFields.length > 0 && has(tree, "checkbox")) {
        const firstBoolean = booleanFields[0] as { name: string };
        body.push(`              <Checkbox`);
        body.push(`                checked={item.${camelCase(firstBoolean.name)}}`);
        body.push(`                onCheckedChange={(checked: boolean | "indeterminate") => {`);
        body.push(`                  void checked;`);
        body.push(`                  toggleBooleanField(item.id);`);
        body.push(`                }}`);
        body.push(`              />`);
      }
      body.push(`              <div className="flex flex-1 flex-col">`);
      const strikeBoolean = booleanFields[0] as { name: string } | undefined;
      for (const field of textFields) {
        const isPrimary = field === textFields[0];
        // Task 11G BUG 2: the primary text strikes through when the row's
        // completion boolean is true (the decided Checkbox drives it).
        const className =
          isPrimary && strikeBoolean !== undefined
            ? `{item.${camelCase(strikeBoolean.name)} ? "text-sm font-medium line-through text-muted-foreground" : "text-sm font-medium"}`
            : `"text-sm ${isPrimary ? "font-medium" : "text-muted-foreground"}"`;
        body.push(
          `                <span className=${className}>{item.${camelCase(field.name)}}</span>`,
        );
      }
      body.push(`              </div>`);
      if (enumFields.length > 0 && has(tree, "badge")) {
        const firstEnum = enumFields[0] as { name: string };
        body.push(
          `              <Badge variant={${badgeVariantConstName(firstEnum.name)}[item.${camelCase(firstEnum.name)}]}>{item.${camelCase(firstEnum.name)}}</Badge>`,
        );
      }
      if (has(tree, "button")) {
        body.push(
          `              <Button variant="ghost" size="sm" onClick={() => removeItem(item.id)}>`,
        );
        body.push(`                Remove`);
        body.push(`              </Button>`);
      }
      body.push(`            </li>`);
      body.push(`          ))}`);
      body.push(`        </ul>`);
    }
    if (showTabs || tree.emptyStateText !== undefined) {
      body.push(`        {filteredItems.length === 0 ? (`);
      body.push(
        `          <p className="py-6 text-center text-sm text-muted-foreground">${escapeJsx(tree.emptyStateText)}</p>`,
      );
      body.push(`        ) : null}`);
    }
  }

  // Stats bar (counts, generic).
  if (showStats) {
    body.push(`        <div className="flex gap-6 pt-4 text-sm text-muted-foreground">`);
    body.push(`          <span>Total: {items.length}</span>`);
    if (booleanFields.length > 0) {
      const firstBoolean = booleanFields[0] as { name: string; label: string };
      body.push(
        `          <span>${escapeJsx(firstBoolean.label)}: {items.filter((item) => item.${camelCase(firstBoolean.name)}).length}</span>`,
      );
    }
    if (showTabs) {
      body.push(`          <span>Filtered: {filteredItems.length}</span>`);
    }
    body.push(`        </div>`);
  }

  if (surfaceKind === "card") {
    body.push(`      </CardContent>`);
  } else {
    body.push(`        </div>`);
  }
  body.push(`      ${surfaceClose}`);
  body.push(`    </div>`);
  body.push(`  );`);
  body.push(`}`);

  // Task 11D STEP 3: imports MUST derive from actual usage — prune every
  // named specifier that the emitted body never references (the Windows
  // dogfood emitted an unused Checkbox import in a card_grid view shape and
  // oxlint's no-unused-vars failed `orion check`).
  const bodyText = body.join("\n");
  const pruned = imports
    .map((line) => {
      const match = /^import \{([^}]+)\} from ("(?:[^"]+)");$/.exec(line);
      if (match === null) {
        return line;
      }
      const kept = (match[1] ?? "")
        .split(",")
        .map((specifier) => specifier.trim())
        .filter((specifier) => {
          // "type LegacyColumnDef" → the type name is what appears in the
          // body (e.g. `useMemo<LegacyColumnDef<T>[]>) — strip the prefix.
          const raw = specifier.split(" as ")[0]?.trim() ?? specifier;
          const name = raw.replace(/^type /, "");
          return name !== "" && new RegExp(`\\b${name.replace(/[$]/g, "\\$")}\\b`).test(bodyText);
        });
      return kept.length === 0 ? null : `import { ${kept.join(", ")} } from ${match[2]};`;
    })
    .filter((line) => line !== null);

  return [`"use client";`, "", ...sortImports(pruned), "", ...body].join("\n") + "\n";
}

/** Emits the page Server Component. */
function emitPageComponent(
  tree: AttributeUiTree,
  workspaceComponent: string,
  componentsDir = "src/components",
  alias = "@",
): string {
  const importPath = `${alias}/${componentsDir.replace(/^(src\/)?/, "")}/${tree.entityName}-workspace`;
  return [
    `import { ${workspaceComponent} } from ${JSON.stringify(importPath)};`,
    "",
    `export default function Home() {`,
    `  return (`,
    `    <main>`,
    `      <${workspaceComponent} />`,
    `    </main>`,
    `  );`,
    `}`,
    "",
  ].join("\n");
}

/** Emits the workspace smoke test. */
function emitWorkspaceTest(
  tree: AttributeUiTree,
  workspaceComponent: string,
  componentsDir = "src/components",
): string {
  const importPath = `../${componentsDir.replace(/^(src\/)?/, "")}/${tree.entityName}-workspace`;
  return [
    `// Machine-managed by \`orion build\` — regenerated for the compiled`,
    `// workspace. Remove this marker line to own the file by hand.`,
    `import { render } from "@testing-library/react";`,
    `import { describe, expect, it } from "vitest";`,
    `import { ${workspaceComponent} } from ${JSON.stringify(importPath)};`,
    "",
    `describe("${tree.entityName} workspace smoke", () => {`,
    `  it("renders the generated workspace without runtime errors", () => {`,
    `    render(<${workspaceComponent} />);`,
    `    expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0);`,
    `  });`,
    `});`,
    "",
  ].join("\n");
}

/** Sorts import lines (react first, then @/components, then packages). */
function sortImports(imports: readonly string[]): readonly string[] {
  const rank = (line: string): number => {
    if (line.includes('from "react"')) return 0;
    if (line.includes('from "@/')) return 1;
    if (line.includes('from "@tanstack/')) return 2;
    return 3;
  };
  return [...imports].sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
}

/** Escapes JSX text content (braces/angle brackets). */
function escapeJsx(value: string): string {
  return value
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
