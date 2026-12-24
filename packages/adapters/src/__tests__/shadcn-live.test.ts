import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShadcnMeta } from "../adapters/shadcn";

/**
 * `fetchLiveShadcnMeta` limb coverage: the live re-capture path (package
 * root resolved via `resolvePackageRoot`, preset axes imported from the real
 * installed `shadcn` devDependency) plus every verified-snapshot fallback
 * limb (package missing, invalid preset shape, empty axis, import failure).
 */

describe("fetchLiveShadcnMeta (live, real installed shadcn)", () => {
  it("re-reads the live preset axes from the installed shadcn package", async () => {
    const { fetchLiveShadcnMeta } = await import("../adapters/shadcn");
    const meta = await fetchLiveShadcnMeta();
    expect(meta.version).toBe("4.24.1");
    expect(Array.isArray(meta.axes.style)).toBe(true);
    expect(meta.axes.style.length).toBeGreaterThan(0);
    expect(meta.defaults.style).toBe("nova");
    expect(meta.primitives.length).toBeGreaterThan(0);
  });
});

describe("fetchLiveShadcnMeta fallback limbs", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("shadcn/preset");
  });

  it("returns the verified snapshot when the preset export shape is invalid", async () => {
    vi.doMock("shadcn/preset", () => ({ PRESET_STYLES: "not-an-array" }));
    const { fetchLiveShadcnMeta, SHADCN_SNAPSHOT_META } = await import("../adapters/shadcn");
    const meta = await fetchLiveShadcnMeta();
    expect(meta).toEqual(SHADCN_SNAPSHOT_META);
    expect(meta.version).toBe("4.24.1");
  });

  it("returns the verified snapshot when a preset axis is empty", async () => {
    vi.doMock("shadcn/preset", () => ({ PRESET_STYLES: [] }));
    const { fetchLiveShadcnMeta, SHADCN_SNAPSHOT_META } = await import("../adapters/shadcn");
    const meta = await fetchLiveShadcnMeta();
    expect(meta).toEqual(SHADCN_SNAPSHOT_META);
    expect(meta.axes.style.length).toBeGreaterThan(0);
  });

  it("returns the verified snapshot when the preset module fails to load", async () => {
    vi.doMock("shadcn/preset", () => {
      throw new Error("simulated preset load failure");
    });
    const { fetchLiveShadcnMeta, SHADCN_SNAPSHOT_META } = await import("../adapters/shadcn");
    const meta = await fetchLiveShadcnMeta();
    expect(meta).toEqual(SHADCN_SNAPSHOT_META);
  });
});

describe("shadcn adapter meta edges", () => {
  it("skips preset axes that carry fewer than two values", async () => {
    const { extractShadcnOptions, SHADCN_SNAPSHOT_META } = await import("../adapters/shadcn");
    const singleValueMeta: ShadcnMeta = {
      ...SHADCN_SNAPSHOT_META,
      axes: { ...SHADCN_SNAPSHOT_META.axes, font: ["inter"] },
    };
    const options = extractShadcnOptions(singleValueMeta);
    expect(options.find((option) => option.key === "shadcn__font")).toBeUndefined();
    // Every other axis still reflects.
    expect(options.find((option) => option.key === "shadcn__style")).toBeDefined();
  });

  it("throws CONFIG_INVALID when the adapter receives no preset metadata", async () => {
    const { createShadcnAdapter } = await import("../adapters/shadcn");
    const { OrionError } = await import("@orionstack/core");
    const brokenMeta = {} as unknown as ShadcnMeta;
    const adapter = createShadcnAdapter(brokenMeta);
    await expect(adapter.extract("/tmp/anywhere")).rejects.toThrowError(OrionError);
  });
});
