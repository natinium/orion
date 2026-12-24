import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  extractShadcnOptions,
  fetchLiveShadcnMeta,
  SHADCN_SNAPSHOT_META,
} from "../adapters/shadcn";
import { extractTailwindOptions } from "../adapters/tailwind";
import { createTanstackTableAdapter } from "../adapters/tanstack";
import { createNextjsAdapter, BLOCKLISTED_NEXT_KEYS } from "../adapters/nextjs";
import { validateGoogleQuestion } from "../google-contract";

/**
 * REAL reflection tests — these run against the adapters package's actual
 * devDependencies (`shadcn@4.24.1`, `@tanstack/react-table@9.3.1`,
 * `next@16.5.3`) installed under node_modules, plus a synthetic Tailwind
 * stylesheet fixture. Zero mocked reflection: if upstream changes shape,
 * these tests fail loudly instead of drifting silently.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-adapters-fixture-"));
/** Real reflection root: the adapters package itself (devDeps installed). */
const adaptersRoot = resolve(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("shadcn adapter (real snapshot of shadcn@4.24.1)", () => {
  const options = extractShadcnOptions(SHADCN_SNAPSHOT_META);

  it("reflects every real preset axis as a validated choice question", () => {
    const axes = options.filter((option) => option.key.startsWith("shadcn__"));
    const expectedAxes = [
      "shadcn__style",
      "shadcn__base",
      "shadcn__baseColor",
      "shadcn__theme",
      "shadcn__font",
      "shadcn__radius",
      "shadcn__iconLibrary",
      "shadcn__menuColor",
      "shadcn__menuAccent",
    ];
    for (const key of expectedAxes) {
      const option = axes.find((entry) => entry.key === key);
      expect(option, key).toBeDefined();
      expect(Object.keys(option?.criteria ?? {}).length).toBeGreaterThanOrEqual(2);
      validateGoogleQuestion(option as never);
    }
  });

  it("stamps the real shadcn version and real axis values", () => {
    const style = options.find((option) => option.key === "shadcn__style");
    expect(style?.libraryVersion).toBe("4.24.1");
    expect(Object.keys(style?.criteria ?? {})).toContain("nova");
    expect(Object.keys(style?.criteria ?? {})).toContain("rhea");
  });

  it("reflects real button/badge variant maps", () => {
    const button = options.find((option) => option.key === "shadcn__button_variant");
    expect(Object.keys(button?.criteria ?? {})).toEqual([
      "default",
      "destructive",
      "outline",
      "secondary",
      "ghost",
      "link",
    ]);
    const badge = options.find((option) => option.key === "shadcn__badge_variant");
    expect(Object.keys(badge?.criteria ?? {})).toEqual([
      "default",
      "secondary",
      "destructive",
      "outline",
    ]);
    const size = options.find((option) => option.key === "shadcn__button_size");
    expect(Object.keys(size?.criteria ?? {})).toEqual(["default", "sm", "lg", "icon"]);
  });

  it("marks preset axes unwired when the emitter does not handle them", () => {
    const base = options.find((option) => option.key === "shadcn__base");
    expect(base?.compilerSupported).toBe(false);
    const style = options.find((option) => option.key === "shadcn__style");
    expect(style?.compilerSupported).toBe(true);
  });

  it("every reflected option passes the google contract", () => {
    for (const option of options) {
      validateGoogleQuestion(option);
    }
    expect(options.length).toBeGreaterThanOrEqual(12);
  });

  it("live refresh falls back to the verified snapshot offline", async () => {
    const meta = await fetchLiveShadcnMeta();
    // Inside the monorepo the devDependency resolves and the axes match the
    // snapshot (captured from the same version); outside it, the snapshot
    // is returned unchanged. Either way the shape contract holds.
    expect(meta.axes.style).toEqual(SHADCN_SNAPSHOT_META.axes.style);
    expect(meta.buttonVariants).toEqual(SHADCN_SNAPSHOT_META.buttonVariants);
  });
});

describe("tailwind adapter (real css parsing)", () => {
  it("parses a shadcn-style globals.css and emits validated options", () => {
    const cssRoot = join(tempRoot, "tw-project");
    const srcApp = join(cssRoot, "src", "app");
    mkdirSync(srcApp, { recursive: true });
    writeFileSync(
      join(srcApp, "globals.css"),
      '@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n:root {\n  --radius: 0.625rem;\n}\n@theme inline {\n  --radius-md: calc(var(--radius) - 2px);\n}\n',
    );
    const options = extractTailwindOptions(cssRoot);
    expect(options.length).toBeGreaterThanOrEqual(8);
    const darkReady = options.find((option) => option.key === "tailwind__dark_tokens_ready");
    expect(darkReady?.defaultValue).toBe(true);
    const themeReady = options.find((option) => option.key === "tailwind__theme_block_ready");
    expect(themeReady?.defaultValue).toBe(true);
    const radiusToken = options.find((option) => option.key === "tailwind__radius_token");
    expect(radiusToken?.defaultValue).toBe("0.625rem");
    for (const option of options) {
      validateGoogleQuestion(option);
    }
  });

  it("degrades gracefully without a stylesheet", () => {
    const emptyRoot = join(tempRoot, "tw-empty");
    mkdirSync(emptyRoot, { recursive: true });
    const options = extractTailwindOptions(emptyRoot);
    const themeReady = options.find((option) => option.key === "tailwind__theme_block_ready");
    expect(themeReady?.defaultValue).toBe(false);
    expect(options.find((option) => option.key === "tailwind__radius_token")).toBeUndefined();
  });
});

describe("tanstack table adapter (real .d.ts reflection)", () => {
  it("extracts real TableOptions flags from the installed @tanstack/react-table", async () => {
    const adapter = createTanstackTableAdapter();
    const options = await adapter.extract(adaptersRoot);
    const keys = options.map((option) => option.key);
    // REAL flags from the installed declaration file:
    expect(keys).toContain("table__enableSorting");
    expect(keys).toContain("table__enableColumnFilters");
    expect(keys).toContain("table__enableGlobalFilter");
    // Compiler wiring shield: only emitter-wired keys are supported.
    const sorting = options.find((option) => option.key === "table__enableSorting");
    expect(sorting?.compilerSupported).toBe(true);
    expect(sorting?.libraryVersion).toBe("9.3.1");
    // Callbacks and function props never leak.
    for (const option of options) {
      expect(option.key.startsWith("table__on")).toBe(false);
      expect(option.key.startsWith("table__get")).toBe(false);
    }
  });
});

describe("nextjs adapter (real .d.ts reflection)", () => {
  it("extracts safe NextConfig options and excludes the blocklist", async () => {
    const adapter = createNextjsAdapter();
    const options = await adapter.extract(adaptersRoot);
    expect(options.length).toBeGreaterThan(0);
    const keys = options.map((option) => option.key);
    for (const blocked of BLOCKLISTED_NEXT_KEYS) {
      expect(keys).not.toContain(`next__${blocked}`);
    }
    expect(keys).not.toContain("next__distDir");
    // Nothing in the Next.js config surface is wired by the UI emitter yet.
    for (const option of options) {
      expect(option.compilerSupported).toBe(false);
      expect(option.libraryVersion).toBe("16.5.3");
    }
  });
});
