import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  makeWorkspaceVersionResolver,
  publishedPackageDirs,
  rewriteWorkspaceDeps,
  stagePackageForPublish,
} from "../lib/local-publish.mjs";

/**
 * Unit coverage for the shared local-publish plumbing. The regression this
 * pins: `npm publish` does NOT rewrite pnpm `workspace:*` protocols, and an
 * unrewritten manifest makes downstream `npm install -g @orionstack/cli`
 * die with a silent exit 1 (observed live during Task 10C-Fix).
 */

// Vitest executes from the repo root, which doubles as the workspace root.
const WORKSPACE_ROOT = process.cwd();

describe("rewriteWorkspaceDeps", () => {
  const resolve = (name) =>
    name === "@orionstack/core" ? "0.1.0" : name === "@orionstack/ai" ? "0.2.3" : undefined;

  it("rewrites workspace:* to the exact workspace version", () => {
    const out = rewriteWorkspaceDeps(
      { dependencies: { "@orionstack/core": "workspace:*", commander: "15.1.0" } },
      resolve,
    );
    expect(out.dependencies["@orionstack/core"]).toBe("0.1.0");
    expect(out.dependencies.commander).toBe("15.1.0");
  });

  it("preserves ^ and ~ prefixes from workspace:^ / workspace:~", () => {
    const out = rewriteWorkspaceDeps(
      {
        dependencies: { "@orionstack/core": "workspace:^" },
        peerDependencies: { "@orionstack/ai": "workspace:~" },
      },
      resolve,
    );
    expect(out.dependencies["@orionstack/core"]).toBe("^0.1.0");
    expect(out.peerDependencies["@orionstack/ai"]).toBe("~0.2.3");
  });

  it("rewrites every dependency field independently", () => {
    const out = rewriteWorkspaceDeps(
      {
        dependencies: { "@orionstack/core": "workspace:*" },
        optionalDependencies: { "@orionstack/ai": "workspace:*" },
      },
      resolve,
    );
    expect(out.dependencies["@orionstack/core"]).toBe("0.1.0");
    expect(out.optionalDependencies["@orionstack/ai"]).toBe("0.2.3");
  });

  it("throws loudly on a workspace protocol target outside the workspace", () => {
    expect(() =>
      rewriteWorkspaceDeps({ dependencies: { "not-a-workspace-pkg": "workspace:*" } }, resolve),
    ).toThrow(/not a workspace package/);
  });

  it("leaves manifests without workspace protocols untouched", () => {
    const input = { dependencies: { commander: "15.1.0" } };
    const out = rewriteWorkspaceDeps(input, resolve);
    expect(out.dependencies).toEqual(input.dependencies);
  });
});

describe("makeWorkspaceVersionResolver", () => {
  it("resolves real @orionstack/* versions from this workspace", () => {
    const resolve = makeWorkspaceVersionResolver(WORKSPACE_ROOT);
    expect(resolve("@orionstack/core")).toMatch(/^\d+\.\d+\.\d+/);
    expect(resolve("@orionstack/cli")).toMatch(/^\d+\.\d+\.\d+/);
    expect(resolve("@orionstack/does-not-exist")).toBeUndefined();
  });

  it("lists every publishable package directory", () => {
    const dirs = publishedPackageDirs(WORKSPACE_ROOT);
    expect(dirs.length).toBeGreaterThanOrEqual(9);
    expect(dirs).toContain("cli");
    expect(dirs).toEqual([...dirs].sort());
  });
});

describe("stagePackageForPublish (real npm pack round-trip)", () => {
  it("stages @orionstack/cli with zero workspace: protocols left in the manifest", () => {
    const stagingRoot = join(tmpdir(), `orion-staging-test-${process.pid}`);
    try {
      mkdirSync(stagingRoot, { recursive: true });
      const { stagedDir, rewrittenCount } = stagePackageForPublish({
        workspaceRoot: WORKSPACE_ROOT,
        packageDir: join(WORKSPACE_ROOT, "packages", "cli"),
        stagingRoot,
      });
      expect(existsSync(join(stagedDir, "package.json"))).toBe(true);
      expect(rewrittenCount).toBeGreaterThanOrEqual(6);
      const manifest = JSON.parse(readFileSync(join(stagedDir, "package.json"), "utf8"));
      expect(manifest.dependencies["@orionstack/core"]).toBe("0.1.0");
      const serialized = JSON.stringify(manifest);
      expect(serialized).not.toContain("workspace:");
      expect(serialized).not.toContain("catalog:");
      // The staged dir must carry the built CLI entry (npm pack honors files).
      expect(existsSync(join(stagedDir, "dist", "bin.mjs"))).toBe(true);
    } finally {
      rmSync(stagingRoot, { force: true, recursive: true });
    }
  });
});
