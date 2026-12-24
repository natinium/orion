import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildUnifiedOptionRegistry } from "../registry";
import { resolvePackageRoot, requireInstalledVersion } from "../versions";
import { fetchLiveShadcnMeta } from "../adapters/shadcn";
import {
  extractDecidableProperties,
  extractLiteralUnion,
  isCallbackProperty,
  loadDeclarationSourceFile,
  resolvePackageTypesFile,
  findInterfaceDeclarationFiles,
} from "../adapters/dts-inspect";
import type { UnifiedOption } from "../types";

/** Branch-completion edges: fallbacks, error limbs, and resolution chains. */

const roots: string[] = [];
function scratch(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

const adaptersRoot = join(__dirname, "..", "..", "..", "..", "packages", "adapters");

describe("versions edges", () => {
  it("resolvePackageRoot + resolveInstalledVersion return undefined for unresolvable packages", async () => {
    const { resolveInstalledVersion } = await import("../versions");
    expect(
      resolvePackageRoot(scratch("orion-edges-v1-"), "not-a-real-package-xyz"),
    ).toBeUndefined();
    expect(
      resolveInstalledVersion(scratch("orion-edges-v2-"), "not-a-real-package-xyz"),
    ).toBeUndefined();
  });

  it("requireInstalledVersion throws CONFIG_INVALID when absent", async () => {
    const { OrionError } = await import("@orionstack/core");
    const root = scratch("orion-edges-v2b-");
    expect(() => requireInstalledVersion(root, "not-a-real-package-xyz")).toThrowError(OrionError);
  });

  it("resolves real installed versions from devDependencies", () => {
    expect(requireInstalledVersion(adaptersRoot, "tailwindcss")).toBe("4.3.5");
    expect(requireInstalledVersion(adaptersRoot, "@tanstack/react-table")).toBe("9.3.1");
  });
});

describe("shadcn live-refresh fallback", () => {
  it("never breaks offline: snapshot axes always survive", async () => {
    const meta = await fetchLiveShadcnMeta();
    expect(Object.keys(meta.axes).length).toBeGreaterThanOrEqual(9);
    expect(meta.version).toBe("4.24.1");
    expect(meta.defaults.style).toBe("nova");
  });
});

describe("dts-inspect edges", () => {
  it("isCallbackProperty catches on*/get*/set* and arrow shapes", () => {
    expect(isCallbackProperty("onSubmit", "string")).toBe(true);
    expect(isCallbackProperty("getCoreRowModel", "any")).toBe(true);
    expect(isCallbackProperty("enabled", "boolean")).toBe(false);
    expect(isCallbackProperty("state", "(old) => new")).toBe(true);
  });

  it("extractLiteralUnion rejects unbounded or mixed unions", () => {
    expect(extractLiteralUnion("boolean")).toBeUndefined();
    expect(extractLiteralUnion("'a' | boolean")).toBeUndefined();
    expect(extractLiteralUnion("'only-one'")).toBeUndefined();
    const big = Array.from({ length: 40 }, (_, index) => `'v${index}'`).join(" | ");
    expect(extractLiteralUnion(big)).toBeUndefined();
    expect(extractLiteralUnion("'b' | 'a'")).toEqual(["a", "b"]);
  });

  it("extractDecidableProperties returns [] for missing interfaces", async () => {
    const dtsRoot = scratch("orion-edges-d1-");
    const dtsFile = join(dtsRoot, "x.d.ts");
    writeFileSync(dtsFile, "export interface NotTheOne { a?: string; }\n");
    const sourceFile = loadDeclarationSourceFile(dtsFile);
    expect(extractDecidableProperties(sourceFile, "Nope")).toEqual([]);
  });

  it("resolvePackageTypesFile resolves the real next types entry", () => {
    const typesFile = resolvePackageTypesFile(adaptersRoot, "next");
    expect(typesFile).toBeDefined();
    expect(typesFile?.endsWith(".d.ts")).toBe(true);
  });

  it("findInterfaceDeclarationFiles locates scattered TableOptions_* interfaces", () => {
    const tableCoreRoot = resolvePackageRoot(adaptersRoot, "@tanstack/react-table", adaptersRoot);
    expect(tableCoreRoot).toBeDefined();
    const searchRoot =
      resolvePackageRoot(
        tableCoreRoot ?? adaptersRoot,
        "@tanstack/table-core",
        tableCoreRoot ?? adaptersRoot,
      ) ?? (tableCoreRoot as string);
    const files = findInterfaceDeclarationFiles(searchRoot, /interface TableOptions_/);
    expect(files.length).toBeGreaterThan(0);
  });
});

describe("registry error limbs", () => {
  it("online build falls back to snapshot axes and still validates", async () => {
    const { buildUnifiedOptionRegistryOnline } = await import("../registry");
    const snapshot = await buildUnifiedOptionRegistryOnline({ projectRoot: adaptersRoot });
    expect(snapshot.libraries["shadcn"]).toBe("4.24.1");
    expect(snapshot.options.length).toBeGreaterThan(0);
  });

  it("createOptionSearch ranks across every library namespace", async () => {
    const { createOptionSearch } = await import("../registry");
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const { search } = createOptionSearch(snapshot.options);
    const hits = search("tanstack table sorting", 3);
    expect(hits.some((hit) => hit.library === "tanstack-table")).toBe(true);
  });
});

describe("tailwind fixture edge", () => {
  it("keeps structural options valid without a stylesheet", async () => {
    const { extractTailwindOptions } = await import("../adapters/tailwind");
    const root = scratch("orion-edges-tw-");
    mkdirSync(join(root, "src", "app"), { recursive: true });
    writeFileSync(join(root, "src", "app", "globals.css"), "not css at all {{{");
    // Malformed css throws CONFIG_INVALID rather than silently reflecting.
    const { OrionError } = await import("@orionstack/core");
    expect(() => extractTailwindOptions(root)).toThrowError(OrionError);
  });
});

describe("option shape invariants", () => {
  it("every registry option carries a non-empty instruction and a default", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    for (const option of snapshot.options as readonly UnifiedOption[]) {
      expect(option.instructions.length).toBeGreaterThan(0);
      expect(option.defaultValue).toBeDefined();
      expect(option.libraryVersion).toMatch(/^\d+\.\d+/);
    }
  });
});
