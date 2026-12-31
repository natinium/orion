import { describe, expect, it } from "vitest";
import { indexFileWithOxc } from "../ast-indexer";

/**
 * Task 12A STEP 1 — the oxc-parser indexer: resolved static imports,
 * exported components + prop keys, `"use client"`, and the
 * `InsertionSlot[]` landmarks.
 */

describe("indexFileWithOxc (Task 12A STEP 1)", () => {
  it("extracts resolved imports, exported components, props, and client-ness", () => {
    const source = [
      '"use client";',
      'import { Card } from "@/components/ui/card";',
      "export interface KpiProps { title: string; value: number; }",
      "export function KpiCard({ title, value }: KpiProps) {",
      '  return <section className="flex items-center gap-2"><Card /><Card /></section>;',
      "}",
      'const NAV_LINKS = [{ href: "/a" }, { href: "/b" }];',
      'export const ROUTES = [{ href: "/x" }];',
      "function Helper() { return <TabsList><TabsTrigger /><TabsTrigger /></TabsList>; }",
      "export { Helper as HelperCard };",
    ].join("\n");
    const facts = indexFileWithOxc(
      "src/components/kpi.tsx",
      source,
      () => "src/components/ui/card.tsx",
      "/repo/src/components/kpi.tsx",
    );
    expect(facts.imports).toEqual([
      { specifier: "@/components/ui/card", resolved: "src/components/ui/card.tsx" },
    ]);
    expect(facts.components.map((c) => c.name)).toContain("KpiCard");
    const kpi = facts.components.find((c) => c.name === "KpiCard");
    expect(kpi?.isClientComponent).toBe(true);
    expect(kpi?.propNames).toEqual(["title", "value"]);
    const kinds = facts.slots.map((s) => s.kind);
    expect(kinds).toContain("jsx_container");
    expect(kinds).toContain("tabs_list");
    expect(kinds).toContain("nav_array");
    const tabs = facts.slots.find((s) => s.kind === "tabs_list");
    expect(tabs?.childCount).toBe(2);
    const nav = facts.slots.find((s) => s.kind === "nav_array");
    expect(nav?.tagName).toBe("NAV_LINKS");
    expect(nav?.childCount).toBe(2);
    // ROUTES matches the nav regex too.
    expect(facts.slots.filter((s) => s.kind === "nav_array").length).toBe(2);
  });

  it("flags containers only with >= 2 JSX children and a layout className", () => {
    const two = indexFileWithOxc(
      "a.tsx",
      'export function A() { return <div className="grid gap-4"><X /><Y /></div>; }',
    );
    expect(two.slots.some((s) => s.kind === "jsx_container")).toBe(true);
    const one = indexFileWithOxc(
      "b.tsx",
      'export function B() { return <div className="grid gap-4"><X /></div>; }',
    );
    expect(one.slots.some((s) => s.kind === "jsx_container")).toBe(false);
    const noLayout = indexFileWithOxc(
      "c.tsx",
      "export function C() { return <div><X /><Y /></div>; }",
    );
    expect(noLayout.slots.some((s) => s.kind === "jsx_container")).toBe(false);
  });

  it("records the default export and survives parse-adjacent syntax", () => {
    const facts = indexFileWithOxc("page.tsx", "export default function Home() { return null; }\n");
    expect(facts.defaultExport).toBe("Home");
    expect(facts.slots).toEqual([]);
  });
});
