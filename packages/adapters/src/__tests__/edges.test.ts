import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/** Writes a fake installable package under `<root>/node_modules/<name>`. */
function fakePackage(
  root: string,
  name: string,
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): void {
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, ...manifest }));
  for (const [relativePath, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, relativePath)), { recursive: true });
    writeFileSync(join(dir, relativePath), content);
  }
}

describe("versions resolution walk", () => {
  it("keeps walking past a mismatched candidate manifest and terminates at the root", () => {
    const root = scratch("orion-edges-name-");
    // The directory is named "fake-pkg" but the manifest is named
    // "different-name": resolution succeeds (main entry), the walk rejects
    // the mismatched candidate, exhausts every ancestor, and gives up.
    fakePackage(
      root,
      "fake-pkg",
      { name: "different-name", version: "1.0.0", main: "index.js" },
      { "index.js": "module.exports = {};\n" },
    );
    expect(resolvePackageRoot(root, "fake-pkg")).toBeUndefined();
  });
});

describe("resolvePackageTypesFile manifest variants", () => {
  it("returns undefined for a package that cannot resolve", () => {
    const root = scratch("orion-edges-tf0-");
    expect(resolvePackageTypesFile(root, "not-a-real-package-xyz")).toBeUndefined();
  });

  it("falls through when no types, typings, or exports are declared", () => {
    const root = scratch("orion-edges-tf1-");
    fakePackage(
      root,
      "pkg-no-decls",
      { main: "index.js" },
      { "index.js": "module.exports = {};\n" },
    );
    expect(resolvePackageTypesFile(root, "pkg-no-decls")).toBeUndefined();
  });

  it("falls through when the declared types file is missing", () => {
    const root = scratch("orion-edges-tf2-");
    fakePackage(
      root,
      "pkg-types-missing",
      { types: "missing.d.ts", main: "index.js" },
      {
        "index.js": "module.exports = {};\n",
      },
    );
    expect(resolvePackageTypesFile(root, "pkg-types-missing")).toBeUndefined();
  });

  it("resolves the `.` export string condition onto its .d.ts sibling", () => {
    const root = scratch("orion-edges-tf3-");
    fakePackage(
      root,
      "pkg-exports-string",
      { exports: { ".": "./dist/index.js" } },
      {
        "dist/index.js": "export {};\n",
        "dist/index.d.ts": "export interface Hit { a?: boolean; }\n",
      },
    );
    const typesFile = resolvePackageTypesFile(root, "pkg-exports-string");
    expect(typesFile?.endsWith("index.d.ts")).toBe(true);
  });

  it("falls through when the `.` export string condition misses its .d.ts", () => {
    const root = scratch("orion-edges-tf4-");
    fakePackage(
      root,
      "pkg-exports-string-miss",
      { exports: { ".": "./dist/other.js" } },
      {
        "dist/other.js": "export {};\n",
      },
    );
    expect(resolvePackageTypesFile(root, "pkg-exports-string-miss")).toBeUndefined();
  });

  it("resolves the `.` export object condition via its types entry", () => {
    const root = scratch("orion-edges-tf5-");
    fakePackage(
      root,
      "pkg-exports-object",
      { main: "index.js", exports: { ".": { types: "./dist/index.d.ts" } } },
      {
        "index.js": "module.exports = {};\n",
        "dist/index.d.ts": "export interface Hit { a?: boolean; }\n",
      },
    );
    const typesFile = resolvePackageTypesFile(root, "pkg-exports-object");
    expect(typesFile?.endsWith("index.d.ts")).toBe(true);
  });

  it("falls back to import.types when the export object has no top-level types", () => {
    const root = scratch("orion-edges-tf6-");
    fakePackage(
      root,
      "pkg-exports-import-types",
      { main: "index.js", exports: { ".": { import: { types: "./dist/index.d.ts" } } } },
      {
        "index.js": "module.exports = {};\n",
        "dist/index.d.ts": "export interface Hit { a?: boolean; }\n",
      },
    );
    expect(resolvePackageTypesFile(root, "pkg-exports-import-types")?.endsWith(".d.ts")).toBe(true);
  });

  it("falls through when the export object declares no types at all", () => {
    const root = scratch("orion-edges-tf7-");
    fakePackage(
      root,
      "pkg-exports-no-types",
      { exports: { ".": { default: "./index.js" } } },
      {
        "index.js": "export {};\n",
      },
    );
    expect(resolvePackageTypesFile(root, "pkg-exports-no-types")).toBeUndefined();
  });

  it("uses the dist/index.d.ts last resort when it exists", () => {
    const root = scratch("orion-edges-tf8-");
    fakePackage(
      root,
      "pkg-fallback-hit",
      { main: "index.js" },
      {
        "index.js": "module.exports = {};\n",
        "dist/index.d.ts": "export interface Hit { a?: boolean; }\n",
      },
    );
    const typesFile = resolvePackageTypesFile(root, "pkg-fallback-hit");
    expect(typesFile?.endsWith(join("dist", "index.d.ts"))).toBe(true);
  });
});

