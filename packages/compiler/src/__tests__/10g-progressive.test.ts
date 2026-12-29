import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import type { DecidedUiTree } from "@orionstack/ai";
import { FreeformUiSpecSchema, buildDecidedUiTree } from "@orionstack/ai";
import { compileDecidedTree } from "../build-compiler";
import { compileInit } from "../compilers/init-compiler";
import { emitDecidedUiTree, type EmitWaveStage } from "../jsx-emitter";
import { sha256Hex } from "../guardrails/flush";
import { officialCnaFlags } from "../scaffold/create-next-app";
import { createVfs } from "../vfs";

/**
 * Task 10G — pristineHashes conflict-guard bypass, the `.next/dev` tsconfig
 * exclusion, and the progressive live HMR wave machinery:
 *
 * - fresh `init` → `build` updates page.tsx / layout.tsx / globals.css
 *   cleanly WITHOUT `--overwrite` (the disk content still hashes to the
 *   recorded pristine value) while a manually edited file still trips the
 *   strict MISSING_REQUIRED_FLAGS guard;
 * - the generated tsconfig ignores Next 16.5.3's dev-generated
 *   `.next/dev/types/**` (the live Round 3 TS6196 validator failure);
 * - progressive mode flushes the ACTIVE waves in canonical order, every
 *   wave stays 100% compilable, and the final output is byte-identical to
 *   the non-progressive single flush; non-progressive / CI runs stay atomic.
 */

const tempRoots: string[] = [];
afterAll(() => {
  for (const root of tempRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

/**
 * Resolves an npm package directory from the workspace's own installs. Pure
 * fs probing anchored on THIS test file's path (NOT process.cwd() — the root
 * coverage runner executes from the repo root, not packages/compiler).
 * Mirrors emitter-integration's resolution approach.
 */
const compilerPackageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workspaceRoot = join(compilerPackageRoot, "..", "..");

function resolveWorkspacePackage(name: string): string | undefined {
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
    const prefix = `${name.replace("/", "+")}@`;
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith(prefix)) {
        continue;
      }
      const candidate = join(store, entry, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) {
        return candidate;
      }
    }
  }
  return undefined;
}

