import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { UnifiedOption } from "../types";

/**
 * Snapshot-fallback version stamping: when the exact installed version cannot
 * be resolved from the project root, the registry falls back to the verified
 * snapshot constants (`snapshotLibraryVersion`) instead of guessing. The
 * `resolveInstalledVersion` resolver is patched to fail for the two
 * snapshot-driven libraries while every other library stays real.
 */

vi.mock("../versions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../versions")>();
  return {
    ...actual,
    resolveInstalledVersion: (projectRoot: string, packageName: string): string | undefined =>
      packageName === "shadcn" || packageName === "tailwindcss"
        ? undefined
        : actual.resolveInstalledVersion(projectRoot, packageName),
  };
});

/** The adapters package root (this suite runs inside `packages/adapters`). */
const adaptersRoot = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

describe("registry snapshot-fallback version stamping", () => {
  it("stamps shadcn from the verified snapshot when resolution fails", async () => {
    const { buildUnifiedOptionRegistry } = await import("../registry");
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    expect(snapshot.libraries["shadcn"]).toBe("4.24.1");
  });

  it("stamps tailwind through the manifest fallback resolver", async () => {
    const { buildUnifiedOptionRegistry } = await import("../registry");
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    expect(snapshot.libraries["tailwind"]).toBe("4.3.5");
  });

  it("omits the library stamp when no fallback exists (tanstack/nextjs keep real versions)", async () => {
    const { buildUnifiedOptionRegistry } = await import("../registry");
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    // Real resolution still works for the reflection-driven libraries.
    expect(snapshot.libraries["tanstack-table"]).toBe("9.3.1");
    expect(snapshot.libraries["tanstack-form"]).toBe("1.33.6");
    expect(snapshot.libraries["nextjs"]).toBe("16.5.3");
  });

  it("keeps the registry valid and key-unique under patched resolution", async () => {
    const { buildUnifiedOptionRegistry, OptionRegistrySnapshotSchema } =
      await import("../registry");
    const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
    const keys = snapshot.options.map((option) => option.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(OptionRegistrySnapshotSchema.safeParse(snapshot).success).toBe(true);
  });
});

describe("createOptionSearch documents without criteria", () => {
  it("indexes options whose criteria are undefined and still returns hits", async () => {
    const { createOptionSearch } = await import("../registry");
    const option: UnifiedOption = {
      key: "grammar__plain_flag",
      library: "grammar",
      libraryVersion: "grammar",
      category: "page_structure",
      kind: "boolean",
      instructions: "Decide whether the plain structural flag applies to the composed UI.",
      criteria: undefined,
      defaultValue: false,
      compilerSupported: true,
    };
    const { search } = createOptionSearch([option]);
    const hits = search("plain flag", 5);
    expect(hits.length).toBe(1);
    expect(hits[0]?.key).toBe("grammar__plain_flag");
    expect(hits[0]?.library).toBe("grammar");
  });
});
