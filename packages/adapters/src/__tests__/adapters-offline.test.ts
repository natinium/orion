import { describe, expect, it, vi } from "vitest";

/**
 * Package-absence limbs: with package resolution patched to fail, the
 * ts-morph adapters must reflect NOTHING (never guess) instead of throwing.
 * The mock also isolates these suites from vitest's NODE_PATH resolution,
 * which would otherwise find the real monorepo store copies.
 */

vi.mock("../versions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../versions")>();
  return {
    ...actual,
    resolvePackageRoot: () => undefined,
    resolveInstalledVersion: () => undefined,
  };
});

describe("adapters without installed packages reflect nothing", () => {
  it("tanstack table adapter returns an empty set", async () => {
    const { createTanstackTableAdapter } = await import("../adapters/tanstack");
    const options = await createTanstackTableAdapter().extract("/tmp/orion-offline-anywhere");
    expect(options).toEqual([]);
  });

  it("tanstack form adapter returns an empty set", async () => {
    const { createTanstackFormAdapter } = await import("../adapters/tanstack");
    const options = await createTanstackFormAdapter().extract("/tmp/orion-offline-anywhere");
    expect(options).toEqual([]);
  });

  it("nextjs adapter returns an empty set", async () => {
    const { createNextjsAdapter } = await import("../adapters/nextjs");
    const options = await createNextjsAdapter().extract("/tmp/orion-offline-anywhere");
    expect(options).toEqual([]);
  });

  it("resolvePackageTypesFile returns undefined when the package cannot resolve", async () => {
    const { resolvePackageTypesFile } = await import("../adapters/dts-inspect");
    expect(resolvePackageTypesFile("/tmp/orion-offline-anywhere", "next")).toBeUndefined();
  });
});
