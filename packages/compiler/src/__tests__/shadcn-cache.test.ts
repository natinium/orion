import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createVfs } from "../vfs";
import {
  collectMissingDependencies,
  installShadcnComponents,
  readShadcnAliases,
  resolveShadcnStyle,
  rewriteRegistryImports,
  ShadcnRegistryCache,
  type ShadcnRegistryPayload,
} from "../shadcn-cache";

/**
 * ShadcnRegistryCache: cache hit/miss (offline via injected fetch), alias
 * rewriting onto project aliases, and missing-dependency extraction.
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-shadcn-cache-"));
  roots.push(dir);
  return dir;
}

/** Minimal realistic new-york-v4 button payload (imports real packages). */
function payload(name: string, dependencies: string[]): ShadcnRegistryPayload {
  return {
    name,
    type: "registry:ui",
    dependencies,
    files: [
      {
        path: `registry/new-york-v4/ui/${name}.tsx`,
        type: "registry:ui",
        content: `import { cn } from "@/lib/utils";\nimport { Slot } from "@/registry/new-york-v4/ui/slot";\n\nexport function ${name}() {\n  return null;\n}\n`,
      },
    ],
  };
}

function fixtureFetch(): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0]) => {
    const target = String(url);
    const name = target.split("/").at(-1)?.replace(".json", "") ?? "";
    const known = ["button", "badge", "card"];
    if (!known.includes(name)) {
      return new Response("not found", { status: 404 });
    }
    const deps = name === "button" ? ["cn", "radix-ui"] : ["cn"];
    return new Response(JSON.stringify(payload(name, deps)), { status: 200 });
  }) as typeof fetch;
}

function writeCanvas(dir: string): void {
  const { mkdirSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  mkdirSync(join(dir, "src", "lib"), { recursive: true });
  writeFileSync(
    join(dir, "components.json"),
    `${JSON.stringify({
      style: "new-york",
      aliases: { components: "@/components", ui: "@/components/ui", utils: "@/lib/utils" },
      tailwind: { baseColor: "neutral" },
    })}\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "canvas", dependencies: { cn: "1.0.0" } })}\n`,
    "utf8",
  );
}

describe("ShadcnRegistryCache", () => {
  it("fetches on miss (injected fetch) and caches to disk for hits", async () => {
    const dir = scratch();
    const cache = new ShadcnRegistryCache({
      cacheDir: join(dir, "cache"),
      fetchFn: fixtureFetch(),
    });
    const miss = await cache.fetchComponent("button");
    expect(miss.cacheHit).toBe(false);
    expect(miss.payload.dependencies).toEqual(["cn", "radix-ui"]);
    const files = readdirSync(join(dir, "cache"));
    expect(files).toContain("button.json");

    // Same instance: memory hit. New instance: disk hit (no fetch needed).
    const second = new ShadcnRegistryCache({
      cacheDir: join(dir, "cache"),
      fetchFn: fixtureFetch(),
    });
    const hit = await second.fetchComponent("button");
    expect(hit.cacheHit).toBe(true);
    expect(hit.payload.files[0]?.content).toContain("@/registry/new-york-v4/ui/slot");
  });

  it("heals a poisoned cache entry by re-fetching real content (Task 10C)", async () => {
    const dir = scratch();
    const cacheDir = join(dir, "cache");
    // Seed the cache with the stub-like payload observed live in the wild
    // (placeholder `return null` body, under 80 chars of real content).
    const poisoned = {
      name: "button",
      type: "registry:ui",
      dependencies: [],
      files: [
        {
          path: "registry/new-york-v4/ui/button.tsx",
          type: "registry:ui",
          content:
            'import { cn } from "@/lib/utils";\n\nexport function button() {\n  return null;\n}\n',
        },
      ],
    };
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "button.json"), JSON.stringify(poisoned), "utf8");

    const cache = new ShadcnRegistryCache({ cacheDir, fetchFn: fixtureFetch() });
    const healed = await cache.fetchComponent("button");
    expect(healed.cacheHit).toBe(false); // the poisoned entry must be re-fetched
    expect(healed.payload.dependencies).toEqual(["cn", "radix-ui"]);
    expect(healed.payload.files[0]?.content).toContain("@/registry/new-york-v4/ui/slot");
    // The healed payload replaces the poisoned file on disk.
    const hit = await cache.fetchComponent("button");
    expect(hit.cacheHit).toBe(true);
    expect(hit.payload.dependencies).toEqual(["cn", "radix-ui"]);
  });

  it("surfaces a typed error on registry 404s", async () => {
    const dir = scratch();
    const cache = new ShadcnRegistryCache({
      cacheDir: join(dir, "cache"),
      fetchFn: fixtureFetch(),
    });
    await expect(cache.fetchComponent("does-not-exist")).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
  });

  it("rewrites registry imports onto project aliases (utils + ui)", () => {
    const rewritten = rewriteRegistryImports(payload("x", []).files[0]?.content ?? "", {
      components: "@/components",
      ui: "@/components/ui",
      utils: "@/lib/my-utils",
    });
    expect(rewritten).toContain('from "@/lib/my-utils"');
    expect(rewritten).toContain('from "@/components/ui/slot"');
    expect(rewritten).not.toContain("@/registry");
  });
});

describe("installShadcnComponents", () => {
  it("writes alias-rewritten files into the VFS and lists missing deps", async () => {
    const dir = scratch();
    writeCanvas(dir);
    const vfs = createVfs();
    const result = await installShadcnComponents({
      projectRoot: dir,
      components: ["button", "badge", "card"],
      vfs,
      fetchFn: fixtureFetch(),
      cacheDir: join(dir, "cache"),
    });
    expect(result.components).toEqual(["button", "badge", "card"]);
    // cn is declared in the fixture package.json; radix-ui is missing.
    expect(result.missingDependencies).toEqual(["radix-ui"]);
    const files = vfs.listFiles();
    expect(files).toContain("src/components/ui/button.tsx");
    expect(files).toContain("src/components/ui/badge.tsx");
    expect(vfs.readFile("src/components/ui/button.tsx")).toContain('from "@/lib/utils"');
  });
});

describe("alias + style helpers", () => {
  it("maps the new-york style to new-york-v4", () => {
    expect(resolveShadcnStyle({ style: "new-york" })).toBe("new-york-v4");
    expect(resolveShadcnStyle({ style: "default" })).toBe("new-york-v4");
    expect(resolveShadcnStyle({ style: "custom-style" })).toBe("custom-style");
  });

  it("readShadcnAliases fails fast without components.json", () => {
    const dir = scratch();
    expect(() => readShadcnAliases(dir)).toThrowError(/components\.json/);
  });

  it("collectMissingDependencies merges dependency sections", () => {
    const missing = collectMissingDependencies(payload("x", ["cn", "radix-ui", "clsx"]), {
      dependencies: { cn: "1.0.0" },
      devDependencies: { clsx: "2.0.0" },
    });
    expect(missing).toEqual(["radix-ui"]);
  });
});