/** Minimal base canvas mirroring a freshly `orion init`-ed project. */
function makeCanvas(root: string): void {
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "src", "__tests__"), { recursive: true });
  mkdirSync(join(root, ".orion"), { recursive: true });
  writeFileSync(
    join(root, "components.json"),
    JSON.stringify({
      $schema: "https://ui.shadcn.com/schema.json",
      style: "new-york",
      aliases: { components: "@/components", ui: "@/components/ui", utils: "@/lib/utils" },
    }),
    "utf8",
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify(
      {
        name: "canvas",
        private: true,
        dependencies: {
          cn: "0.5.2",
          "radix-ui": "1.9.1",
          zod: "4.3.5",
        },
        devDependencies: {},
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(root, "src/app/globals.css"),
    '@import "tailwindcss";\n\n@theme inline {\n  --radius: 0.625rem;\n}\n',
    "utf8",
  );
  writeFileSync(
    join(root, "src/app/layout.tsx"),
    'import type { Metadata } from "next";\n\nexport const metadata: Metadata = { title: "canvas" };\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en" className="">\n      <body>{children}</body>\n    </html>\n  );\n}\n',
    "utf8",
  );
  writeFileSync(
    join(root, "src/app/page.tsx"),
    "export default function Home() {\n  return <div>Clean canvas: Orion's decision loop replaces this page.</div>;\n}\n",
    "utf8",
  );
  writeFileSync(
    join(root, "src/__tests__/base-smoke.test.tsx"),
    "// Machine-managed by Orion — regenerated by `orion build`.\nold();\n",
    "utf8",
  );
}

/** Writes the pristine scaffold record exactly like `orion init` does. */
function writePristineRecord(root: string): void {
  const pristineHashes: Record<string, string> = {};
  for (const relPath of [
    "src/app/page.tsx",
    "src/app/layout.tsx",
    "src/app/globals.css",
    "src/__tests__/base-smoke.test.tsx",
  ]) {
    pristineHashes[relPath] = sha256Hex(readFileSync(join(root, relPath), "utf8"));
  }
  writeFileSync(
    join(root, ".orion/scaffold.json"),
    `${JSON.stringify(
      {
        createNextAppVersion: "16.5.3",
        packageManager: "pnpm",
        source: "defaults",
        pristineHashes,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

/** Seeds enough node_modules that the compile skips the package install. */
function seedNodeModules(root: string): void {
  for (const name of ["zod", "cn", "radix-ui"]) {
    mkdirSync(join(root, "node_modules", name), { recursive: true });
    writeFileSync(join(root, "node_modules", name, "package.json"), '{"name":"x"}', "utf8");
  }
}

function featureTree(entityName = "todo"): DecidedUiTree {
  const spec = FreeformUiSpecSchema.parse({
    appTitle: "Orion Todo",
    entityName,
    heading: "Todos",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
    fields: [{ name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] }],
  });
  return buildDecidedUiTree(
    spec,
    {
      rootShell: "centered_card",
      outerSurface: "card",
      maxWidth: "lg",
      hasHeader: true,
      activeRegions: ["filter_tabs", "form", "list"],
      answers: { tailwind__mode: "dark", tailwind__radius: "0.75rem" },
    },
    {
      answers: {
        form__engine: "react_state",
        form__input_kind: "input",
        form__has_enum_select: true,
        list__item_style: "divider_rows",
        list__has_toggle_checkbox: true,
        list__has_delete_button: true,
        list__has_enum_badge: true,
        list__has_empty_state: true,
      },
    },
  );
}

// ── Task 10G STEP 2 — pristineHashes ───────────────────────────────────────

describe("pristineHashes conflict-guard bypass (Task 10G STEP 2)", () => {
  it("a fresh pristine canvas builds cleanly WITHOUT --overwrite", async () => {
    const root = scratch("orion-10g-pristine-");
    makeCanvas(root);
    writePristineRecord(root);
    seedNodeModules(root);

    const result = await compileDecidedTree({
      projectRoot: root,
      tree: featureTree(),
      noInstall: true,
    });
    expect(result.ok).toBe(true);
    // page.tsx, layout.tsx and globals.css were ALL updated cleanly.
    expect(result.flush.updated).toContain("src/app/page.tsx");
    expect(result.flush.updated).toContain("src/app/layout.tsx");
    expect(result.flush.updated).toContain("src/app/globals.css");
    expect(readFileSync(join(root, "src/app/layout.tsx"), "utf8")).toContain('className="dark"');
    expect(readFileSync(join(root, "src/app/globals.css"), "utf8")).toContain("--radius: 0.75rem");

    // The record was refreshed with the post-build hashes: a SECOND build
    // stays clean too.
    const record = JSON.parse(readFileSync(join(root, ".orion/scaffold.json"), "utf8")) as {
      pristineHashes: Record<string, string>;
    };
    expect(record.pristineHashes["src/app/globals.css"]).toBe(
      sha256Hex(readFileSync(join(root, "src/app/globals.css"), "utf8")),
    );
    expect(record.pristineHashes["src/components/todo-workspace.tsx"]).toBe(
      sha256Hex(readFileSync(join(root, "src/components/todo-workspace.tsx"), "utf8")),
    );
  });

  it("a manually edited layout.tsx still trips the strict conflict guard", async () => {
    const root = scratch("orion-10g-edit-");
    makeCanvas(root);
    writePristineRecord(root);
    seedNodeModules(root);
    // The user customized the layout after init → pristine hash no longer matches.
    const layoutPath = join(root, "src/app/layout.tsx");
    writeFileSync(layoutPath, `${readFileSync(layoutPath, "utf8")}\n// my custom nav\n`, "utf8");

    await expect(
      compileDecidedTree({ projectRoot: root, tree: featureTree(), noInstall: true }),
    ).rejects.toThrow(/Refusing to overwrite user-owned/);
    expect(readFileSync(layoutPath, "utf8")).toContain("// my custom nav");
  });

  it("init records the pristine hashes of the formatted tracked files", async () => {
    const root = scratch("orion-10g-init-");
    const result = await compileInit({
      projectRoot: root,
      projectName: "pristine-app",
      runScaffold: async ({ projectName }) => {
        const parent = scratch("orion-10g-cna-");
        const dir = join(parent, projectName);
        mkdirSync(join(dir, "src", "app"), { recursive: true });
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify(
            {
              name: projectName,
              private: true,
              dependencies: { next: "16.5.3", react: "19.3.1", "react-dom": "19.3.1" },
              devDependencies: { typescript: "^5" },
            },
            null,
            2,
          ),
          "utf8",
        );
        writeFileSync(
          join(dir, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: { strict: true, jsx: "react-jsx" },
            include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
            exclude: ["node_modules"],
          }),
          "utf8",
        );
        writeFileSync(join(dir, "next.config.ts"), "export default {};\n", "utf8");
        writeFileSync(join(dir, ".gitignore"), "/node_modules\n", "utf8");
        writeFileSync(
          join(dir, "src/app/layout.tsx"),
          'export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html lang="en" className=""><body>{children}</body></html>;\n}\n',
          "utf8",
        );
        writeFileSync(
          join(dir, "src/app/page.tsx"),
          "export default function Home() {\n  return null;\n}\n",
          "utf8",
        );
        writeFileSync(join(dir, "src/app/globals.css"), '@import "tailwindcss";\n', "utf8");
        return {
          dir,
          flags: officialCnaFlags({
            packageManager: "pnpm",
            reactCompiler: false,
            git: true,
            source: "defaults",
          }),
          version: "16.5.3",
        };
      },
    });
    const record = JSON.parse(readFileSync(join(root, ".orion/scaffold.json"), "utf8")) as {
      pristineHashes: Record<string, string>;
    };
    for (const relPath of ["src/app/page.tsx", "src/app/layout.tsx", "src/app/globals.css"]) {
      expect(record.pristineHashes[relPath]).toBe(
        sha256Hex(readFileSync(join(root, relPath), "utf8")),
      );
    }
    expect(result.flush.written).toContain(".orion/scaffold.json");
  });
});

