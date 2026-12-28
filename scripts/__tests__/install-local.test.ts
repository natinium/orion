import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  buildConfig,
  buildInstallArgs,
  dispatchArgs,
  hashFile,
  needsShell,
  parseArgs,
} from "../install-local.mjs";

/**
 * Unit coverage for the one-command global install UX. The heavy lifting
 * (ephemeral Verdaccio boot/publish/teardown) is exercised end-to-end by
 * running `pnpm install:local --dry-run` locally; these tests pin the pure
 * contract: arg parsing, npm argument shape, Windows shell handling, config
 * containment inside the temp dir, and the ~/.npmrc zero-touch hash helper.
 */

describe("install-local arg parsing", () => {
  it("defaults to a full build + install run", () => {
    expect(parseArgs([])).toEqual({ skipBuild: false, dryRun: false });
  });

  it("recognizes --skip-build and --dry-run in any order", () => {
    expect(parseArgs(["--dry-run"])).toEqual({ skipBuild: false, dryRun: true });
    expect(parseArgs(["--skip-build"])).toEqual({ skipBuild: true, dryRun: false });
    expect(parseArgs(["--skip-build", "--dry-run"])).toEqual({ skipBuild: true, dryRun: true });
  });
});

describe("install-local npm invocation contract", () => {
  it("builds the global install args against the ephemeral registry", () => {
    expect(buildInstallArgs("0.1.0")).toEqual([
      "install",
      "-g",
      "@orionstack/cli@0.1.0",
      "--registry",
      "http://127.0.0.1:4873",
      "--no-fund",
      "--no-audit",
      "--no-provenance",
    ]);
  });

  it("pins an explicit --prefix when the user has a custom global prefix", () => {
    const args = buildInstallArgs("0.1.0", "/home/z/.npm-global");
    expect(args).toContain("--prefix");
    expect(args[args.indexOf("--prefix") + 1]).toBe("/home/z/.npm-global");
    expect(buildInstallArgs("0.1.0", "")).not.toContain("--prefix");
    expect(buildInstallArgs("0.1.0", undefined)).not.toContain("--prefix");
  });

  it("requests a shell only on Windows (npm.cmd / orion.cmd resolution)", () => {
    expect(needsShell("win32")).toBe(true);
    expect(needsShell("linux")).toBe(false);
    expect(needsShell("darwin")).toBe(false);
  });

  it("dispatches through an explicit cmd.exe wrapper on Windows (Task 10H STEP 5)", () => {
    // shell:true + arg arrays trigger Node 24 [DEP0190] — the Windows path
    // must be an explicit cmd.exe /d /s /c dispatch with shell:false.
    const win = dispatchArgs("npm", ["publish", "C:\\tmp\\staged pkg"], "win32");
    expect(win.file).toBe("cmd.exe");
    expect(win.args).toEqual(["/d", "/s", "/c", "npm", "publish", "C:\\tmp\\staged pkg"]);
    const posix = dispatchArgs("npm", ["publish", "/tmp/staged"], "linux");
    expect(posix).toEqual({ file: "npm", args: ["publish", "/tmp/staged"] });
    const darwin = dispatchArgs("npm", ["view", "x"], "darwin");
    expect(darwin.file).toBe("npm");
  });
});

describe("install-local ephemeral config containment", () => {
  it("keeps every config path inside the temp dir", () => {
    const tempDir = join(tmpdir(), "orion-install-unit-probe");
    const config = buildConfig(tempDir);
    expect(config).toContain(join(tempDir, "storage"));
    expect(config).toContain(join(tempDir, "htpasswd"));
    expect(config).toContain("proxy: npmjs");
    expect(config).not.toMatch(/homedir|~\/\.npmrc|\/home\//);
  });
});

describe("install-local zero-touch ~/.npmrc guard", () => {
  it("hashes existing files stably and marks absent files", () => {
    const path = join(tmpdir(), `orion-install-hash-probe-${process.pid}.txt`);
    expect(hashFile(path)).toBe("<absent>");
    const hash = hashFile("/dev/null");
    expect(hash).not.toBe("<absent>");
    expect(hashFile("/dev/null")).toBe(hash);
  });
});