describe("findInterfaceDeclarationFiles bounds", () => {
  it("stops at maxFiles and skips oversized files and nested node_modules", () => {
    const scanRoot = scratch("orion-edges-scan-");
    const pattern = /interface TableOptions_/;
    writeFileSync(join(scanRoot, "a.d.ts"), "export interface TableOptions_A { x?: boolean; }\n");
    writeFileSync(join(scanRoot, "b.d.ts"), "export interface TableOptions_B { y?: boolean; }\n");
    const big = `export interface TableOptions_Big { z?: boolean; }\n${"// pad\n".repeat(60_000)}`;
    expect(big.length).toBeGreaterThan(400_000);
    writeFileSync(join(scanRoot, "big.d.ts"), big);
    mkdirSync(join(scanRoot, "node_modules"), { recursive: true });
    writeFileSync(
      join(scanRoot, "node_modules", "ghost.d.ts"),
      "export interface TableOptions_Ghost { g?: boolean; }\n",
    );
    mkdirSync(join(scanRoot, "sub"), { recursive: true });
    writeFileSync(join(scanRoot, "sub", "c.d.ts"), "export interface Other { q?: boolean; }\n");

    // Full scan: only the bounded matching files survive.
    const all = findInterfaceDeclarationFiles(scanRoot, pattern);
    expect(all.some((file) => file.endsWith("a.d.ts"))).toBe(true);
    expect(all.some((file) => file.endsWith("big.d.ts"))).toBe(false);
    expect(all.some((file) => file.includes("node_modules"))).toBe(false);

    // maxFiles=1 stops the walk after the first visited declaration.
    const limited = findInterfaceDeclarationFiles(scanRoot, pattern, 1);
    expect(limited).toHaveLength(1);
    expect(limited[0]?.endsWith("a.d.ts")).toBe(true);
  });
});

describe("extractDecidableProperties property edges", () => {
  it("reads tags-only JSDoc as undefined and skips untyped properties", () => {
    const dtsRoot = scratch("orion-edges-jsdoc-");
    const dtsFile = join(dtsRoot, "props.d.ts");
    writeFileSync(
      dtsFile,
      [
        "export interface MixedProps {",
        "  /** @deprecated internal marker only */",
        "  tagged?: boolean;",
        "  untyped;",
        "}",
        "",
      ].join("\n"),
    );
    const sourceFile = loadDeclarationSourceFile(dtsFile);
    const options = extractDecidableProperties(sourceFile, "MixedProps");
    // `tagged` is boolean whose JSDoc carries only a tag — no prose survives.
    // `untyped` has no type node (any) and no literal union — skipped.
    expect(options).toEqual([
      { name: "tagged", kind: "boolean", jsdoc: undefined, choices: undefined },
    ]);
  });
});

describe("nextjs adapter resolution edges", () => {
  it("reflects nothing when the local next package has no resolvable types", async () => {
    const { createNextjsAdapter } = await import("../adapters/nextjs");
    const root = scratch("orion-edges-next1-");
    fakePackage(root, "next", { main: "index.js" }, { "index.js": "module.exports = {};\n" });
    const options = await createNextjsAdapter().extract(root);
    expect(options).toEqual([]);
  });

  it("reflects nothing when the Config declaration candidates are missing", async () => {
    const { createNextjsAdapter } = await import("../adapters/nextjs");
    const root = scratch("orion-edges-next2-");
    fakePackage(
      root,
      "next",
      { version: "9.9.9-fake", main: "index.js", types: "dist/index.d.ts" },
      {
        "index.js": "module.exports = {};\n",
        "dist/index.d.ts": "export interface NextConfig { unrelated?: boolean; }\n",
      },
    );
    const options = await createNextjsAdapter().extract(root);
    expect(options).toEqual([]);
  });
});