// ── Task 10G STEP 3 — .next/dev tsconfig exclusion ─────────────────────────

describe(".next/dev tsconfig exclusion (Task 10G STEP 3)", () => {
  function runTsc(appRoot: string): { status: number; output: string } {
    const tsc = resolveProjectBinJs(process.cwd(), "typescript", "tsc");
    if (tsc === undefined) {
      throw new Error("workspace typescript/tsc not resolvable");
    }
    try {
      const output = execFileSync(process.execPath, [tsc, "--noEmit", "-p", appRoot], {
        encoding: "utf8",
        cwd: appRoot,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 240_000,
      } as never) as unknown as string;
      return { status: 0, output };
    } catch (error) {
      const err = error as { status?: number; stdout?: string; stderr?: string };
      return { status: err.status ?? 1, output: `${err.stdout ?? ""}\n${err.stderr ?? ""}` };
    }
  }

  it("excludes .next/dev while preserving the include entries Next expects", async () => {
    const root = scratch("orion-10g-tsc-");
    await compileInit({
      projectRoot: root,
      projectName: "tsc-app",
      runScaffold: async ({ projectName }) => {
        const parent = scratch("orion-10g-cna2-");
        const dir = join(parent, projectName);
        mkdirSync(join(dir, "src", "app"), { recursive: true });
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify(
            {
              name: projectName,
              private: true,
              dependencies: { next: "16.5.3", react: "19.3.1", "react-dom": "19.3.1" },
              devDependencies: { typescript: "^5" },
            },
            null,
            2,
          ),
          "utf8",
        );
        // The official CNA 16.5.3 shape: .next/dev types are included.
        writeFileSync(
          join(dir, "tsconfig.json"),
          JSON.stringify(
            {
              compilerOptions: { strict: true, jsx: "react-jsx" },
              include: [
                "next-env.d.ts",
                "**/*.ts",
                "**/*.tsx",
                ".next/types/**/*.ts",
                ".next/dev/types/**/*.ts",
              ],
              exclude: ["node_modules"],
            },
            null,
            2,
          ),
          "utf8",
        );
        writeFileSync(join(dir, "next.config.ts"), "export default {};\n", "utf8");
        writeFileSync(join(dir, ".gitignore"), "/node_modules\n", "utf8");
        writeFileSync(
          join(dir, "src/app/layout.tsx"),
          'export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html lang="en" className=""><body>{children}</body></html>;\n}\n',
          "utf8",
        );
        writeFileSync(
          join(dir, "src/app/page.tsx"),
          "export default function Home() {\n  return null;\n}\n",
          "utf8",
        );
        writeFileSync(join(dir, "src/app/globals.css"), '@import "tailwindcss";\n', "utf8");
        return {
          dir,
          flags: officialCnaFlags({
            packageManager: "pnpm",
            reactCompiler: false,
            git: true,
            source: "defaults",
          }),
          version: "16.5.3",
        };
      },
    });
    const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8")) as {
      compilerOptions: Record<string, unknown>;
      include: string[];
      exclude: string[];
    };
    expect(tsconfig.compilerOptions.noUnusedLocals).toBe(true);
    // Include entries are PRESERVED (stripping them would make every next
    // build/dev rewrite the tsconfig — breaking oxfmt --check), and
    // .next/dev in exclude wins over the include pattern for tsc.
    expect(tsconfig.include).toContain(".next/dev/types/**/*.ts");
    expect(tsconfig.include).toContain(".next/types/**/*.ts");
    expect(tsconfig.exclude).toContain(".next/dev");
    expect(tsconfig.exclude).toContain("node_modules");
  });

  it("tsc --noEmit passes with a synthetic .next/dev validator even when include references it", async () => {
    const root = scratch("orion-10g-tsc-run-");
    mkdirSync(join(root, "src", "app"), { recursive: true });
    mkdirSync(join(root, ".next", "dev", "types"), { recursive: true });
    // Strict Orion compiler options INCLUDING noUnusedLocals — and the
    // exact include shape Next 16.5.3 generates for its dev validator.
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
          },
          include: [
            "src/**/*.ts",
            "src/**/*.tsx",
            ".next/types/**/*.ts",
            ".next/dev/types/**/*.ts",
          ],
          // The Task 10G STEP 3 fix: exclusion WINS over the include pattern.
          exclude: ["node_modules", ".next/dev"],
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(join(root, "src/app/page.tsx"), "export const App = () => null;\n", "utf8");
    // The exact Round 3 offender: Next's dev-generated validator with unused types.
    writeFileSync(
      join(root, ".next/dev/types/validator.ts"),
      "export type UnusedValidatorA = { route: string };\nexport type UnusedValidatorB = { route: string };\nexport const neverUsed = { a: 1 };\n",
      "utf8",
    );
    const tsc = runTsc(root);
    expect(`${tsc.status}\n${tsc.output.slice(0, 2000)}`).toBe("0\n");
  });
});

