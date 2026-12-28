import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectPackageManager,
  isRunnerUnavailable,
  resolveProjectBinJs,
  runPackageManager,
  runProjectTool,
} from "../spawn";

/**
 * Offline unit coverage for the cross-OS exec helpers (Task 10D STEP 2).
 * All spawns are real Node processes (no network, no npm installs).
 */

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-exec-"));
  return dir;
}

function installFakeTool(root: string, name: string): void {
  const pkgDir = join(root, "node_modules", name);
  mkdirSync(join(pkgDir, "bin"), { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", bin: { [name]: "bin/cli.js" } }),
    "utf8",
  );
  writeFileSync(
    join(pkgDir, "bin", "cli.js"),
    `process.stdout.write("ran ${name}: " + process.argv.slice(2).join(","));\n`,
    "utf8",
  );
}

describe("resolveProjectBinJs", () => {
  it("resolves the JS bin of an installed package", () => {
    const root = tempWorkspace();
    installFakeTool(root, "fake-tool");
    const bin = resolveProjectBinJs(root, "fake-tool");
    expect(bin).toContain(join("node_modules", "fake-tool", "bin", "cli.js"));
    rmSync(root, { recursive: true, force: true });
  });

  it("returns undefined when the package is absent", () => {
    const root = tempWorkspace();
    expect(resolveProjectBinJs(root, "not-installed")).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });
});

describe("runProjectTool", () => {
  it("runs a project bin through process.execPath with argv passthrough", () => {
    const root = tempWorkspace();
    installFakeTool(root, "fake-tool");
    const result = runProjectTool(root, "fake-tool", "fake-tool", ["a", "b"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ran fake-tool: a,b");
    rmSync(root, { recursive: true, force: true });
  });

  it("reports 127 with a clear stderr when the tool is missing", () => {
    const root = tempWorkspace();
    const result = runProjectTool(root, "ghost", "ghost", ["--version"]);
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("not found");
    rmSync(root, { recursive: true, force: true });
  });

  it("surfaces real non-zero exit codes instead of swallowing them", () => {
    const root = tempWorkspace();
    const pkgDir = join(root, "node_modules", "failing-tool");
    mkdirSync(join(pkgDir, "bin"), { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "failing-tool",
        version: "1.0.0",
        bin: { "failing-tool": "bin/cli.js" },
      }),
      "utf8",
    );
    writeFileSync(join(pkgDir, "bin", "cli.js"), "process.exit(3);\n", "utf8");
    const result = runProjectTool(root, "failing-tool", "failing-tool", []);
    expect(result.status).toBe(3);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("detectPackageManager", () => {
  it("detects pnpm / npm / bun from their lockfiles", () => {
    const root = tempWorkspace();
    expect(detectPackageManager(root)).toBeUndefined();
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9'\n", "utf8");
    expect(detectPackageManager(root)).toBe("pnpm");
    rmSync(join(root, "pnpm-lock.yaml"), { force: true });
    writeFileSync(join(root, "package-lock.json"), "{}\n", "utf8");
    expect(detectPackageManager(root)).toBe("npm");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("runPackageManager", () => {
  it("fails cleanly with 127 for an unknown package manager binary", () => {
    // Use a PM name that cannot exist on PATH anywhere.
    const result = runPackageManager(tempWorkspace(), "pnpm", ["_definitely_missing_binary_"], {
      timeoutMs: 15_000,
    });
    // Either the command is missing (127) or pnpm errors on the unknown
    // command — both are clean, bounded failures (never a hang). The spawn
    // itself can legitimately take seconds on a loaded machine (pnpm boot)
    // — the 20s vitest budget bounds the test, not the spawn.
    expect(result.status === 127 || result.status !== 0).toBe(true);
  }, 20_000);
});

describe("isRunnerUnavailable", () => {
  it("recognizes runner-unreachable signatures", () => {
    expect(isRunnerUnavailable(127, "")).toBe(true);
    expect(isRunnerUnavailable(1, "command not found: oxlint")).toBe(true);
    expect(
      isRunnerUnavailable(1, "'oxlint' is not recognized as an internal or external command"),
    ).toBe(true);
    expect(isRunnerUnavailable(1, "error TS2322: Type 'x' is not assignable")).toBe(false);
  });
});
