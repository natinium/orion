import type { AttributeUiTree } from "@orionstack/ai";
import type { VirtualFileSystem } from "../vfs";

/**
 * Path B Typed-Slot emitter (Task 11C STEP 3).
 *
 * When the generic grammar does NOT cover the request (`grammar__path_covered`
 * < 0.70 — drag-and-drop kanban boards, canvas drawings, bespoke wizards),
 * Orion still runs the FULL deterministic infrastructure: official `shadcn`
 * recipe install of every decided component + theme tokens + dependency
 * merge — then hands the Master Agent a **100%-`tsc`-clean Typed Slot
 * Skeleton**: the decided components are imported and rendered in a valid
 * placeholder shell, and the creative bespoke UI/logic goes INSIDE the
 * clearly-marked `ORION_SLOT` region.
 */

/** PascalCase helper. */
function pascalCase(value: string): string {
  return value
    .split(/[-_\s]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** One valid, typed usage snippet per component family. */
const PLACEHOLDER_USAGE: Record<string, string> = {
  card: `<Card><CardHeader><CardTitle>Slot</CardTitle></CardHeader><CardContent>…</CardContent></Card>`,
  button: `<Button variant="outline">Action</Button>`,
  badge: `<Badge>status</Badge>`,
  input: `<Input placeholder="…" />`,
  textarea: `<Textarea placeholder="…" />`,
  checkbox: `<Checkbox checked={false} onCheckedChange={(checked: boolean | "indeterminate") => { void checked; }} />`,
  select: `<Select><SelectTrigger><SelectValue placeholder="…" /></SelectTrigger><SelectContent><SelectItem value="one">one</SelectItem></SelectContent></Select>`,
  tabs: `<Tabs defaultValue="one"><TabsList><TabsTrigger value="one">One</TabsTrigger></TabsList></Tabs>`,
  table: `<Table><TableHeader><TableRow><TableHead>Column</TableHead></TableRow></TableHeader></Table>`,
  calendar: `<Calendar />`,
  dialog: `<Dialog><DialogTrigger asChild><Button variant="outline">Open</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>Detail</DialogTitle></DialogHeader></DialogContent></Dialog>`,
  separator: `<Separator />`,
  progress: `<Progress value={0} />`,
  avatar: `<Avatar><AvatarFallback>U</AvatarFallback></Avatar>`,
  skeleton: `<Skeleton className="h-4 w-full" />`,
  switch: `<Switch checked={false} onCheckedChange={(checked: boolean) => { void checked; }} />`,
  slider: `<Slider defaultValue={[0]} />`,
  popover: `<Popover><PopoverTrigger asChild><Button variant="outline">Open</Button></PopoverTrigger></Popover>`,
  tooltip: `<Tooltip><TooltipTrigger asChild><Button variant="outline">?</Button></TooltipTrigger></Tooltip>`,
};

/** The import line per component (matches the real shadcn v4 export map). */
const IMPORTS: Record<string, string> = {
  card: 'import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";',
  button: 'import { Button } from "@/components/ui/button";',
  badge: 'import { Badge } from "@/components/ui/badge";',
  input: 'import { Input } from "@/components/ui/input";',
  textarea: 'import { Textarea } from "@/components/ui/textarea";',
  checkbox: 'import { Checkbox } from "@/components/ui/checkbox";',
  select:
    'import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";',
  tabs: 'import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";',
  table: 'import { Table, TableHeader, TableRow, TableHead } from "@/components/ui/table";',
  calendar: 'import { Calendar } from "@/components/ui/calendar";',
  dialog:
    'import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";',
  separator: 'import { Separator } from "@/components/ui/separator";',
  progress: 'import { Progress } from "@/components/ui/progress";',
  avatar: 'import { Avatar, AvatarFallback } from "@/components/ui/avatar";',
  skeleton: 'import { Skeleton } from "@/components/ui/skeleton";',
  switch: 'import { Switch } from "@/components/ui/switch";',
  slider: 'import { Slider } from "@/components/ui/slider";',
  popover: 'import { Popover, PopoverTrigger } from "@/components/ui/popover";',
  tooltip: 'import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";',
};

/** Props every installed component's placeholder usage requires. */
const EXTRA_IMPORTS: Record<string, readonly string[]> = {
  checkbox: ['import type { CheckboxProps } from "@/components/ui/checkbox";'],
};

/** Emits the Path B typed slot skeleton into the VFS. */
export function emitPathBSlotSkeleton(
  tree: AttributeUiTree,
  vfs: VirtualFileSystem,
  projectRoot: string,
  /**
   * Task 11J STEP 2 — the progressive HMR wave number (1..3) stamped as
   * `data-orion-wave="<k>"` when the live Path B canvas paints; the final
   * wave (or the atomic emission) omits it.
   */
  waveMarker?: number,
): readonly string[] {
  const W = pascalCase(tree.entityName);
  const workspacePath = `src/components/${tree.entityName}-workspace.tsx`;
  const pagePath = "src/app/page.tsx";
  const testPath = `src/__tests__/${tree.entityName}-workspace.test.tsx`;

  // Only import components we can render validly; every decided component
  // IS installed by the shadcn recipe, but the placeholder usage map covers
  // the families the skeleton can host generically — anything beyond it is
  // still installed (importable by the Master Agent) and listed in the
  // slotContract without being rendered.
  const renderable = tree.selectedShadcnComponents.filter(
    (name) => IMPORTS[name] !== undefined && PLACEHOLDER_USAGE[name] !== undefined,
  );
  const importLines = renderable.map((name) => IMPORTS[name] as string);
  for (const name of renderable) {
    for (const extra of EXTRA_IMPORTS[name] ?? []) {
      importLines.push(extra);
    }
  }
  importLines.push('import { cn } from "@/lib/utils";');

  const slotAttr = `${JSON.stringify(tree.entityName)}${waveMarker === undefined ? "" : ` data-orion-wave="${waveMarker}"`}`;
  const usages = renderable.map(
    (name) =>
      `          {/* ${name} — installed and ready for the slot */}\n          ${PLACEHOLDER_USAGE[name]}`,
  );

  const component = [
    `"use client";`,
    ``,
    `/**`,
    ` * ORION_SLOT — Typed Slot Skeleton (Path B, dual-slot).`,
    ` *`,
    ` * The generic attribute grammar did NOT fully cover this request`,
    ` * (${tree.pathBReason ?? "coverage below threshold"}), so Orion prepared`,
    ` * EVERYTHING deterministic and left the bespoke creative work to you:`,
    ` *`,
    ` * 1. ALL the decided shadcn components below are INSTALLED (${tree.selectedShadcnComponents.join(", ")}).`,
    ` * 2. Theme tokens + dark/light mode are applied in globals.css / layout.tsx.`,
    ` * 3. Dependencies (${tree.requiredNpmDeps.join(", ") || "none beyond the canvas"}) are merged.`,
    ` *`,
    ` * TWO clearly-marked slots await your fill:`,
    ` * - ORION_STATE_SLOT (above the return) — custom state, types, drag/drop`,
    ` *   handlers, derived data; the react hooks you need are ALREADY imported.`,
    ` * - ORION_JSX_SLOT (inside the return) — the bespoke visual composition.`,
    ` * The file MUST keep compiling: every import below is used by the`,
    ` * placeholder shell, so you can move (not delete) usages as you build.`,
    ` */`,
    ``,
    `import { useEffect, useRef, useState } from "react";`,
    ``,
    ...importLines,
    ``,
    `export interface ${W}WorkspaceProps {`,
    `  readonly className?: string;`,
    `}`,
    ``,
    `export function ${W}Workspace({ className }: ${W}WorkspaceProps) {`,
    `  /* ORION_STATE_SLOT_START — custom state, types, drag/drop handlers */`,
    `  const [slotReady, setSlotReady] = useState(false);`,
    `  const shellRef = useRef<HTMLDivElement | null>(null);`,
    `  useEffect(() => {`,
    `    setSlotReady(true);`,
    `  }, []);`,
    `  /* ORION_STATE_SLOT_END */`,
    `  return (`,
    `    <div`,
    `      ref={shellRef}`,
    `      data-slot-ready={slotReady ? "true" : "false"}`,
    `      className={cn("p-6", className)}`,
    `      data-orion-slot=${slotAttr}>`,
    `      <h1 className="text-2xl font-semibold tracking-tight">${escapeJsx(tree.heading)}</h1>`,
    ...(tree.subtitle === undefined
      ? []
      : [`      <p className="text-sm text-muted-foreground">${escapeJsx(tree.subtitle)}</p>`]),
    `      {/* ORION_JSX_SLOT_START — write the bespoke visual composition here */}`,
    ...usages,
    `      {/* ORION_JSX_SLOT_END */}`,
    `    </div>`,
    `  );`,
    `}`,
    ``,
  ].join("\n");

  const page = [
    `import { ${W}Workspace } from "@/components/${tree.entityName}-workspace";`,
    ``,
    `export default function Home() {`,
    `  return (`,
    `    <main>`,
    `      <${W}Workspace />`,
    `    </main>`,
    `  );`,
    `}`,
    ``,
  ].join("\n");

  const test = [
    `// Machine-managed by \`orion build\` (Path B slot skeleton smoke).`,
    `import { render, screen } from "@testing-library/react";`,
    `import { describe, expect, it } from "vitest";`,
    `import { ${W}Workspace } from "../components/${tree.entityName}-workspace";`,
    ``,
    `describe("${tree.entityName} workspace slot skeleton", () => {`,
    `  it("renders the slot shell without runtime errors", () => {`,
    `    render(<${W}Workspace />);`,
    `    expect(screen.getByText(${JSON.stringify(tree.heading)})).toBeTruthy();`,
    `  });`,
    `});`,
    ``,
  ].join("\n");

  vfs.writeFile(workspacePath, component);
  vfs.writeFile(pagePath, page);
  vfs.writeFile(testPath, test);
  void projectRoot;
  return [workspacePath, pagePath, testPath];
}

/** Escapes JSX text content. */
function escapeJsx(value: string): string {
  return value
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
