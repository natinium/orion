import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";

/**
 * Task 12A STEP 3 — the shared multi-page navigation registry.
 *
 * `--route /orders` registers the route in `<srcBase>/lib/orion-routes.ts`
 * (`APP_ROUTES`, idempotently upserted — NEVER removing user routes) and
 * emits `<componentsDir>/app-nav.tsx` (`<AppNav />`, `next/link` +
 * `usePathname()`) once, wiring it into `<appDir>/layout.tsx` exactly once
 * (preserving user providers, fonts, and metadata).
 */

/** One registered route entry in the shared registry. */
export interface AppRouteEntry {
  readonly href: string;
  readonly label: string;
}

/** Derives the nav label from a route path (`/admin/orders` → "Admin Orders"). */
function routeLabel(href: string): string {
  if (href === "/") return "Home";
  const segments = href.split("/").filter((segment) => segment !== "");
  const last = segments[segments.length - 1] ?? "";
  return last
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Normalizes `--route` into the App Router page file. */
export function pageFileForRoute(route: string, appDir: string): string {
  if (route === "/") return `${appDir}/page.tsx`;
  return `${appDir}/${route.split("/").filter(Boolean).join("/")}/page.tsx`;
}

/** Reads the APP_ROUTES hrefs from an existing registry file. */
function readRegisteredRoutes(registryPath: string): readonly string[] {
  if (!existsSync(registryPath)) return [];
  const source = readFileSync(registryPath, "utf8");
  return [...source.matchAll(/href:\s*"([^"]+)"/g)].map((match) => match[1] ?? "");
}

/** Emits (or idempotently upserts) the shared `lib/orion-routes.ts` registry. */
export function upsertRoutesRegistry(
  projectRoot: string,
  libDir: string,
  route: string,
): { path: string; changed: boolean; entries: readonly AppRouteEntry[] } {
  const registryPath = join(projectRoot, libDir, "orion-routes.ts");
  const entry: AppRouteEntry = { href: route, label: routeLabel(route) };
  const existing = readRegisteredRoutes(registryPath);
  if (existing.includes(route)) {
    return {
      path: registryPath,
      changed: false,
      entries: existing.map((href) => ({ href, label: routeLabel(href) })),
    };
  }
  const entries: readonly AppRouteEntry[] = [
    ...existing.map((href) => ({ href, label: routeLabel(href) })),
    entry,
  ].sort((left, right) =>
    left.href === "/" ? -1 : right.href === "/" ? 1 : left.href.localeCompare(right.href),
  );
  const body = [
    "// Machine-managed by `orion build --route` — the shared navigation",
    "// registry. Orion only ADDS routes; your own entries are never touched.",
    "export interface AppRouteEntry {",
    "  readonly href: string;",
    "  readonly label: string;",
    "}",
    "",
    "export const APP_ROUTES: readonly AppRouteEntry[] = [",
    ...entries.map(
      (item) => `  { href: ${JSON.stringify(item.href)}, label: ${JSON.stringify(item.label)} },`,
    ),
    "];",
    "",
  ].join("\n");
  mkdirSync(dirname(registryPath), { recursive: true });
  writeFileSync(registryPath, body, "utf8");
  return { path: registryPath, changed: true, entries };
}

/** Emits `<componentsDir>/app-nav.tsx` when absent (uses next/link + usePathname). */
export function emitAppNav(
  projectRoot: string,
  componentsDir: string,
  alias: string,
): { path: string; created: boolean } {
  const navPath = join(projectRoot, componentsDir, "app-nav.tsx");
  if (existsSync(navPath)) {
    return { path: navPath, created: false };
  }
  const body = [
    `"use client";`,
    ``,
    `// Machine-managed by \`orion build --route\` — the shared top navigation.`,
    `// Routes come from ${alias}/lib/orion-routes (APP_ROUTES); edit THAT`,
    `// registry to change the links.`,
    `import Link from "next/link";`,
    `import { usePathname } from "next/navigation";`,
    `import { APP_ROUTES } from ${JSON.stringify(`${alias}/lib/orion-routes`)};`,
    ``,
    `export function AppNav() {`,
    `  const pathname = usePathname();`,
    `  return (`,
    `    <nav className="mb-6 flex flex-wrap items-center gap-2 border-b pb-3">`,
    `      {APP_ROUTES.map((route) => {`,
    `        const active = pathname === route.href;`,
    `        return (`,
    `          <Link`,
    `            key={route.href}`,
    `            href={route.href}`,
    `            className={active ? "rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground" : "rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"}`,
    `          >`,
    `            {route.label}`,
    `          </Link>`,
    `        );`,
    `      })}`,
    `    </nav>`,
    `  );`,
    `}`,
    ``,
  ].join("\n");
  mkdirSync(dirname(navPath), { recursive: true });
  writeFileSync(navPath, body, "utf8");
  return { path: navPath, created: true };
}

/**
 * Wires `<AppNav />` into `<appDir>/layout.tsx` exactly once: imports the
 * component and renders it above `{children}` — never touching user
 * providers, fonts, or metadata.
 */
export function wireAppNavIntoLayout(
  projectRoot: string,
  appDir: string,
  componentsDir: string,
  alias: string,
): { changed: boolean; source: string } {
  const layoutPath = join(projectRoot, appDir, "layout.tsx");
  if (!existsSync(layoutPath)) {
    return { changed: false, source: "" };
  }
  const source = readFileSync(layoutPath, "utf8");
  const importSpecifier = `${alias}/${componentsDir.replace(/^(src\/)?/, "")}/app-nav`;
  if (source.includes("AppNav")) {
    return { changed: false, source };
  }
  let updated = source;
  if (!updated.includes(importSpecifier)) {
    // Insert the import after the LAST existing import line.
    const importMatches = [...updated.matchAll(/^import .*;$/gm)];
    const lastImport = importMatches[importMatches.length - 1];
    const importLine = `import { AppNav } from ${JSON.stringify(importSpecifier)};`;
    if (lastImport !== undefined && lastImport.index !== undefined) {
      const end = lastImport.index + lastImport[0].length;
      updated = `${updated.slice(0, end)}\n${importLine}${updated.slice(end)}`;
    } else {
      updated = `${importLine}\n${updated}`;
    }
  }
  // Render above {children} — the App Router children render slot.
  if (updated.includes("{children}")) {
    updated = updated.replace("{children}", "<AppNav />\n        {children}");
  }
  if (updated !== source) {
    writeFileSync(layoutPath, updated, "utf8");
  }
  return { changed: updated !== source, source: updated };
}
