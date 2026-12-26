import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { DecidedUiTree } from "@orionstack/ai";
import { FreeformUiSpecSchema, buildDecidedUiTree } from "@orionstack/ai";
import { compileDecidedTree, generateCanvasSmokeTest } from "../index";
import { GENERATED_CANVAS_TEST_MARKER, flushVfsWithGuardrails } from "../guardrails/flush";
import { createVfs } from "../vfs";

/**
 * Task 10E STEP 2 + STEP 3 + STEP 4b/4c:
 * - loopOwnedPaths lets the SAME decision-loop run update its own earlier
 *   output without `--overwrite` (the EXIT_CODE=2 self-overwrite dogfood bug).
 * - `orion build` regenerates the machine-managed canvas smoke test.
 * - install is skipped when every required package is present on disk.
 * - per-stage timings ride every compile result.
 */

const tempRoots: string[] = [];
afterAll(() => {
  for (const root of tempRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function makeCanvas(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-loop-own-"));
  tempRoots.push(root);
  mkdirSync(join(root, "src", "app"), { recursive: true });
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
        // Mirrors the retry scenario: step 1 already merged every required
        // dependency into the manifest (zod + the shadcn payload deps).
        dependencies: {
          "class-variance-authority": "0.7.1",
          cn: "0.5.2",
          clsx: "2.1.1",
          "lucide-react": "1.94.0",
          "radix-ui": "1.9.1",
          "tailwind-merge": "3.7.3",
          zod: "4.3.5",
        },
        devDependencies: {},
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(join(root, "src/app/globals.css"), "@theme inline {}\n", "utf8");
  writeFileSync(join(root, "src/app/layout.tsx"), "export default {}\n", "utf8");
  return root;
}

function todoTree(): DecidedUiTree {
  const spec = FreeformUiSpecSchema.parse({
    appTitle: "Orion Todo",
    entityName: "todo",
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
      activeRegions: ["form", "list"],
      answers: {},
    },
    { answers: { list__has_toggle_checkbox: true } },
  );
}

describe("flushVfsWithGuardrails — loop-owned paths (Task 10E STEP 2)", () => {
  it("blocks a second conflicting write WITHOUT loopOwnedPaths (user-owned)", async () => {
    const root = makeCanvas();
    const first = createVfs();
    first.writeFile("src/app/page.tsx", "first\n");
    const written = await flushVfsWithGuardrails({ projectRoot: root, vfs: first });
    expect(written.written).toContain("src/app/page.tsx");

    const second = createVfs();
    second.writeFile("src/app/page.tsx", "second\n");
    await expect(flushVfsWithGuardrails({ projectRoot: root, vfs: second })).rejects.toThrow(
      /Refusing to overwrite user-owned/,
    );
  });

  it("allows the SAME run to update its own output WITH loopOwnedPaths", async () => {
    const root = makeCanvas();
    const first = createVfs();
    first.writeFile("src/app/page.tsx", "first\n");
    await flushVfsWithGuardrails({ projectRoot: root, vfs: first });

    const second = createVfs();
    second.writeFile("src/app/page.tsx", "second\n");
    const result = await flushVfsWithGuardrails({
      projectRoot: root,
      vfs: second,
      loopOwnedPaths: ["src/app/page.tsx"],
    });
    expect(result.conflicts).toHaveLength(0);
    expect(result.updated).toContain("src/app/page.tsx");
    expect(readFileSync(join(root, "src/app/page.tsx"), "utf8")).toBe("second\n");

    // Pre-existing USER files stay protected even when loopOwnedPaths is set.
    const third = createVfs();
    third.writeFile("src/app/page.tsx", "third\n");
    third.writeFile("user-notes.md", "mine\n");
    writeFileSync(join(root, "user-notes.md"), "original\n", "utf8");
    await expect(
      flushVfsWithGuardrails({
        projectRoot: root,
        vfs: third,
        loopOwnedPaths: ["src/app/page.tsx"],
      }),
    ).rejects.toThrow(/user-notes\.md/);
  });
});

/** Pre-seeds node_modules stubs so NO install is ever needed in these tests. */
function seedNodeModules(root: string): void {
  for (const name of [
    "zod",
    "cn",
    "radix-ui",
    "class-variance-authority",
    "clsx",
    "tailwind-merge",
    "lucide-react",
  ]) {
    mkdirSync(join(root, "node_modules", ...name.split("/")), { recursive: true });
    writeFileSync(
      join(root, "node_modules", ...name.split("/"), "package.json"),
      JSON.stringify({ name, version: "0.0.0" }),
      "utf8",
    );
  }
}

describe("compileDecidedTree — smoke regeneration + skip-install + timings", () => {
  it("regenerates the machine-managed canvas smoke test (marker-gated)", async () => {
    const root = makeCanvas();
    // Present + machine-managed → regenerated for the compiled workspace.
    mkdirSync(join(root, "src", "__tests__"), { recursive: true });
    writeFileSync(
      join(root, "src/__tests__/base-smoke.test.tsx"),
      `// ${GENERATED_CANVAS_TEST_MARKER} — old\nold();\n`,
      "utf8",
    );
    // node_modules carries zod so the install is skipped entirely.
    mkdirSync(join(root, "node_modules", "zod"), { recursive: true });
    writeFileSync(join(root, "node_modules/zod/package.json"), '{"name":"zod"}', "utf8");

    const result = await compileDecidedTree({
      projectRoot: root,
      tree: todoTree(),
      noInstall: true,
    });
    expect(result.ok).toBe(true);
    const smoke = readFileSync(join(root, "src/__tests__/base-smoke.test.tsx"), "utf8");
    expect(smoke).toContain(GENERATED_CANVAS_TEST_MARKER);
    expect(smoke).toContain("todo-workspace");
    expect(smoke).toContain('name: "Todos"');
    // Timings ride every compile result (Task 10E STEP 4c).
    expect(result.timingsMs.totalMs).toBeGreaterThan(0);
    expect(result.timingsMs.emitMs).toBeGreaterThan(0);
    // Task 10F STEP 4: the loop-facing `timings` view mirrors `timingsMs`
    // (minus the compile total) — the decision loop's compile callback
    // returns this result directly, so these propagate structurally into
    // `orion build --json` (the live Round 2 mapping gap reported them 0).
    expect(result.timings.emitMs).toBe(result.timingsMs.emitMs);
    expect(result.timings.shadcnMs).toBe(result.timingsMs.shadcnMs);
    expect(result.timings.flushMs).toBe(result.timingsMs.flushMs);
    expect(result.timings.oxfmtMs).toBe(result.timingsMs.oxfmtMs);
    expect(result.timings.pnpmInstallMs).toBe(result.timingsMs.pnpmInstallMs);
    expect(result.timings.emitMs).toBeGreaterThan(0);
  });

  it("leaves a user-edited smoke test alone (no marker → conflict semantics)", async () => {
    const root = makeCanvas();
    seedNodeModules(root);
    mkdirSync(join(root, "src", "__tests__"), { recursive: true });
    writeFileSync(
      join(root, "src/__tests__/base-smoke.test.tsx"),
      "// my own hand-written test\n",
      "utf8",
    );

    // The untouched user file is a hard fail-fast conflict (exit-code-2
    // semantics preserved for genuinely user-owned files).
    await expect(compileDecidedTree({ projectRoot: root, tree: todoTree() })).rejects.toThrow(
      /user-owned/,
    );
    expect(readFileSync(join(root, "src/__tests__/base-smoke.test.tsx"), "utf8")).toBe(
      "// my own hand-written test\n",
    );
  });

  it("skips the package-manager install when every required dep is on disk", async () => {
    const root = makeCanvas();
    // zod + every shadcn payload dep declared AND present in node_modules.
    seedNodeModules(root);

    const result = await compileDecidedTree({ projectRoot: root, tree: todoTree() });
    expect(result.installRan).toBe(false);
    expect(result.output).toContain("install skipped");
    expect(result.timingsMs.pnpmInstallMs).toBe(0);
    expect(result.ok).toBe(true);
  });

  it("generateCanvasSmokeTest gates the heading assertion on hasHeader", () => {
    const tree = todoTree();
    const withHeader = generateCanvasSmokeTest(tree);
    expect(withHeader).toContain('getByRole("heading"');
    const noHeader = generateCanvasSmokeTest({
      ...tree,
      layout: { ...tree.layout, hasHeader: false },
    });
    expect(noHeader).not.toContain("getByRole");
  });
});