describe("tanstack adapter edges (local fake installs)", () => {
  it("merges duplicate feature-interface properties from a local react-table install", async () => {
    const { createTanstackTableAdapter } = await import("../adapters/tanstack");
    const root = scratch("orion-edges-ts1-");
    // A name-mismatched table-core keeps the search anchored on the local
    // react-table tree instead of the real store copy.
    fakePackage(
      root,
      join("@tanstack", "table-core"),
      { name: "not-table-core" },
      {
        "index.js": "module.exports = {};\n",
      },
    );
    fakePackage(
      root,
      join("@tanstack", "react-table"),
      { main: "index.js" }, // no version → fallback version stamp
      {
        "index.js": "module.exports = {};\n",
        "dist/feature-a.d.ts": [
          "export interface TableOptions_FeatureA {",
          "  enableThing?: boolean;",
          "  density?: 'compact' | 'cozy';",
          "  /** Whether the row is highlighted. */",
          "  highlightRow?: boolean;",
          "}",
          "",
        ].join("\n"),
        "dist/feature-b.d.ts": [
          "export interface TableOptions_FeatureB {",
          "  enableThing?: boolean;",
          "  plainFlag?: boolean;",
          "}",
          "",
        ].join("\n"),
      },
    );
    const options = await createTanstackTableAdapter().extract(root);
    const keys = options.map((option) => option.key);
    // Merged across the two feature interfaces — one option, not two.
    expect(keys.filter((key) => key === "table__enableThing")).toHaveLength(1);
    expect(keys).toContain("table__plainFlag");
    // Choice-kind property reflected with real literal-union choices.
    const density = options.find((option) => option.key === "table__density");
    expect(density?.kind).toBe("choice");
    expect(density?.criteria).toEqual({ compact: "density: compact", cozy: "density: cozy" });
    // JSDoc-less boolean keeps a bare instruction; JSDoc'd boolean appends it.
    const plain = options.find((option) => option.key === "table__plainFlag");
    expect(plain?.instructions).toContain("table.plainFlag");
    expect(plain?.instructions.endsWith(".")).toBe(true);
    const highlighted = options.find((option) => option.key === "table__highlightRow");
    expect(highlighted?.instructions).toContain("Whether the row is highlighted.");
    // Version stamp fell back to the verified constant.
    expect(options[0]?.libraryVersion).toBe("9.3.1");
  });

  it("merges duplicate FormOptions properties from a local react-form install", async () => {
    const { createTanstackFormAdapter } = await import("../adapters/tanstack");
    const root = scratch("orion-edges-ts2-");
    fakePackage(
      root,
      join("@tanstack", "form-core"),
      { name: "not-form-core" },
      {
        "index.js": "module.exports = {};\n",
      },
    );
    fakePackage(
      root,
      join("@tanstack", "react-form"),
      { main: "index.js" },
      {
        "index.js": "module.exports = {};\n",
        "dist/form-a.d.ts": [
          "export interface FormOptions {",
          "  enableRevalidate?: boolean;",
          "}",
          "",
        ].join("\n"),
        "dist/form-b.d.ts": [
          "export interface FormOptions {",
          "  enableRevalidate?: boolean;",
          "  submitOnce?: boolean;",
          "}",
          "",
        ].join("\n"),
      },
    );
    const options = await createTanstackFormAdapter().extract(root);
    const keys = options.map((option) => option.key);
    expect(keys).toContain("form__enableRevalidate");
    expect(keys.filter((key) => key === "form__enableRevalidate")).toHaveLength(1);
    expect(keys).toContain("form__submitOnce");
    expect(options[0]?.libraryVersion).toBe("1.33.6");
  });
});

describe("tailwind detection edges", () => {
  it("detects dark support via the .dark block when the custom variant is absent", async () => {
    const { detectDarkModeSupport } = await import("../adapters/tailwind");
    expect(
      detectDarkModeSupport(":root {\n  --radius: 1px;\n}\n.dark {\n  --radius: 2px;\n}\n"),
    ).toBe(true);
  });

  it("falls back to a root-level globals.css when src/app is absent", async () => {
    const { extractTailwindOptions } = await import("../adapters/tailwind");
    const root = scratch("orion-edges-tw2-");
    writeFileSync(
      join(root, "globals.css"),
      '@import "tailwindcss";\n:root {\n  --radius: 0.5rem;\n}\n',
    );
    const options = extractTailwindOptions(root);
    const radiusToken = options.find((option) => option.key === "tailwind__radius_token");
    expect(radiusToken?.defaultValue).toBe("0.5rem");
  });
});
