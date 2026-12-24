import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildUnifiedOptionRegistry, createOptionSearch } from "../registry";
import { GOOGLE_KEY_PATTERN } from "../google-contract";
import { DENSITY_UTILITY_MAP } from "../adapters/tailwind";

/**
 * Registry integration: builds the FULL unified registry over a real
 * project root (the adapters package itself, whose devDependencies hold the
 * reflected libraries) and asserts the Google contract, key uniqueness, and
 * version stamping end-to-end.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-adapters-registry-"));
const adaptersRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

beforeAll(() => {
  // A globals.css so the tailwind adapter reflects real token anchors.
  const srcApp = join(tempRoot, "src", "app");
  mkdirSync(srcApp, { recursive: true });
  writeFileSync(
    join(srcApp, "globals.css"),
    '@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n:root {\n  --radius: 0.625rem;\n}\n@theme inline {\n  --radius-md: calc(var(--radius) - 2px);\n}\n',
  );
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("buildUnifiedOptionRegistry", () => {
  it("builds a validated, key-unique registry from real adapters", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    expect(snapshot.generatedAt).toBeTruthy();

    const keys = snapshot.options.map((option) => option.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(GOOGLE_KEY_PATTERN.test(key)).toBe(true);
    }
    // Libraries reflected from real installed packages.
    expect(snapshot.libraries["shadcn"]).toBe("4.24.1");
    expect(snapshot.libraries["tanstack-table"]).toBe("9.3.1");
    expect(snapshot.libraries["nextjs"]).toBe("16.5.3");
    expect(snapshot.libraries["tailwind"]).toBe("4.3.5");
    // The snapshot contains every adapter's contribution.
    for (const library of ["shadcn", "tailwind", "tanstack-table", "nextjs"]) {
      expect(snapshot.options.some((option) => option.library === library)).toBe(true);
    }
  });

  it("reflects against the given project root (stylesheet-driven)", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: tempRoot });
    const darkReady = snapshot.options.find(
      (option) => option.key === "tailwind__dark_tokens_ready",
    );
    expect(darkReady?.defaultValue).toBe(true);
  });

  it("is deterministic (identical options, fresh timestamp only)", async () => {
    const first = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const second = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    expect(first.options).toEqual(second.options);
    expect(first.libraries).toEqual(second.libraries);
  });

  it("returns sorted options for stable output", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const keys = snapshot.options.map((option) => option.key);
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
  });
});

describe("createOptionSearch", () => {
  it("ranks relevant options and returns structured hits", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const { search } = createOptionSearch(snapshot.options);
    const hits = search("button variant", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(5);
    expect(hits[0]?.key).toBe("shadcn__button_variant");
    for (const hit of hits) {
      expect(hit.library).toBeTruthy();
      expect(hit.instructions).toBeTruthy();
      expect(hit.score).toBeGreaterThan(0);
    }
  });

  it("returns an empty array for empty queries", () => {
    const { search } = createOptionSearch([]);
    expect(search("")).toEqual([]);
    expect(search("   ")).toEqual([]);
  });

  it("fuzzy-matches across library namespaces", async () => {
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const { search } = createOptionSearch(snapshot.options);
    const hits = search("radius", 5);
    expect(hits.some((hit) => hit.key.includes("radius"))).toBe(true);
  });
});

describe("density emitter contract", () => {
  it("maps every density choice to real tailwind utilities", () => {
    expect(DENSITY_UTILITY_MAP.compact.padding).toMatch(/^p-\d+$/);
    expect(DENSITY_UTILITY_MAP.spacious.gap).toMatch(/^gap-\d+$/);
  });
});