// ── Task 10G STEP 4 — progressive live HMR waves ───────────────────────────

describe("progressive live HMR waves (Task 10G STEP 4)", () => {
  it("flushes the active waves in canonical order with per-wave files", async () => {
    const root = scratch("orion-10g-wave-");
    makeCanvas(root);
    writePristineRecord(root);
    seedNodeModules(root);
    const events: { wave: number; label: string; stage: EmitWaveStage; files: number }[] = [];
    const result = await compileDecidedTree({
      projectRoot: root,
      tree: featureTree(),
      noInstall: true,
      progressive: true,
      waveDelayMs: 0,
      onWaveFlush: (event) =>
        events.push({
          wave: event.wave,
          label: event.label,
          stage: event.stage,
          files: event.files.length,
        }),
    });
    expect(result.ok).toBe(true);
    expect(events.map((event) => event.wave)).toEqual([1, 2, 3, 4]);
    expect(events.map((event) => event.stage)).toEqual(["shell", "form", "display", "complete"]);
    expect(events.every((event) => event.files > 0)).toBe(true);
    // The final workspace is the complete, feature-full emission.
    const workspace = readFileSync(join(root, "src/components/todo-workspace.tsx"), "utf8");
    expect(workspace).toContain("const FILTERS = [");
    expect(workspace).toContain("<Checkbox");
    expect(workspace).toContain("<Badge");
    expect(workspace).not.toContain("data-orion-building");
    // The smoke test regenerated in the final wave.
    expect(readFileSync(join(root, "src/__tests__/base-smoke.test.tsx"), "utf8")).toContain(
      "todo-workspace",
    );
  });

  it("intermediate waves carry exactly their stage's features", async () => {
    const root = scratch("orion-10g-wave2-");
    makeCanvas(root);
    writePristineRecord(root);
    seedNodeModules(root);
    const snapshots = new Map<number, string>();
    const result = await compileDecidedTree({
      projectRoot: root,
      tree: featureTree(),
      noInstall: true,
      progressive: true,
      waveDelayMs: 0,
      onWaveFlush: (event) => {
        snapshots.set(
          event.wave,
          readFileSync(join(root, "src/components/todo-workspace.tsx"), "utf8"),
        );
      },
    });
    expect(result.ok).toBe(true);
    const shell = snapshots.get(1) as string;
    const form = snapshots.get(2) as string;
    const display = snapshots.get(3) as string;
    const complete = snapshots.get(4) as string;
    // Wave 1: shell + header + building indicator, NO interactive features.
    expect(shell).toContain("data-orion-building");
    expect(shell).toContain("<h1");
    expect(shell).not.toContain("handleSubmit");
    expect(shell).not.toContain("useState");
    expect(shell).not.toContain('from "react"');
    // Wave 2: + the input form.
    expect(form).toContain("handleSubmit");
    expect(form).toContain("<Input");
    expect(form).not.toContain("data-orion-building");
    expect(form).not.toContain("<Checkbox");
    // Wave 3: + the checklist with badges.
    expect(display).toContain("<Checkbox");
    expect(display).toContain("<Badge");
    expect(display).not.toContain("const FILTERS = [");
    // Wave 4: + filter tabs (and the final full feature set).
    expect(complete).toContain("const FILTERS = [");
    expect(complete).toContain("<Tabs");
  });

  it("final progressive output is byte-identical to the non-progressive output", async () => {
    const run = (progressive: boolean): { root: string; files: string[] } => {
      const root = scratch(progressive ? "orion-10g-eq-p-" : "orion-10g-eq-n-");
      makeCanvas(root);
      writePristineRecord(root);
      seedNodeModules(root);
      return { root, files: [] };
    };
    const a = run(true);
    const b = run(false);
    const resultA = await compileDecidedTree({
      projectRoot: a.root,
      tree: featureTree(),
      noInstall: true,
      progressive: true,
      waveDelayMs: 0,
    });
    const resultB = await compileDecidedTree({
      projectRoot: b.root,
      tree: featureTree(),
      noInstall: true,
    });
    expect(resultA.ok).toBe(true);
    expect(resultB.ok).toBe(true);
    // Progressive carries the wave record; non-progressive stays atomic.
    expect(resultA.waves.map((wave) => wave.wave)).toEqual([1, 2, 3, 4]);
    expect(resultB.waves).toEqual([]);
    for (const relPath of [
      "src/app/page.tsx",
      "src/components/todo-workspace.tsx",
      "src/app/globals.css",
      "src/app/layout.tsx",
      "src/__tests__/base-smoke.test.tsx",
    ]) {
      expect(readFileSync(join(a.root, relPath), "utf8")).toBe(
        readFileSync(join(b.root, relPath), "utf8"),
      );
    }
    expect([...resultA.files].sort()).toEqual([...resultB.files].sort());
  });

  it("skips waves for undecided features (form-only tree → waves 1 + 2 + 4)", async () => {
    const root = scratch("orion-10g-wave3-");
    makeCanvas(root);
    writePristineRecord(root);
    seedNodeModules(root);
    const spec = FreeformUiSpecSchema.parse({
      appTitle: "Board",
      entityName: "ticket",
      heading: "Board",
      inputPlaceholder: "Add",
      submitLabel: "Add",
      emptyStateText: "Empty.",
      fields: [],
    });
    const tree = buildDecidedUiTree(
      spec,
      {
        rootShell: "top_stack",
        outerSurface: "plain",
        maxWidth: "md",
        hasHeader: true,
        activeRegions: ["form"],
        answers: {},
      },
      { answers: { form__engine: "react_state", form__input_kind: "input" } },
    );
    const waves: number[] = [];
    const result = await compileDecidedTree({
      projectRoot: root,
      tree,
      noInstall: true,
      progressive: true,
      waveDelayMs: 0,
      onWaveFlush: (event) => waves.push(event.wave),
    });
    expect(result.ok).toBe(true);
    // The display wave (3) is skipped — no list/table region was decided.
    expect(waves).toEqual([1, 2, 4]);
    const workspace = readFileSync(join(root, "src/components/ticket-workspace.tsx"), "utf8");
    expect(workspace).toContain("handleSubmit");
    expect(workspace).not.toContain("const FILTERS = [");
    expect(workspace).not.toContain("stats.map");
  });

  it("every emitted wave stage type-checks under the strict tsc gate", async () => {
    const tsc = resolveProjectBinJs(process.cwd(), "typescript", "tsc");
    if (tsc === undefined) {
      throw new Error("workspace typescript/tsc not resolvable");
    }
    // npm packages the emitted code may import (resolved from the workspace).
    const stagedPackages = [
      "react",
      "react-dom",
      "clsx",
      "tailwind-merge",
      "@types/react",
      "@types/react-dom",
      "@types/node",
    ];
    for (const stage of ["shell", "form", "display", "complete"] as const) {
      const root = scratch("orion-10g-tsx-");
      mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
      mkdirSync(join(root, "src", "lib"), { recursive: true });
      // Typed shadcn stubs — the EXACT emitter-integration surfaces (variant,
      // className, aria-label) so the emitted code type-checks faithfully.
      const stubs: Record<string, string> = {
        card: `import * as React from "react";\n\nexport function Card({ children, className }: { children: React.ReactNode; className?: string }) {\n  return <div className={className}>{children}</div>;\n}\nexport function CardHeader({ children, className }: { children: React.ReactNode; className?: string }) {\n  return <div className={className}>{children}</div>;\n}\nexport function CardTitle({ children, className }: { children: React.ReactNode; className?: string }) {\n  return <div className={className}>{children}</div>;\n}\nexport function CardContent({ children, className }: { children: React.ReactNode; className?: string }) {\n  return <div className={className}>{children}</div>;\n}\n`,
        button: `import * as React from "react";\n\nexport interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {\n  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";\n  size?: "default" | "sm" | "lg" | "icon";\n}\n\nexport function Button({ className, variant, size, ...props }: ButtonProps) {\n  return <button className={className} data-variant={variant} data-size={size} {...props} />;\n}\n`,
        input: `import * as React from "react";\n\nexport function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {\n  return <input {...props} />;\n}\n`,
        select: `import * as React from "react";\n\nexport function Select({\n  children,\n  value,\n  onValueChange,\n}: {\n  children: React.ReactNode;\n  value?: string;\n  onValueChange?: (value: string) => void;\n}) {\n  return (\n    <select value={value} onChange={(event) => onValueChange?.(event.target.value)}>\n      {children}\n    </select>\n  );\n}\nexport function SelectTrigger({ children, className, "aria-label": ariaLabel }: { children?: React.ReactNode; className?: string; "aria-label"?: string }) {\n  return <div className={className} aria-label={ariaLabel}>{children}</div>;\n}\nexport function SelectValue({ placeholder }: { placeholder?: string }) {\n  return <span>{placeholder}</span>;\n}\nexport function SelectContent({ children }: { children: React.ReactNode }) {\n  return <>{children}</>;\n}\nexport function SelectItem({ children, value }: { children: React.ReactNode; value: string }) {\n  return <option value={value}>{children}</option>;\n}\n`,
        checkbox: `export interface CheckboxProps {\n  checked?: boolean | "indeterminate";\n  onCheckedChange?: (checked: boolean | "indeterminate") => void;\n  className?: string;\n  disabled?: boolean;\n  id?: string;\n  "aria-label"?: string;\n}\n\nexport function Checkbox({ checked, onCheckedChange, className, disabled, id, "aria-label": ariaLabel }: CheckboxProps) {\n  return (\n    <input\n      type="checkbox"\n      className={className}\n      disabled={disabled}\n      id={id}\n      aria-label={ariaLabel}\n      aria-checked={checked === "indeterminate" ? "mixed" : undefined}\n      checked={checked === true}\n      onChange={(event) => onCheckedChange?.(event.target.checked)}\n    />\n  );\n}\n`,
        badge: `import * as React from "react";\n\nexport function Badge({\n  children,\n  variant,\n  className,\n}: {\n  children: React.ReactNode;\n  variant?: "default" | "secondary" | "destructive" | "outline";\n  className?: string;\n}) {\n  return <span className={className} data-variant={variant}>{children}</span>;\n}\n`,
        tabs: `import * as React from "react";\n\nexport function Tabs({ children, defaultValue, onValueChange }: { children: React.ReactNode; defaultValue?: string; onValueChange?: (value: string) => void }) {\n  return (\n    <div data-default={defaultValue} onChange={(event) => {\n      const target = event.target as HTMLElement;\n      if (target.dataset.value !== undefined) onValueChange?.(target.dataset.value);\n    }}>\n      {children}\n    </div>\n  );\n}\nexport function TabsList({ children }: { children: React.ReactNode }) {\n  return <div>{children}</div>;\n}\nexport function TabsTrigger({ children, value }: { children: React.ReactNode; value: string }) {\n  return <button data-value={value}>{children}</button>;\n}\n`,
        textarea: `import * as React from "react";\n\nexport function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {\n  return <textarea {...props} />;\n}\n`,
      };
      for (const [name, source] of Object.entries(stubs)) {
        writeFileSync(join(root, "src/components/ui", `${name}.tsx`), source, "utf8");
      }
      writeFileSync(
        join(root, "src/lib/utils.ts"),
        'import { clsx, type ClassValue } from "clsx";\nimport { twMerge } from "tailwind-merge";\nexport function cn(...inputs: ClassValue[]): string {\n  return twMerge(clsx(inputs));\n}\n',
        "utf8",
      );
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "wave-canvas", private: true }),
        "utf8",
      );
      // Symlink the workspace's own installs so the emitted code's imports
      // (react types, cn helpers) resolve exactly like emitter-integration.
      const nodeModules = join(root, "node_modules");
      mkdirSync(nodeModules, { recursive: true });
      for (const name of stagedPackages) {
        const source = resolveWorkspacePackage(name);
        if (source === undefined) {
          throw new Error(`could not resolve ${name} from the workspace`);
        }
        const link = join(nodeModules, ...name.split("/"));
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(source, link, "dir");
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
      const vfs = createVfs();
      emitDecidedUiTree(featureTree(), vfs, { waveStage: stage });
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
      expect(
        `${status}\n${output.slice(0, 2000)}`,
        `wave stage "${stage}" must compile cleanly`,
      ).toBe("0\n");
    }
  }, 240_000);
});

describe("clean canvas without a pristine record still conflicts (guard preserved)", () => {
  it("a non-pristine user-edited page.tsx keeps demanding --overwrite", async () => {
    const root = scratch("orion-10g-guard-");
    makeCanvas(root);
    seedNodeModules(root);
    await expect(
      compileDecidedTree({ projectRoot: root, tree: featureTree(), noInstall: true }),
    ).rejects.toThrow(/user-owned/);
  });
});

describe("wave emitter parity (Task 10G STEP 4)", () => {
  it("the shell stage drops every interactive region from the emission", () => {
    const vfs = createVfs();
    emitDecidedUiTree(featureTree(), vfs, { waveStage: "shell" });
    const workspace = vfs.readFile("src/components/todo-workspace.tsx");
    expect(workspace).toContain("data-orion-building");
    expect(workspace).not.toContain("useState");
    expect(workspace).not.toContain("useEffect");
    expect(workspace).not.toContain("handleSubmit");
    expect(existsSync("nonexistent")).toBe(false);
  });
});
